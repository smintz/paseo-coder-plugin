import { randomUUID } from "node:crypto";

/**
 * Scripts that run inside a Coder workspace agent through Coder's terminal (PTY) API.
 * They are POSIX sh, sent base64-encoded so no quoting survives into the remote shell,
 * and report back with `PC:KEY=value` lines ending in `PC:END=<nonce>`.
 */

export const DEFAULT_DAEMON_PORT = 6767;
const VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
const HOSTNAME = /^[A-Za-z0-9.-]+$/;

export type ScriptMode = "probe" | "install" | "start";
export interface ScriptVars {
  /** Paseo CLI version to install; must match the local daemon. */
  version?: string;
  /** Coder app hostname the workspace daemon must accept in Host. */
  appHost?: string;
}

// Shared prelude. ~/.local/bin covers installs made with a per-user npm prefix.
const PRELUDE = `
export PATH="$HOME/.local/bin:$PATH"
say() { printf 'PC:%s=%s\\n' "$1" "$2"; }
finish() { say END "$PC_NONCE"; exit 0; }
fail() { say ERROR "$1"; finish; }
json_value() { node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const c=JSON.parse(s);if(c.set)process.stdout.write(typeof c.value==="string"?c.value:JSON.stringify(c.value))}catch{}})'; }
`;

const PROBE = `
if command -v node >/dev/null 2>&1; then say NODE "$(node --version)"; else say NODE none; fi
if command -v npm >/dev/null 2>&1; then
  if [ -w "$(npm config get prefix 2>/dev/null)" ]; then say NPM global; else say NPM user; fi
else say NPM none; fi
if command -v paseo >/dev/null 2>&1; then
  say PASEO "$(paseo --version 2>/dev/null | head -n 1)"
  say LISTEN "$(paseo daemon config get daemon.listen --json 2>/dev/null | json_value)"
else say PASEO none; fi
finish
`;

const INSTALL = `
command -v npm >/dev/null 2>&1 || fail "npm is not installed"
if [ -w "$(npm config get prefix 2>/dev/null)" ]; then
  npm install -g "@getpaseo/cli@$PC_VERSION" >/tmp/paseo-coder-install.log 2>&1 || fail "npm install failed, see /tmp/paseo-coder-install.log"
else
  npm install -g --prefix "$HOME/.local" "@getpaseo/cli@$PC_VERSION" >/tmp/paseo-coder-install.log 2>&1 || fail "npm install failed, see /tmp/paseo-coder-install.log"
fi
command -v paseo >/dev/null 2>&1 || fail "paseo is not on PATH after install"
say PASEO "$(paseo --version 2>/dev/null | head -n 1)"
finish
`;

const START = `
command -v paseo >/dev/null 2>&1 || fail "paseo is not installed"
# Append the Coder app hostname to daemon.hostnames, keeping whatever is there.
hosts=$(paseo daemon config get daemon.hostnames --json 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const c=JSON.parse(s||"{}");const v=Array.isArray(c.value)?c.value:["localhost",".localhost"];const h=process.argv[1];if(!v.includes(h))v.push(h);process.stdout.write(JSON.stringify(v))})' "$PC_APP_HOST") || fail "could not read daemon.hostnames"
paseo daemon config set daemon.hostnames "$hosts" >/dev/null 2>&1 || fail "could not update daemon.hostnames"
if paseo daemon status --json 2>/dev/null | grep -q '"localDaemon": *"running"'; then
  paseo reload >/dev/null 2>&1 || fail "paseo reload failed"
  say DAEMON reloaded
else
  paseo daemon start --timeout 90 >/tmp/paseo-coder-start.log 2>&1 || fail "paseo daemon start failed, see /tmp/paseo-coder-start.log"
  say DAEMON started
fi
finish
`;

const BODY: Record<ScriptMode, string> = { probe: PROBE, install: INSTALL, start: START };

