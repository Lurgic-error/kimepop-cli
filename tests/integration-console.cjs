const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID, randomBytes } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { setTimeout: delay } = require("node:timers/promises");
const { once } = require("node:events");
const jwt = require("jsonwebtoken");
const { integrationFiles } = require("../gui/integrations");
const sample = require("./fixtures/service-links.json");

const key = () => randomBytes(36).toString("hex");
const cli = require.resolve("../bin/cli.js");
const host = require("../gui/server");

async function fixture(t, runtime) {
  const go = runtime === "go";
  const old = process.env;
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-link-proxy-")));
  const root = path.join(dir, "orders");
  const signing = key();
  process.env = Object.fromEntries(
    Object.entries(old).filter(([k]) =>
      /^(HOME|PATH|USER|TMPDIR|GOMAXPROCS|GOCACHE|GOMODCACHE|GOPROXY|NODE_PATH|KIMEPOP_GO)$/.test(k),
    ),
  );
  Object.assign(process.env, {
    KIMEPOP_GUI_HOME: path.join(dir, "private"),
    AUTH_MODE: "jwt",
    JWT_SECRET: signing,
    NODE_ENV: "test",
    APP_ENV: "test",
    LOG_LEVEL: "silent",
    DB_DRIVER: "sqlite",
    DATABASE_URL: path.join(dir, "fixture.db"),
    KIMEPOP_INTEGRATION_MONITOR_TOKEN: key(),
    KIMEPOP_INTEGRATION_OPERATOR_TOKEN: key(),
  });
  let server;
  t.after(async () => {
    if (server) {
      server.close();
      await once(server, "close");
    }
    process.env = old;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const run = (cwd, ...args) =>
    execFileSync(go ? process.env.KIMEPOP_GO : process.execPath, go ? args : [cli, ...args], {
      cwd,
      stdio: "pipe",
    });
  run(dir, "new", "orders", "--db", "sqlite");
  run(root, "m", "order", "-f", "code:string!,count:integer");
  if (!go) {
    run(root, "migrate", "create", "base");
    run(root, "migrate", "apply");
  }
  const services = sample.services.map((s) => (s.name === "orders" ? { ...s, runtime } : s));
  const files = integrationFiles(services, sample.integrations, "orders");
  fs.mkdirSync(path.join(root, "integrations"));
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(root, name), body);
  let session;
  const intercept = t.mock.method(console, "log", (message) => {
    const marker = String(message).match(/#project=([a-f0-9-]+)/);
    if (marker) session = marker[1];
  });
  server = await host({ port: 0, project: root });
  intercept.mock.restore();
  assert.ok(session, "private project host opened");
  const origin = "http://127.0.0.1:" + server.address().port;
  const call = async (route, payload = {}, token = session) => {
    const response = await fetch(origin + route, {
      method: "POST",
      headers: { origin, "content-type": "application/json", "x-kimepop-session": token },
      body: JSON.stringify(payload),
    });
    return { status: response.status, body: response.ok ? await response.json() : null };
  };
  const { revision } = (await call("/project")).body;
  const operation = (action, data = {}, token) => call("/operations", { action, revision, ...data }, token);
  const manage = async (action) => {
    const id = randomUUID();
    assert.equal((await operation(action, { id, confirmed: true })).status, 200);
    for (let i = 0; i < 1200; i++) {
      const status = (await operation("status")).body;
      const run = status.runs.find((v) => v.id === id);
      if (run?.finished) {
        assert.equal(run.status, "Passed", run.message);
        return status.server.origin;
      }
      await delay(100);
    }
    throw Error("Managed service did not complete.");
  };
  const address = await manage("start");
  return { address, root, operation, manage, revision, signing };
}
for (const runtime of ["node", "go"]) {
  test(
    runtime +
      " service monitor is session-bound, rejects arbitrary destinations and redrives only a reviewed dead letter",
    async (t) => {
      const { address, root, operation, manage, signing } = await fixture(t, runtime);
      try {
        const anonymous = await operation("integrationStatus", {}, "unknown");
        assert.equal(anonymous.status, 403);
        assert.equal((await operation("integrationStatus", { origin: "http://127.0.0.1:1" })).status, 422);
        assert.equal((await operation("integrationStatus", { revision: "other" })).status, 422);
        const probe=await operation("integrationHealth");
        assert.equal(probe.status,200);
        assert.equal(probe.body.service,"orders");
        assert.equal(probe.body.readiness,"ready");
        assert.ok(Number.isFinite(Date.parse(probe.body.checkedAt)));
        assert.deepEqual(Object.keys(probe.body).sort(),["checkedAt","integrations","readiness","service"]);
        assert.deepEqual(Object.keys(probe.body.integrations[0]).sort(),["enabled","id","version"]);
        assert.equal((await operation("integrationHealth",{},"unknown")).status,403);
        for(const extra of [{origin:"http://127.0.0.1:1"},{revision:"other"},{path:"/health"}])
          assert.equal((await operation("integrationHealth",extra)).status,422);
        const state = await operation("integrationStatus");
        assert.equal(state.status, 200);
        assert.equal(state.body.service, "orders");
        assert.equal(state.body.integrations.length, 1);
        assert.equal(state.body.deadLetters.length, 0);
        const queue = { linkId: state.body.integrations[0].id, version: 1, queue: "failed", after: "" };
        const inspect = (changes = {}, session) => operation("integrationDeliveries", { ...queue, ...changes }, session);
        assert.equal((await inspect({}, "unknown")).status, 403);
        for (const change of [{ version: 2 }, { linkId: "other" }, { after: "bad" }, { queue: "all" }, { revision: "other" }, { origin: "http://127.0.0.1:1" }]) {
          assert.equal((await inspect(change)).status, 422);
        }
        assert.equal(state.body.deliveryPageSize, 32);
        assert.deepEqual((await inspect()).body.rows, []);
        assert.deepEqual((await inspect({ queue: "pending" })).body.rows, []);
        assert.equal(
          (
            await fetch(address + "/_kimepop/integrations", {
              headers: { authorization: "Bearer " + process.env.KIMEPOP_INTEGRATION_MONITOR_TOKEN },
            })
          ).status,
          401,
        );
        const token = jwt.sign({ userId: "tester", permissions: ["order:create"] }, signing, {
          expiresIn: "5m",
        });
        const result = await fetch(address + "/api/v1/orders", {
          method: "POST",
          headers: { authorization: "Bearer " + token, "content-type": "application/json" },
          body: JSON.stringify({ code: "never-export" }),
        });
        assert.equal(result.status, 201);
        let dead;
        for (let i = 0; i < 60 && !dead; i++) {
          const status = await operation("integrationStatus");
          assert.ok(!JSON.stringify(status).includes("never-export"));
          dead = status.body.deadLetters[0];
          if (!dead) await delay(100);
        }
        assert.ok(dead);
        const page = await inspect();
        assert.equal(page.status, 200);
        assert.equal(page.body.rows[0].deliveryId, dead.deliveryId);
        assert.equal(page.body.rows[0].state, "failed");
        assert.doesNotMatch(JSON.stringify(page.body), /never-export|Bearer /i);
        assert.equal((await inspect({ queue:"pending", after: dead.deliveryId })).status, 422);
        const attempt = {
          id: randomUUID(),
          linkId: dead.id,
          deliveryId: dead.deliveryId,
          attempts: dead.attempts,
          confirmed: true,
        };
        const receipt = () => operation("integrationReceipt", { id: attempt.id });
        assert.equal((await receipt()).body.status, "unknown");
        assert.equal((await operation("redriveIntegration", { ...attempt, confirmed: false })).status, 422);
        assert.equal((await operation("redriveIntegration", { ...attempt, extra: true })).status, 422);
        assert.equal(
          (await operation("redriveIntegration", { ...attempt, deliveryId: "../bad" })).status,
          422,
        );
        const post = await operation("redriveIntegration", attempt);
        assert.equal(post.status, 200);
        assert.equal(post.body.requestId, attempt.id);
        assert.equal(post.body.status, "queued");
        assert.deepEqual((await receipt()).body, post.body);
        assert.equal((await operation("redriveIntegration", { ...attempt, id: randomUUID() })).status, 422);
        const scope = path.join(root, "integrations/contracts.json");
        const original = fs.readFileSync(scope);
        fs.appendFileSync(scope, "\n");
        assert.equal((await operation("integrationStatus")).status, 422);
        assert.equal((await inspect()).status, 422);
        fs.writeFileSync(scope, original);
      } finally {
        await manage("stop");
      }
      assert.equal((await operation("integrationStatus")).status, 422);
    },
  );
}
