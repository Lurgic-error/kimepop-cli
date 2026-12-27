// Docker doesn't publish ports from internal bridge networks. Keep the
// database isolated. This private test process survives the parent's
// synchronous Go builds and tests, and disappears when its IPC pipe closes.
const net = require("node:net");
const { fork, spawn } = require("node:child_process");
const { once } = require("node:events");
const { check, socketPath, mappedPort, GateFailure } = require("./fixture.cjs");

const local = "127.0.0.1";
const valid = (id) => /^[0-9a-f]{64}$/.test(id);
const script = `
import os, select, socket, sys
with socket.create_connection(("127.0.0.1", 1521), 8) as db:
    db.settimeout(90)
    sources = [0, db]
    while True:
        ready = select.select(sources, [], [], 120)[0]
        if not ready:
            break
        if db in ready:
            data = db.recv(65536)
            if not data:
                break
            sys.stdout.buffer.write(data)
            sys.stdout.buffer.flush()
        if 0 in ready:
            data = os.read(0, 65536)
            if data:
                db.sendall(data)
            else:
                db.shutdown(socket.SHUT_WR)
                sources.remove(0)
`;

function listen(id) {
  check(process.connected && valid(id), "Missing private fixture");
  const clients = new Set();
  const server = net.createServer({ allowHalfOpen: true }, (client) => {
    if (client.remoteAddress !== local || clients.size >= 32) return client.destroy();
    clients.add(client);
    const child = spawn("docker", ["exec", "-i", "-u", "oracle", id, "python3", "-I", "-B", "-c", script],
      { stdio: ["pipe", "pipe", "ignore"], timeout: 12 * 60 * 1000 });
    const stop = () => client.destroy();
    client.once("error", stop);
    child.once("error", stop);
    child.stdin.once("error", stop);
    child.stdout.once("error", stop);
    child.once("close", (status) => { if (status !== 0) stop(); });
    client.setTimeout(120000, stop);
    client.once("close", () => {
      clients.delete(client);
      if (child.exitCode === null) child.kill();
    });
    client.pipe(child.stdin);
    child.stdout.pipe(client);
  });
  process.once("disconnect", () => {
    server.close();
    for (const client of clients) client.destroy();
  });
  server.listen({ host: local, port: 0, exclusive: true }, () => {
    const { address, port } = server.address();
    process.send(address + ":" + port);
  });
}

async function startOracleLoopback(env, id) {
  check(valid(id), "Invalid private fixture");
  const child = fork(__filename, [id], {
    execArgv: [], stdio: ["ignore", "ignore", "ignore", "ipc"],
    env: { PATH: env.PATH, DOCKER_HOST: socketPath(env.DOCKER_HOST), DOCKER_CONFIG: env.DOCKER_CONFIG },
  });
  const exited = once(child, "exit").catch(() => {});
  let closing;
  function close() {
    if (!closing) {
      if (child.connected) child.disconnect();
      const timer = setTimeout(() => child.kill("SIGKILL"), 3000);
      closing = exited.finally(() => clearTimeout(timer));
    }
    return closing;
  }
  try {
    const listening = once(child, "message", { signal: AbortSignal.timeout(5000) });
    const [binding] = await Promise.race([listening, exited.then(() => [])]);
    return { port: mappedPort(binding), close };
  } catch {
    await close();
    throw new GateFailure("Could not bind the private Oracle listener");
  }
}

if (require.main === module) listen(process.argv[2]);
module.exports = { startOracleLoopback };
