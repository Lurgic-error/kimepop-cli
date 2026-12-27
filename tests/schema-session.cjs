// Project-local host, real CLI child processes and durable receipts. No HTTP mocks.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const project = require("../gui/project");
for (const runtime of ["go", "node"])
  test(runtime + " migration host binds checks to project, records, connection and operation", async (t) => {
    const temp = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "kp-schema-session-"));
    t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
    const root = path.join(temp, "catalog");
    process.env.KIMEPOP_GUI_HOME = path.join(temp, "private");
    const dbfile = path.join(root, "test.db");
    process.env.DATABASE_URL = dbfile;
    const go = runtime === "go";
    const cli = go
      ? [process.env.KIMEPOP_GO || "kimepop-go"]
      : [process.execPath, require.resolve("../bin/cli")];
    const run = (cwd, ...args) =>
      execFileSync(cli[0], [...cli.slice(1), ...args], { cwd, encoding: "utf8", stdio: "pipe" });
    run(temp, "new", "catalog", "--db", "sqlite");
    run(root, "m", "item", "-f", "name:string!");
    run(root, "migrate", "create", "initial");
    run(root, "migrate", "apply");
    run(root, "m", "bill", "-f", "name:string");
    const service = project(root, cli);
    t.after(() => service.console.close());
    const { revision } = service.read();
    const { revisionPlan, apply, status } = service.migrations;
    const plan = (extra = {}) => revisionPlan({ revision, wholeProject: true, ...extra });
    const submit = ({ id, kind }) => apply({ id, kind, confirmed: true });
    for (const wrong of [
      { wholeProject: false },
      { wholeProject: "true" },
      { target: "not-real" },
      { target: "item" },
      { revision: "" },
      { name: "../wrong" },
      { rollback: "1" },
    ])
      await assert.rejects(plan(wrong));
    const first = await plan();
    await assert.rejects(submit({ ...first, kind: "rollback" }));
    await assert.rejects(apply({ ...first, confirmed: false }));
    process.env.DATABASE_URL = path.join(root, "other.db");
    await assert.rejects(submit(first), /Connection/);
    process.env.DATABASE_URL = dbfile;
    assert.ok(!fs.existsSync(path.join(root, "other.db")));
    const next = await plan();
    const db = require("better-sqlite3")(dbfile);
    t.after(() => db.close());
    const put = (collection, id, values) =>
      db
        .prepare(go ? "INSERT INTO kp_records VALUES(?,?,1,?)" : "INSERT INTO kp_documents VALUES(?,?,?)")
        .run(collection, id, JSON.stringify(values));
    put("item", "one", { name: "sensitive", itemId: "one", version: 1 });
    const stale = submit(next);
    assert.equal(status({ id: next.id }).status, "pending");
    assert.equal((await stale).status, "rejected");
    assert.equal(status({ id: next.id }).status, "rejected");
    assert.equal(fs.readdirSync(path.join(root, go ? "migrations" : "migrations/kimepop")).length, 1);
    const reviewed = await plan();
    const running = submit(reviewed);
    assert.equal(status({ id: reviewed.id }).status, "pending");
    await assert.rejects(submit(reviewed));
    const result = await running;
    assert.equal(result.status, "complete");
    const reopened = project(root, cli);
    t.after(() => reopened.console.close());
    const { migrations } = reopened;
    assert.equal(migrations.status({ id: reviewed.id }).file, "000002-guided-fields.json");
    assert.equal(migrations.status({ id: next.id }).status, "rejected");
    const rollback = await migrations.revisionPlan({
      revision: reopened.read().revision,
      wholeProject: true,
      rollback: true,
    });
    put("bill", "two", { billId: "two", version: 1 });
    const blocked = await migrations.apply({ ...rollback, confirmed: true });
    assert.equal(blocked.status, "rejected");
    assert.match(blocked.message, /contain data/);
    assert.match(run(root, "migrate", "verify"), /verified/);
    const entries = reopened.console.migrationHistory().list();
    assert.deepEqual(
      entries.map((e) => e.status),
      ["rejected", "complete", "rejected"],
    );
    assert.doesNotMatch(JSON.stringify(entries), /sensitive|DATABASE_URL|test\.db/);
  });
