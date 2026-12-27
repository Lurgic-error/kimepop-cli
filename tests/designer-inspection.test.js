const test = require("node:test"),
  assert = require("node:assert/strict");
test("revision rows separate storage keys, operation and owning service", async () => {
  const { operation } = await import("../gui/web/project-model.mjs");
  const sql =
    "CREATE INDEX IF NOT EXISTS kp_test ON kp_records ((data ->> 'isArchived') ASC,(data ->> 'createdAt') DESC) WHERE module = 'entry';";
  const row = operation("billing", sql);
  assert.equal(row.label, "billing · entry · Create index · isArchived ↑, createdAt ↓");
  assert.equal(row.table, "kp_records");
  assert.equal(row.sql, sql);
});
test(
  "read-only plans, masked paging and denied role",
  { skip: !process.env.KP_PRIVATE_PG_BIN && !process.env.KP_INSPECTION_FIXTURE },
  async (t) => {
    const { page: inspect, inspect: catalog } = require("../gui/postgres-catalog");
    const db = await inspectionDatabase(t);
    assert.equal(db.host, "127.0.0.1");
    await db.connect();
    await db.query("CREATE TABLE kp_migrations(project text,tenant text,service text)");
    await db.query("INSERT INTO kp_migrations VALUES ('catalog','','')");
    await db.query("CREATE TABLE kp_records(module text, id text, version integer, data jsonb)");
    await db.query(
      "INSERT INTO kp_records SELECT 'entry', i::text, 1, jsonb_build_object('amount',42,'note','hidden') FROM generate_series(1,28) i",
    );
    const design = {
      name: "catalog",
      runtime: "go",
      modules: [{ name: "entry", fields: [{ name: "amount", type: "integer" }] }],
    };
    for (const key of ["absent", "entry;", "users"]) await assert.rejects(inspect(db, design, key, 0));
    await assert.rejects(inspect(db, design, "entry", -1));
    const result = await inspect(db, design, "entry", 0);
    assert.equal(result.rows.length, 25);
    assert.equal((await inspect(db, design, "entry", 1)).rows.length, 3);
    assert.ok(!JSON.stringify(result).includes("hidden"));
    const body = {
      action: "catalog",
      revision: "test",
      source: "test",
      proof: "test",
      operation: "plan",
      module: "entry",
    };
    const plan = await catalog(db, design, body);
    assert.ok(plan.nodes.length);
    assert.equal(plan.executed, false);
    assert.equal(result.more, true);
    await assert.rejects(catalog(db, design, { ...body, sql: "SELECT 1" }));
    await assert.rejects(inspect(db, { ...design, name: "other" }, "entry", 0));
    await db.query("SET ROLE pg_monitor");
    await assert.rejects(inspect(db, design, "entry", 0));
    await db.query("RESET ROLE");
  },
);

async function inspectionDatabase(t) {
  const { Client } = require("pg");
  if (process.env.KP_PRIVATE_PG_BIN) {
    // Close the connection before the fixture shuts down its private server.
    let db;
    t.after(() => db?.end());
    const fixture = await require("./fixtures/private-postgres.cjs")(t);
    await fixture.sql("CREATE DATABASE kp_inspection");
    db = new Client({ connectionString: fixture.uri("kp_inspection") });
    return db;
  }
  // Retain the explicitly opted-in loopback fixture for standalone runs.
  if (process.env.PGHOST !== "127.0.0.1") throw Error("Use a disposable loopback test database.");
  const owner = new Client();
  await owner.connect();
  const database = "test_" + require("node:crypto").randomBytes(6).toString("hex");
  const db = new Client({ database });
  let created = false;
  t.after(async () => {
    try {
      await db.end();
      if (created) await owner.query("DROP DATABASE " + database);
    } finally {
      await owner.end();
    }
  });
  await owner.query("CREATE DATABASE " + database);
  created = true;
  return db;
}
