import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { execCommand, type PluginHandlerContext, type PluginSettings } from "@getpaseo/plugin/server";
import type { AgentJob, coderSettings } from "../shared/coder";
import { listenPort, MIN_NODE, nodeSupported, runInAgent } from "./bootstrap";
import { openTunnel, type Tunnel } from "./tunnel";

// One PaseoApi per plugin process: safe to keep using from background jobs.
type Paseo = PluginHandlerContext["paseo"];
type Credentials = { url: string; token: string };

// Coder names are [A-Za-z0-9_-]; checked before they go into hostnames.
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const STATE_FILE = path.join(
  process.env.PASEO_HOME ?? path.join(homedir(), ".paseo"),
  "plugin-data",
  "coder",
  "tunnels.json",
);

let settings: PluginSettings<typeof coderSettings.schema> | null = null;
let credentials: Promise<Credentials> | null = null;
let lastToken = "";

// ---- Credentials --------------------------------------------------------------------------

export function useSettings(handle: NonNullable<typeof settings>) {
  settings = handle;
  return handle.subscribe(() => {
    credentials = null;
    void loadCredentials().catch(() => {}); // refresh the token live tunnels inject
  });
}

// Order: plugin settings, then CODER_URL/CODER_SESSION_TOKEN, then the `coder login` session.
function loadCredentials(): Promise<Credentials> {
  credentials ??= (async () => {
    const saved = await settings?.read();
    if (saved?.status === "ready" && saved.values.url && saved.values.token) {
      return { url: saved.values.url, token: saved.values.token };
    }
    const { CODER_URL, CODER_SESSION_TOKEN } = process.env;
    if (CODER_URL && CODER_SESSION_TOKEN) return { url: CODER_URL, token: CODER_SESSION_TOKEN };
    try {
      const [whoami, token] = await Promise.all([
        execCommand("coder", ["whoami", "-o", "json"], { timeout: 15_000 }),
        execCommand("coder", ["login", "token"], { timeout: 15_000 }),
      ]);
      const [me] = JSON.parse(whoami.stdout) as { url: string }[];
      return { url: me.url, token: token.stdout.trim() };
    } catch {
      throw new Error("Set your Coder URL and token in Settings > Plugins > Coder.");
    }
  })()
    .then((c) => {
      const result = { url: c.url.replace(/\/+$/, ""), token: c.token };
      lastToken = result.token;
      return result;
    })
    .catch((error) => {
      credentials = null;
      throw error;
    });
  return credentials;
}

async function coderFetch<T>(apiPath: string, init?: { method: string; body: unknown }): Promise<T> {
  const { url, token } = await loadCredentials();
  const response = await fetch(`${url}${apiPath}`, {
    method: init?.method ?? "GET",
    headers: { "Coder-Session-Token": token, "Content-Type": "application/json" },
    body: init ? JSON.stringify(init.body) : undefined,
  });
  if (response.status === 401) credentials = null; // token expired or changed: re-read next time
  if (!response.ok) {
    throw new Error(`Coder API ${response.status}: ${(await response.text()).slice(0, 300)}`);
  }
  return (await response.json()) as T;
}

// The Paseo CLI version installed into workspaces matches this daemon.
let localVersion: Promise<string> | null = null;
function paseoVersion() {
  localVersion ??= execCommand(process.env.PASEO_CLI ?? "paseo", ["--version"], { timeout: 15_000 })
    .then(({ stdout }) => {
      const version = /\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?/.exec(stdout)?.[0];
      if (!version) throw new Error(`Unexpected paseo --version output: ${stdout.trim()}`);
      return version;
    })
    .catch((error) => {
      localVersion = null;
      throw error;
    });
  return localVersion;
}

// ---- Coder model --------------------------------------------------------------------------

interface CoderAgent {
  id: string;
  name: string;
  status: string;
  operating_system: string;
}
interface CoderWorkspace {
  id: string;
  name: string;
  owner_name: string;
  latest_build: { status: string; resources?: { agents?: CoderAgent[] }[] };
}

const agentsOf = (ws: CoderWorkspace) =>
  (ws.latest_build.resources ?? []).flatMap((resource) => resource.agents ?? []);
const sourceKey = (owner: string, workspace: string, agent: string) =>
  `coder:${owner}/${workspace}/${agent}`;

// ---- Tunnels ------------------------------------------------------------------------------

/** Saved tunnel: enough to reopen the listener on the same port after a restart. No secrets. */
interface TunnelRecord {
  key: string;
  registrationId: string;
  target: string;
  port: number;
}
const tunnels = new Map<string, { record: TunnelRecord; tunnel: Tunnel }>();

