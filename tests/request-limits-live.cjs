// Exercise the exact Environment handler and managed server against private
// databases. The fixture never accepts an operator's connection string.
const assert = require("node:assert/strict");
const test = require("node:test");
const path = require("node:path");
const settings = require("../gui/settings");
const { service } = require("./fixtures/workflow-service.cjs");
const driver = process.env.KP_LIFECYCLE_DB || "sqlite";
assert.ok(["sqlite", "postgres", "mysql", "mongodb"].includes(driver));

async function fixture(t, runtime) {
  if (driver === "sqlite") return;
  if (driver === "postgres") {
    const db = await require("./fixtures/private-postgres.cjs")(t);
    await db.sql("CREATE DATABASE kp_workflow");
    return db;
  }
  return require("./fixtures/workflow-database.cjs")(t, driver, runtime);
}

for (const runtime of ["node", "go"]) {
  const skip =
    process.env.KP_OPERATIONS_LIVE !== "1" || (runtime === "go" && !process.env.KIMEPOP_GUI_TEST_GO);
  test(
    runtime + " " + driver + " enforces saved request limits across simultaneous calls and restart",
    { skip },
    async (t) => {
      const database = await fixture(t, runtime);
      const { root, design, request, server, env } = await service(t, runtime, null, database);
      const start = () => server.start(design, "test", new AbortController().signal, []);
      const read = (user) => request(user, "GET", "", undefined, ["claim:read"]).then((r) => r.code);
      assert.equal(await read("first"), 200);
      await server.stop();
      const stateDir = path.join(path.dirname(root), "runtime");
      const open = () => settings({ root, stateDir, read: () => ({ design }) });
      const revision = open().handle({ action: "read" }).revision;
      const limits = { perUser: 3, perTenant: 5, perEndpoint: 6 };
      open().handle({ action: "update", values: {}, requestLimits: limits, confirmed: true, revision });
      env.KIMEPOP_TRAFFIC_POLICY = open().env().KIMEPOP_TRAFFIC_POLICY;
      assert.deepEqual(JSON.parse(env.KIMEPOP_TRAFFIC_POLICY), limits);
      await start();
      const results = await Promise.all(Array.from({ length: 10 }, () => read("first")));
      assert.deepEqual(results.sort(), [...Array(3).fill(200), ...Array(7).fill(429)]);
      assert.equal(await read("second"), 200);
      await server.stop();
      await start();
      assert.equal(await read("first"), 429);
      assert.equal(await read("second"), 200);
      assert.equal(await read("third"), 429);
    },
  );
}
