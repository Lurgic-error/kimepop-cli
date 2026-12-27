const { spawn } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const { once } = require("node:events");
const net = require("node:net");
const { setTimeout: wait } = require("node:timers/promises");
const jwt = require("jsonwebtoken");
const { check, GateFailure } = require("./fixture.cjs");

async function freePort() {
  const socket = net.createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = socket.address().port;
  await new Promise((resolve) => socket.close(resolve));
  return port;
}

function client(base, secret) {
  const sign = (userId, permissions) => jwt.sign({ userId, permissions }, secret, { expiresIn: "3m" });
  const identities = {
    writer: sign("reviewer", ["ticket:*", "ticket:viewPrivate", "ticket:changePrivate"]),
    editor: sign("editor", ["ticket:read", "ticket:update"]),
    unrelated: sign("other", ["unrelated:*"]),
  };
  return async (status, method, suffix = "", body, identity = "writer") => {
    const headers = { "Content-Type": "application/json" };
    if (identity !== "anonymous") headers.Authorization = "Bearer " + identities[identity];
    const result = await fetch(base + "/api/v1/tickets" + suffix, {
      method, headers, body: body && JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(15000),
    });
    const data = await result.json();
    check([status].flat().includes(result.status), method + " expected " + status + ", received " + result.status);
    if (result.status >= 400) {
      check(data.success === false && data.data == null, "A rejected operation returned data");
      return { status: result.status };
    }
    return { status: result.status, record: data.data };
  };
}

// Stop only the child created here. Treat an ungraceful exit, a stalled launch
// or a port collision as failures, never as evidence of a migration refusal.
async function service(binary, cwd, runtime, exercise) {
  const port = await freePort();
  const base = "http://127.0.0.1:" + port;
  const secret = randomBytes(48).toString("hex");
  const env = { ...runtime, HOST: "127.0.0.1", PORT: String(port), AUTH_MODE: "jwt", JWT_SECRET: secret };
  const child = spawn(binary, [], { cwd, env, stdio: ["ignore", "ignore", "pipe"] });
  let diagnostic = "";
  child.stderr.on("data", (chunk) => { diagnostic = (diagnostic + chunk).slice(-4096); });
  const closed = new Promise((resolve) => child.once("close", resolve));
  let failed = false;
  child.once("error", () => { failed = true; });
  const running = () => !failed && child.exitCode === null && child.signalCode === null;
  try {
    const start = performance.now();
    let ready = false;
    while (running() && performance.now() - start < 45000) {
      if (diagnostic.includes("API listening")) {
        check(exercise, "A stale generated API reached its serving path");
        try {
          const health = await fetch(base + "/health", { redirect: "error", signal: AbortSignal.timeout(1200) });
          await health.body?.cancel();
          if (health.ok && running()) { ready = true; break; }
        } catch { /* the listener may still be binding */ }
      }
      await wait(80);
    }
    if (!exercise) {
      check(child.exitCode === 1 && diagnostic.includes("Database initialization failed"),
        "Expected the generated API to reject stale schema");
      return;
    }
    check(ready && running(), "Generated API failed to become ready");
    await exercise(client(base, secret));
    check(running(), "Generated API stopped during verification");
  } finally {
    if (running()) {
      child.kill("SIGTERM");
      const force = setTimeout(() => child.kill("SIGKILL"), 12000);
      try { await closed; } finally { clearTimeout(force); }
      if (child.signalCode === "SIGKILL") throw new GateFailure("Generated API shutdown timed out");
      check(child.exitCode === 0, "Generated API did not stop gracefully");
    } else await closed;
  }
}

module.exports = service;