async function saveState() {
  await mkdir(path.dirname(STATE_FILE), { recursive: true });
  const records = [...tunnels.values()].map((t) => t.record);
  await writeFile(STATE_FILE, JSON.stringify(records, null, 2));
}

/** Reopen saved tunnels on their old ports so saved hosts keep working after a restart. */
export async function restoreTunnels() {
  let records: TunnelRecord[] = [];
  try {
    records = JSON.parse(await readFile(STATE_FILE, "utf8")) as TunnelRecord[];
  } catch {
    return; // no saved tunnels yet
  }
  await loadCredentials().catch((error) => console.error("[coder]", String(error)));
  for (const record of records) {
    try {
      const tunnel = await openTunnel(record.target, () => lastToken, record.port);
      tunnels.set(record.key, { record, tunnel });
    } catch (error) {
      // Port taken: Reconnect picks a new port and updates the host.
      console.error(`[coder] could not reopen tunnel for ${record.key}: ${String(error)}`);
    }
  }
}

export async function closeTunnels() {
  await Promise.all([...tunnels.values()].map((t) => t.tunnel.close()));
  tunnels.clear();
}

// ---- Jobs: connect and install outlive one RPC (60s), so they run here and the UI polls. ----

const jobs = new Map<string, AgentJob>();

function startJob(key: string, run: (update: (patch: Partial<AgentJob>) => void) => Promise<void>) {
  if (jobs.get(key)?.state === "running") throw new Error("Already in progress");
  const job: AgentJob = { state: "running", step: "Starting" };
  jobs.set(key, job);
  const update = (patch: Partial<AgentJob>) => Object.assign(job, patch);
  run(update).then(
    () => {
      if (job.state === "running") jobs.delete(key);
    },
    (error: unknown) => {
      update({ state: "failed", error: error instanceof Error ? error.message : String(error) });
      console.error(`[coder] ${key}: ${job.error}`);
    },
  );
}

async function resolveAgent(workspaceId: string, agentName: string) {
  const ws = await coderFetch<CoderWorkspace>(`/api/v2/workspaces/${encodeURIComponent(workspaceId)}`);
  const agent = agentsOf(ws).find((a) => a.name === agentName);
  if (!agent) throw new Error(`Agent ${agentName} is not running in ${ws.name}`);
  if (agent.status !== "connected") throw new Error(`Agent ${agentName} is ${agent.status}`);
  if (![ws.owner_name, ws.name, agent.name].every((name) => SAFE_NAME.test(name))) {
    throw new Error("Unexpected characters in Coder owner, workspace, or agent name");
  }
  if (agent.operating_system === "windows") {
    throw new Error("Windows workspaces are not supported yet.");
  }
  const { url, token } = await loadCredentials();
  return { ws, agent, key: sourceKey(ws.owner_name, ws.name, agent.name), pty: { url, token, agentId: agent.id } };
}

async function connectFlow(
  paseo: Paseo,
  target: Awaited<ReturnType<typeof resolveAgent>>,
  update: (patch: Partial<AgentJob>) => void,
) {
  const { ws, agent, key, pty } = target;

  update({ step: "Checking the workspace" });
  const probe = await runInAgent(pty, "probe", {}, 60_000);
  if (probe.PASEO === "none") {
    const version = await paseoVersion();
    const nodeOk = nodeSupported(probe.NODE);
    update({
      state: "needs_install",
      step: "Paseo is not installed in this workspace",
      version,
      node: probe.NODE === "none" ? null : probe.NODE,
      canInstall: nodeOk && probe.NPM !== "none",
      reason: !nodeOk
        ? `Paseo needs Node.js ${MIN_NODE.join(".")} or newer (found ${probe.NODE === "none" ? "none" : probe.NODE}).`
        : probe.NPM === "none"
          ? "npm is not installed."
          : undefined,
    });
    return;
  }
  const port = listenPort(probe.LISTEN);
  if (port === null) {
    throw new Error(
      `The workspace daemon listens on ${probe.LISTEN}. Set daemon.listen to a host:port so Coder can proxy it.`,
    );
  }

  const { host: appsHost } = await coderFetch<{ host: string }>("/api/v2/applications/host");
  if (!appsHost) {
    throw new Error(
      "This Coder deployment has no wildcard apps domain (CODER_WILDCARD_ACCESS_URL), so workspace ports cannot be reached through the API.",
    );
  }
  // "*--apps.example.com" or "*.apps.example.com" -> "6767--agent--ws--owner--apps.example.com"
  const appHost = appsHost.replace("*", `${port}--${agent.name}--${ws.name}--${ws.owner_name}`);

  update({ step: "Starting Paseo in the workspace" });
  await runInAgent(pty, "start", { appHost }, 150_000);

  update({ step: "Opening the tunnel" });
  const upstream = `https://${appHost}`;
  const open = tunnels.get(key);
  let tunnel = open?.tunnel;
  if (!open || open.record.target !== upstream) {
    await open?.tunnel.close();
    // Reuse the old port so the saved host connection stays valid; fall back to any free port.
    tunnel = await openTunnel(upstream, () => lastToken, open?.record.port ?? 0).catch(() =>
      openTunnel(upstream, () => lastToken),
    );
  }

  update({ step: "Adding the host" });
  const connection = `127.0.0.1:${tunnel!.port}`;
  const metadata = { coderOwner: ws.owner_name, coderWorkspace: ws.name, coderAgent: agent.name };
  const existing = (await paseo.hosts.list()).hosts.find((h) => h.source.key === key);
  const registrationId = existing
    ? (await paseo.hosts.update(existing.registrationId, { connection, metadata, enabled: true }))
        .registrationId
    : (
        await paseo.hosts.add({
          connection,
          label: `${ws.name} (${agent.name})`,
          metadata,
          sourceKey: key,
        })
      ).registrationId;

  tunnels.set(key, {
    record: { key, registrationId, target: upstream, port: tunnel!.port },
    tunnel: tunnel!,
  });
  await saveState();
}

