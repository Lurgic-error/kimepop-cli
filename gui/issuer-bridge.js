// Per-process local session checks. A consumer sees an immutable Unix socket
// path, never issuer secrets or an address chosen by another browser. Stop
// closes the socket, and a restarted service gets a different socket.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { once } = require("node:events");

module.exports = async function issuerBridge() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-auth-"));
  const socket = path.join(dir, "me");
  let target = null,
    closed = false;
  const server = http.createServer(
    { maxHeaderSize: 12288, requestTimeout: 4000, headersTimeout: 3000 },
    async (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      const header = req.headers.authorization;
      if (
        req.method !== "GET" ||
        req.url !== "/session" ||
        typeof header !== "string" ||
        !/^Bearer [A-Za-z0-9_.-]{1,8192}$/.test(header)
      )
        return res.writeHead(401).end();
      const check = target;
      if (!check) return res.writeHead(204).end();
      try {
        const data = await check(header.slice(7));
        if (data && target === check && !closed) {
          const body = JSON.stringify({ success: true, data });
          if (Buffer.byteLength(body) <= 65536)
            return res.writeHead(200, { "Content-Type": "application/json" }).end(body);
        }
      } catch {
        // Never propagate token values, response bodies or request headers.
      }
      res.writeHead(401).end();
    },
  );
  server.maxConnections = 64;
  server.setTimeout(4000);
  const close = () => {
    if (closed) return;
    closed = true;
    target = null;
    server.close();
    server.closeAllConnections();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  try {
    if (Buffer.byteLength(socket) >= 103) throw Error("Private socket path too long.");
    fs.chmodSync(dir, 0o700);
    server.listen(socket);
    await once(server, "listening");
    fs.chmodSync(socket, 0o600);
  } catch (error) {
    close();
    throw error;
  }
  return {
    socket,
    close,
    bind(verify) {
      target = verify;
    },
  };
};
