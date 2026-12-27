// Only loopback services generated for this test. No customer credentials, ports or databases.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { setTimeout: delay } = require("node:timers/promises");
const { execFileSync } = require("node:child_process");
const setup = require("./workspace-fixture.cjs");

for (const runtime of ["node", "go"])
  test(
    runtime +
      " workspace confirms locally allocated ports, restart, health and stop on isolated SQLite services",
    {
      skip: process.env.KP_OPERATIONS_LIVE !== "1" || (runtime === "go" && !process.env.KIMEPOP_GO),
      timeout: 390000,
    },
    async (t) => {
      const privateHome = fs.mkdtempSync(path.join(os.tmpdir(), "kp-ws-ops-"));
      const prior = { ...process.env };
      for (const key in process.env)
        if (
          /^(?:JWT_|AUTH_|OIDC_|DATABASE_|MONGO_|DB_|APP_ENV|ENVIRONMENT|KIMEPOP_(?!GO$|GUI_TEST_GO$|NODE_CLI$))/.test(
            key,
          )
        )
          delete process.env[key];
      Object.assign(process.env, {
        KIMEPOP_GUI_HOME: privateHome,
        APP_ENV: "development",
        AUTH_MODE: "dev",
        DB_DRIVER: "sqlite",
        NODE_ENV: "test",
        LOG_LEVEL: "silent",
      });
      t.after(() => {
        process.env = prior;
        fs.rmSync(privateHome, { recursive: true, force: true });
      });
      const { read, root, request } = await setup(t, runtime);
      const busy = require("node:net").createServer((socket) => socket.destroy());
      await new Promise((resolve, reject) => busy.once("error", reject).listen(0, "127.0.0.1", resolve));
      t.after(() => busy.close());
      const file = path.join(root, "services.json");
      const manifest = JSON.parse(fs.readFileSync(file));
      manifest.services[0].port = busy.address().port;
      fs.writeFileSync(file, JSON.stringify(manifest));
      const selection = manifest.services.map((s) => s.name);
      for (const name of selection) {
        const cwd = path.join(root, "services", name);
        const db = path.join(cwd, "app.db");
        const env = { ...process.env, DATABASE_URL: db };
        const options = { cwd, env, stdio: "pipe", timeout: 60000 };
        if (runtime === "go") {
          execFileSync(process.env.KIMEPOP_GO, ["migrate", "create", "initial"], options);
          execFileSync(process.env.KIMEPOP_GO, ["migrate", "apply"], options);
        } else execFileSync(process.execPath, ["src/db.js", "migrate"], options);
      }
      const call = (verb, body = {}) => request("/service", { action: "operations", verb, ...body });
      async function run(task, names = selection) {
        const { revision } = await read();
        const plan = await call("plan", { revision, task, selection: names, environment: "development" });
        if (task === "start") assert.equal(plan.steps[0].portBusy, true);
        const committed = await call("commit", { id: plan.id, revision, confirmed: true, selection: names });
        assert.equal(committed.id, plan.id);
        for (let i = 0; i < 1400; i++) {
          const receipt = await call("status", { id: plan.id });
          if (receipt.state === "Running") {
            await delay(200);
            continue;
          }
          if (receipt.state !== "Passed") {
            const failure = receipt.steps.find((s) => s.state === "Failed" || s.state === "Outcome unknown");
            if (failure?.receipt) {
              const { session } = await request("/service", {
                name: failure.name,
                revision: (await read()).revision,
              });
              const { run } = await request(
                "/operations",
                { action: "lookup", id: failure.receipt },
                200,
                session,
              );
              if (run?.message) t.diagnostic("Managed command " + run.kind + " failed. " + run.message);
            }
          }
          assert.equal(
            receipt.state,
            "Passed",
            JSON.stringify(receipt.steps.map((s) => [s.name, s.operation, s.state])),
          );
          return receipt;
        }
        assert.fail("Missing operation receipt");
      }
      const start = await run("start");
      assert.ok(start.steps.every((r) => r.port > 0 && r.port !== busy.address().port));
      assert.equal(new Set(start.steps.map((s) => s.port)).size, 2);
      const status = await read();
      assert.ok(status.managed.every((s) => s.status === "Running"));
      assert.equal(status.managed.length, 2);
      await run("health");
      const selected = await run("restart", [selection[0]]);
      assert.deepEqual(
        selected.steps.map((s) => s.operation),
        ["stop", "start"],
      );
      const after = await read();
      assert.equal(after.managed.at(-1).port, status.managed.at(-1).port);
      await run("health");
      const stop = await run("stop");
      assert.deepEqual(
        stop.steps.map((s) => s.name),
        selection.slice().reverse(),
      );
      assert.ok((await read()).managed.every((s) => s.status === "Stopped"));
      assert.equal(busy.listening, true);
      for (const task of ["integration", "tests"]) {
        const suite = await run(task);
        assert.ok(suite.steps.every((step) => step.counts.passed > 0 && step.counts.failed === 0));
      }
    },
  );