/** The full command for Coder's PTY `command` parameter, plus the nonce that ends it. */
export function buildCommand(mode: ScriptMode, vars: ScriptVars = {}) {
  if (vars.version !== undefined && !VERSION.test(vars.version)) {
    throw new Error(`Invalid Paseo version: ${vars.version}`);
  }
  if (vars.appHost !== undefined && !HOSTNAME.test(vars.appHost)) {
    throw new Error(`Invalid app hostname: ${vars.appHost}`);
  }
  const nonce = randomUUID().replace(/-/g, "");
  const header = [
    `PC_NONCE='${nonce}'`,
    `PC_VERSION='${vars.version ?? ""}'`,
    `PC_APP_HOST='${vars.appHost ?? ""}'`,
  ].join("\n");
  const script = `${header}\n${PRELUDE}\n${BODY[mode]}`;
  const encoded = Buffer.from(script, "utf8").toString("base64");
  // base64 output is [A-Za-z0-9+/=]: safe unquoted in any POSIX shell.
  return { command: `echo ${encoded} | base64 -d | sh -l -s`, nonce };
}

/** Parse `PC:KEY=value` lines; returns null until the END marker with `nonce` arrives. */
export function parseOutput(output: string, nonce: string): Record<string, string> | null {
  const values: Record<string, string> = {};
  for (const match of output.matchAll(/PC:([A-Z_]+)=([^\r\n]*)/g)) {
    values[match[1]] = match[2];
  }
  return values.END === nonce ? values : null;
}

/** Port the workspace daemon listens on, from `daemon.listen` (unset means the default). */
export function listenPort(listen: string | undefined): number | null {
  if (!listen) return DEFAULT_DAEMON_PORT;
  const match = /^(?:[^/]*:)?(\d+)$/.exec(listen.trim());
  return match ? Number(match[1]) : null; // a unix socket or pipe cannot be proxied
}

/** Lowest Node version `@getpaseo/cli` supports (its package.json engines field). */
export const MIN_NODE = [22, 16, 0] as const;
export function nodeSupported(version: string | undefined): boolean {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version ?? "");
  if (!match) return false;
  const parts = match.slice(1).map(Number);
  for (let i = 0; i < 3; i++) {
    if (parts[i] !== MIN_NODE[i]) return parts[i] > MIN_NODE[i];
  }
  return true;
}

/**
 * Run a script in an agent through `/api/v2/workspaceagents/{id}/pty`. Resolves with the
 * reported values; rejects on timeout, a closed connection, or a `PC:ERROR` line.
 */
export function runInAgent(
  agent: { url: string; token: string; agentId: string },
  mode: ScriptMode,
  vars: ScriptVars,
  timeoutMs: number,
): Promise<Record<string, string>> {
  const { command, nonce } = buildCommand(mode, vars);
  const query = new URLSearchParams({ reconnect: randomUUID(), width: "200", height: "50", command });
  const wsUrl = `${agent.url.replace(/^http/, "ws")}/api/v2/workspaceagents/${agent.agentId}/pty?${query}`;
  return new Promise((resolve, reject) => {
    // Node's WebSocket (undici) takes headers, which keeps the token out of the URL.
    const ws = new (WebSocket as unknown as new (u: string, o: object) => WebSocket)(wsUrl, {
      headers: { "Coder-Session-Token": agent.token },
    });
    ws.binaryType = "arraybuffer";
    const decoder = new TextDecoder();
    let output = "";
    let done = false;
    const finish = (error?: Error, values?: Record<string, string>) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      ws.close();
      if (error) reject(error);
      else resolve(values!);
    };
    const timer = setTimeout(
      () => finish(new Error(`Timed out after ${Math.round(timeoutMs / 1000)}s`)),
      timeoutMs,
    );
    ws.onmessage = (event) => {
      output += typeof event.data === "string" ? event.data : decoder.decode(event.data, { stream: true });
      const values = parseOutput(output, nonce);
      if (!values) return;
      if (values.ERROR) finish(new Error(values.ERROR));
      else finish(undefined, values);
    };
    ws.onerror = () => finish(new Error("Could not open a terminal in the workspace"));
    ws.onclose = () =>
      finish(new Error(`The workspace terminal closed early. Output:\n${output.slice(-600)}`));
  });
}
