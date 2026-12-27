// Run only the synthetic builder archive produced in connection-designer.cjs.
// Both binaries use private, unrelated databases and ephemeral local test identities.
const assert = require("node:assert/strict");
const { spawn, execFileSync } = require("node:child_process");
const { once } = require("node:events");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs"),
  path = require("node:path"),
  net = require("node:net");
const { setTimeout: sleep } = require("node:timers/promises");
const jwt = require("jsonwebtoken");

async function port() {
  const listener = net.createServer().listen(0, "127.0.0.1");
  await once(listener, "listening");
  const p = listener.address().port;
  await new Promise((resolve) => listener.close(resolve));
  return p;
}

module.exports = async function runPair(t, dir, files, link) {
  for (const [name, bytes] of Object.entries(files)) {
    const dest = path.resolve(dir, name);
    assert.ok(dest.startsWith(path.join(dir, "orders") + path.sep));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, bytes, { flag: "wx" });
  }
  const services = new Map();
  const started = [];
  try {
    for (const name of ["invoicing", "orders"]) {
      const cwd = path.join(dir, "orders", "services", name);
      const binary = path.join(dir, name + "-server");
      for (const [step, args] of [
        ["contract tests", ["test", "-mod=readonly", "-count=1", "./integrations"]],
        ["build", ["build", "-mod=readonly", "-o", binary, "."]],
      ]) {
        const then = performance.now();
        execFileSync("go", args, { cwd, stdio: "pipe", timeout: 120000 });
        t.diagnostic(name + " " + step + " " + Math.round(performance.now() - then) + " ms");
      }
      const servicePort = await port();
      const env = {
        PATH: process.env.PATH,
        HOME: dir,
        APP_ENV: "test",
        DB_DRIVER: "sqlite",
        DATABASE_URL: path.join(dir, name + ".db"),
        HOST: "127.0.0.1",
        PORT: String(servicePort),
        AUTH_MODE: "jwt",
        JWT_SECRET: randomBytes(40).toString("hex"),
      };
      const sign = (userId, permissions) =>
        jwt.sign({ userId, permissions }, env.JWT_SECRET, { expiresIn: "5m" });
      const base = "http://127.0.0.1:" + servicePort;
      if (name === link.source) {
        const target = services.get(link.target);
        const prefix = "KIMEPOP_LINK_" + link.id.toUpperCase().replaceAll("-", "_");
        env[prefix + "_ORIGIN"] = target.base;
        env[prefix + "_TOKEN"] = target.sign("service:" + name + ":" + link.id, [link.permission]);
      }
      const child = spawn(binary, [], { cwd, env, stdio: "ignore" });
      started.push(child);
      const request = async (route, permissions, body) => {
        const res = await fetch(base + route, {
          method: body ? "POST" : "GET",
          headers: {
            Authorization: "Bearer " + sign("operator", permissions),
            "Content-Type": "application/json",
          },
          body: body && JSON.stringify(body),
          signal: AbortSignal.timeout(5000),
        });
        assert.equal(res.status, body ? 201 : 200, route + " HTTP " + res.status);
        return (await res.json()).data;
      };
      services.set(name, { base, request, sign });
      let ready = false;
      for (let i = 0; i < 160; i++) {
        assert.equal(child.exitCode, null, name + " stopped before readiness");
        try {
          if ((await fetch(base + "/health", { signal: AbortSignal.timeout(1000) })).ok) {
            ready = true;
            break;
          }
        } catch {}
        await sleep(100);
      }
      assert.ok(ready, name + " did not become ready");
    }
    const list = () => services.get("invoicing").request("/api/v1/invoices", ["invoice:read"]);
    assert.deepEqual(await list(), []);
    await services.get("orders").request("/api/v1/orders", ["order:create"], { code: "QUARTZ", count: 9 });
    let rows = [];
    for (let i = 0; i < 100 && !rows.length; i++) {
      rows = await list();
      if (!rows.length) await sleep(100);
    }
    assert.equal(rows.length, 1);
    assert.equal(rows[0].reference, "quartz");
    assert.equal(rows[0].quantity, 9);
    assert.equal((await list()).length, 1);
    t.diagnostic("REST v2 · isolated SQLite files · one lowercase invoice after builder shutdown");
  } finally {
    for (const child of started.reverse())
      if (child.exitCode === null && child.signalCode === null) {
        const exit = once(child, "exit");
        child.kill();
        await exit;
      }
  }
};
