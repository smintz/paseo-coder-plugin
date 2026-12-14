import http from "node:http";
import https from "node:https";
import type { Duplex } from "node:stream";

export interface Tunnel {
  port: number;
  close(): Promise<void>;
}

/**
 * A local HTTP + WebSocket listener on 127.0.0.1 that forwards every request to `target`
 * (a Coder workspace-app URL) with the Coder session token added. Paseo dials it like the
 * loopback end of an SSH tunnel.
 */
export function openTunnel(target: string, token: () => string, port = 0): Promise<Tunnel> {
  const upstream = new URL(target);
  const transport = upstream.protocol === "https:" ? https : http;
  const options = (req: http.IncomingMessage): http.RequestOptions => ({
    protocol: upstream.protocol,
    hostname: upstream.hostname,
    port: upstream.port || undefined,
    method: req.method,
    path: req.url,
    headers: { ...req.headers, host: upstream.host, "coder-session-token": token() },
  });
  const sockets = new Set<Duplex>();
  const track = (socket: Duplex) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  };

  const server = http.createServer((req, res) => {
    const out = transport.request(options(req), (up) => {
      res.writeHead(up.statusCode ?? 502, up.headers);
      up.pipe(res);
    });
    out.on("error", (error) => {
      if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain" });
      res.end(`Coder tunnel: ${error.message}`);
    });
    req.pipe(out);
  });

  server.on("upgrade", (req, socket, head) => {
    track(socket);
    socket.on("error", () => socket.destroy());
    const out = transport.request(options(req));
    out.on("upgrade", (up, upSocket, upHead) => {
      track(upSocket);
      const lines = [`HTTP/1.1 ${up.statusCode} ${up.statusMessage}`];
      for (let i = 0; i < up.rawHeaders.length; i += 2) {
        lines.push(`${up.rawHeaders[i]}: ${up.rawHeaders[i + 1]}`);
      }
      socket.write(`${lines.join("\r\n")}\r\n\r\n`);
      if (upHead.length) socket.write(upHead);
      if (head.length) upSocket.write(head);
      upSocket.on("error", () => socket.destroy());
      socket.on("close", () => upSocket.destroy());
      upSocket.on("close", () => socket.destroy());
      upSocket.pipe(socket).pipe(upSocket);
    });
    // Coder answered without upgrading (workspace offline, auth failed): pass it through.
    out.on("response", (res) => {
      socket.end(`HTTP/1.1 ${res.statusCode} ${res.statusMessage}\r\nconnection: close\r\n\r\n`);
      res.resume();
    });
    out.on("error", () => socket.destroy());
    out.end();
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      const address = server.address();
      resolve({
        port: typeof address === "object" && address ? address.port : port,
        close: () =>
          new Promise<void>((done) => {
            for (const socket of sockets) socket.destroy();
            server.closeAllConnections();
            server.close(() => done());
          }),
      });
    });
  });
}