// ---- RPC handlers -------------------------------------------------------------------------

export async function listWorkspaces(paseo: Paseo) {
  const [{ url }, { workspaces }, directory] = await Promise.all([
    loadCredentials(),
    coderFetch<{ workspaces: CoderWorkspace[] }>(
      `/api/v2/workspaces?q=${encodeURIComponent("owner:me")}`,
    ),
    paseo.hosts.list(),
  ]);
  const hostsByKey = new Map(directory.hosts.map((host) => [host.source.key, host]));
  return {
    url,
    workspaces: workspaces.map((ws) => ({
      id: ws.id,
      name: ws.name,
      owner: ws.owner_name,
      status: ws.latest_build.status,
      agents: agentsOf(ws).map((agent) => {
        const key = sourceKey(ws.owner_name, ws.name, agent.name);
        const host = hostsByKey.get(key);
        return {
          name: agent.name,
          status: agent.status,
          job: jobs.get(key) ?? null,
          host: host
            ? {
                registrationId: host.registrationId,
                status: host.status,
                error: host.error?.message ?? null,
                tunnel: tunnels.has(key),
              }
            : null,
        };
      }),
    })),
  };
}

export async function startWorkspace(workspaceId: string) {
  await coderFetch(`/api/v2/workspaces/${encodeURIComponent(workspaceId)}/builds`, {
    method: "POST",
    body: { transition: "start" },
  });
  return { ok: true as const };
}

export async function connectAgent(paseo: Paseo, input: { workspaceId: string; agent: string }) {
  const target = await resolveAgent(input.workspaceId, input.agent);
  startJob(target.key, (update) => connectFlow(paseo, target, update));
  return { ok: true as const };
}

export async function installPaseo(paseo: Paseo, input: { workspaceId: string; agent: string }) {
  const target = await resolveAgent(input.workspaceId, input.agent);
  startJob(target.key, async (update) => {
    const version = await paseoVersion();
    update({ step: `Installing Paseo ${version} with npm` });
    await runInAgent(target.pty, "install", { version }, 600_000);
    await connectFlow(paseo, target, update);
  });
  return { ok: true as const };
}

export async function disconnectAgent(paseo: Paseo, registrationId: string) {
  const host = (await paseo.hosts.list()).hosts.find((h) => h.registrationId === registrationId);
  // Only remove hosts this plugin added.
  if (!host?.source.key.startsWith("coder:")) throw new Error("Not a Coder host");
  await paseo.hosts.remove(registrationId);
  await tunnels.get(host.source.key)?.tunnel.close();
  tunnels.delete(host.source.key);
  jobs.delete(host.source.key);
  await saveState();
  return { ok: true as const };
}

export function dismissJob(workspaceKey: { owner: string; workspace: string; agent: string }) {
  const key = sourceKey(workspaceKey.owner, workspaceKey.workspace, workspaceKey.agent);
  if (jobs.get(key)?.state !== "running") jobs.delete(key);
  return { ok: true as const };
}
