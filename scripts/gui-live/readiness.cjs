// Fault only this run's private databases. The shell wrapper owns cleanup
// and resumes the fixtures even if the test runner is interrupted.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { cfg, db, wait } = require("./env.cjs");

const { R, KIMEPOP_GO } = process.env;
if (
  process.env.KP_LIVE_FIXTURE !== "1" ||
  process.cwd() !== __dirname ||
  !/^kpguide[0-9a-f]{8}$/.test(cfg.tag) ||
  KIMEPOP_GO !== path.join(__dirname, "kimepop-go")
) {
  throw Error("Run with scripts/verify-gui-live.sh --readiness");
}
process.env.KIMEPOP_GUI_TEST_GO = KIMEPOP_GO;
const { service } = require(path.join(R, "tests/fixtures/workflow-service.cjs"));

function pause(driver) {
  if (driver === "mongodb") {
    const pid = Number(fs.readFileSync("mongo.pid", "utf8").trim());
    assert.ok(Number.isSafeInteger(pid) && pid > 1);
    const signal = (name) => {
      const cmd = execFileSync("ps", ["-p", String(pid), "-o", "command="], { encoding: "utf8" });
      assert.ok(cmd.includes(__dirname + "/mongodata") && cmd.includes("mongod"));
      process.kill(pid, name);
    };
    signal("SIGSTOP");
    return () => signal("SIGCONT");
  }
  const name = cfg.tag + (driver === "postgres" ? "pg" : "my");
  const control = (action) => execFileSync("docker", [action, name], { timeout: 18000, stdio: "pipe" });
  control("pause");
  return () => control("unpause");
}

for (const driver of ["postgres", "mysql", "mongodb"]) {
  for (const runtime of ["go", "node"]) {
    test(
      runtime + " " + driver + " readiness reports outage and recovery on one managed listener",
      { timeout: 240000 },
      async (t) => {
        const env = db(runtime, driver, "kpready" + runtime, true);
        const { server, request } = await service(t, runtime, undefined, {
          driver,
          uri: () => env.DATABASE_URL,
          settings: {
            MONGO_URI: env.MONGO_URI,
            MYSQL_SERVER_PUBLIC_KEY_FILE: env.MYSQL_SERVER_PUBLIC_KEY_FILE,
          },
        });
        const origin = server.origin();
        const get = (route) =>
          fetch(origin + route, { redirect: "error", signal: AbortSignal.timeout(8000) });
        const inspect = async (expected) => {
          const reply = await get("/ready");
          assert.equal(reply.status, expected);
          assert.ok(reply.headers.get("cache-control")?.includes("no-store"));
          const body = await reply.json();
          assert.ok(
            Object.keys(body).length === 1 && body.success === (expected === 200),
            "Readiness must return only availability",
          );
        };
        const health = () => server.checkHealth(AbortSignal.timeout(8000));
        const list = async () => assert.equal((await request("reader", "GET")).code, 200);
        await list();
        await inspect(200);
        assert.equal(await health(), "ready");
        const resume = pause(driver);
        try {
          // Wait for all four checks even if an assertion fails so the outage
          // is held until both the UI action and the HTTP probe have settled.
          const checks = await Promise.allSettled([
            inspect(503),
            inspect(503),
            assert.rejects(health(), /readiness/i),
            get("/health").then(async (reply) => {
              await reply.body?.cancel();
              assert.equal(reply.status, 200);
            }),
          ]);
          for (const check of checks) if (check.status === "rejected") throw check.reason;
        } finally {
          resume();
        }
        const deadline = Date.now() + 45000;
        while ((await health().catch(() => null)) !== "ready") {
          if (Date.now() > deadline) assert.fail("Readiness did not recover");
          await wait(300);
        }
        assert.equal(server.origin(), origin);
        await inspect(200);
        await list();
        assert.equal(await server.stop(), true);
      },
    );
  }
}
