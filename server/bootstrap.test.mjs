// Self-check for the workspace scripts: `node server/bootstrap.test.mjs` (Node 22.18+).
// Runs them against stub `paseo`/`npm` in a temp HOME. Never touches a real Paseo install.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildCommand, listenPort, nodeSupported, parseOutput } from "./bootstrap.ts";

// ---- pure helpers
assert.equal(listenPort(undefined), 6767);
assert.equal(listenPort("127.0.0.1:7777"), 7777);
assert.equal(listenPort("[::1]:7000"), 7000);
assert.equal(listenPort("8080"), 8080);
assert.equal(listenPort("unix:///tmp/paseo.sock"), null);
assert.equal(nodeSupported("v22.16.0"), true);
assert.equal(nodeSupported("v22.15.9"), false);
assert.equal(nodeSupported("v26.1.0"), true);
assert.equal(nodeSupported("v18.19.1"), false);
assert.equal(nodeSupported("none"), false);
assert.equal(parseOutput("PC:A=1\r\nPC:END=x", "y"), null);
assert.deepEqual(parseOutput("junk PC:A=1\r\nPC:END=x\r\n", "x"), { A: "1", END: "x" });
assert.throws(() => buildCommand("install", { version: "1.0.0; rm -rf /" }));
assert.throws(() => buildCommand("start", { appHost: "a'b" }));

// ---- scripts against stubs
const root = mkdtempSync(path.join(tmpdir(), "paseo-coder-test-"));
const bin = path.join(root, "bin");
const home = path.join(root, "home");
execFileSync("mkdir", ["-p", bin, home]);
symlinkSync(process.execPath, path.join(bin, "node"));
const stub = (name, body) => {
  writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`);
  chmodSync(path.join(bin, name), 0o755);
};
// A fake paseo that keeps config in $HOME/config.json and logs every call.
stub(
  "paseo",
  `echo "paseo $*" >> "$HOME/calls.log"
case "$1 $2 $3" in
  "--version  ") echo 0.21.3 ;;
  "daemon config get")
    if [ "$4" = daemon.hostnames ] && [ -f "$HOME/hostnames" ]; then printf '{"set":true,"value":%s}' "$(cat "$HOME/hostnames")";
    elif [ "$4" = daemon.listen ]; then echo '{"set":true,"value":"127.0.0.1:7777"}';
    else echo '{"set":false}'; fi ;;
  "daemon config set") printf '%s' "$5" > "$HOME/hostnames" ;;
  "daemon status --json") echo "{\\"localDaemon\\": \\"$DAEMON\\"}" ;;
esac`,
);
stub("npm", `echo "npm $*" >> "$HOME/calls.log"; if [ "$1" = config ]; then echo "$HOME/prefix"; fi`);

const PATH = `${bin}:/usr/bin:/bin`;
const run = (mode, vars, extraEnv = {}) => {
  const { command, nonce } = buildCommand(mode, vars);
  assert.ok(command.endsWith(" | base64 -d | sh -l -s"));
  // No login shell in the test: a login profile could put a real paseo back on PATH.
  const testCommand = command.replace(/ sh -l -s$/, " sh -s");
  const out = execFileSync("/bin/sh", ["-c", testCommand], {
    env: { PATH, HOME: home, ...extraEnv },
    encoding: "utf8",
  });
  return parseOutput(out, nonce);
};
assert.equal(
  execFileSync("/bin/sh", ["-c", "command -v paseo"], { env: { PATH }, encoding: "utf8" }).trim(),
  path.join(bin, "paseo"),
  "test PATH must only reach the stub paseo",
);

const probe = run("probe", {});
assert.equal(probe.PASEO, "0.21.3");
assert.equal(probe.LISTEN, "127.0.0.1:7777");
assert.equal(probe.NPM, "user"); // $HOME/prefix does not exist, so not writable
assert.match(probe.NODE, /^v\d+/);

// Existing hostnames are kept and the app host is appended once.
writeFileSync(path.join(home, "hostnames"), '["localhost","my.lan"]');
const appHost = "7777--dev--myws--alice--apps.example.com";
const started = run("start", { appHost }, { DAEMON: "stopped" });
assert.equal(started.DAEMON, "started");
assert.deepEqual(JSON.parse(readFileSync(path.join(home, "hostnames"), "utf8")), [
  "localhost",
  "my.lan",
  appHost,
]);
const reloaded = run("start", { appHost }, { DAEMON: "running" });
assert.equal(reloaded.DAEMON, "reloaded");
assert.equal(JSON.parse(readFileSync(path.join(home, "hostnames"), "utf8")).length, 3);

const installed = run("install", { version: "0.21.3" });
assert.equal(installed.PASEO, "0.21.3");
assert.match(readFileSync(path.join(home, "calls.log"), "utf8"), /npm install -g --prefix .*home\/\.local @getpaseo\/cli@0\.21\.3/);

// Missing paseo is reported, not crashed on.
execFileSync("rm", [path.join(bin, "paseo")]);
assert.equal(run("probe", {}).PASEO, "none");
assert.equal(run("start", { appHost }).ERROR, "paseo is not installed");

console.log("bootstrap ok");
