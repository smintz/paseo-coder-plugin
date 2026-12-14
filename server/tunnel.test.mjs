// Self-check for the tunnel: `node server/tunnel.test.mjs` (Node 22.18+ strips types).
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { openTunnel } from "./tunnel.ts";

const seen = [];
const upstream = http.createServer((req, res) => {
  seen.push(req.headers);
  res.end(`plain ${req.url}`);
});
upstream.on("upgrade", (req, socket) => {
  seen.push(req.headers);
  socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
  socket.pipe(socket); // echo
});
await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
const target = `http://127.0.0.1:${upstream.address().port}`;

const tunnel = await openTunnel(target, () => "tok-123");

// Plain HTTP goes through with the token and the upstream Host.
const body = await (await fetch(`http://127.0.0.1:${tunnel.port}/ws?x=1`)).text();
assert.equal(body, "plain /ws?x=1");
assert.equal(seen[0]["coder-session-token"], "tok-123");
assert.equal(seen[0].host, new URL(target).host);

// Upgrade: 101 is relayed and bytes flow both ways.
const echoed = await new Promise((resolve, reject) => {
  const socket = net.connect(tunnel.port, "127.0.0.1", () => {
    socket.write("GET /ws HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
  });
  let data = "";
  socket.on("data", (chunk) => {
    data += chunk;
    if (data.includes("\r\n\r\n") && !data.includes("ping")) socket.write("ping");
    if (data.endsWith("ping")) {
      socket.end();
      resolve(data);
    }
  });
  socket.on("error", reject);
});
assert.match(echoed, /^HTTP\/1\.1 101/);
assert.equal(seen[1]["coder-session-token"], "tok-123");

// Upstream refusing to upgrade is passed through, not hung.
upstream.removeAllListeners("upgrade");
upstream.on("upgrade", (_req, socket) => socket.end("HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n"));
const refused = await new Promise((resolve) => {
  const socket = net.connect(tunnel.port, "127.0.0.1", () =>
    socket.write("GET /ws HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n"),
  );
  let data = "";
  socket.on("data", (c) => (data += c));
  socket.on("close", () => resolve(data));
});
assert.match(refused, /^HTTP\/1\.1 400/);

await tunnel.close();
upstream.close();
console.log("tunnel ok");
