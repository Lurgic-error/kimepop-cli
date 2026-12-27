const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { execFileSync } = require("node:child_process");

test("SQLite managed expression indexes survive regeneration, deny stale approval, and preserve manual indexes", async (t) => {
  const { DatabaseSync } = require("node:sqlite");
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "kp-indexes-"));
  const root = path.join(parent, "catalog");
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const file = path.join(parent, "catalog.db");
  const env = { ...process.env, DATABASE_URL: file, KIMEPOP_MIGRATION_ACTOR: "fixture", DB_DRIVER: "sqlite" };
  const run = (cwd, ...args) =>
    execFileSync(process.execPath, [require.resolve("../bin/cli"), ...args], {
      cwd,
      env,
      stdio: "pipe",
      encoding: "utf8",
    });
  run(parent, "new", "catalog", "--db", "sqlite");
  const db = new DatabaseSync(file);
  t.after(() => db.close());
  db.exec(
    "CREATE TABLE kp_documents(collection TEXT, record TEXT, payload TEXT, PRIMARY KEY(collection, record)); CREATE INDEX manual ON kp_documents(record)",
  );
  const insert = (id, code) =>
    db
      .prepare("INSERT INTO kp_documents VALUES ('product',?,?)")
      .run(id, JSON.stringify({ code, region: "NA" }));
  insert("1", "A");
  insert("2", "A");
  const indexes = [
    { fields: { region: 1, code: -1 }, options: { unique: true } },
    { fields: { code: -1, region: 1 } },
  ];
  run(
    root,
    "m",
    "product",
    "-f",
    "region:string!,code:string!",
    "--module-options",
    JSON.stringify({ indexes }),
  );
  const inspect = (action, ...args) => JSON.parse(run(root, "indexes", action, "product", "--json", ...args));
  const apply = (review) => inspect("apply", "--approve", review.approval);
  const blocked = inspect("plan");
  assert.equal(blocked.issues.length, 1);
  assert.ok(!blocked.approval);
  db.exec("DELETE FROM kp_documents WHERE record='2'");
  const stale = inspect("plan");
  assert.equal(stale.create.length, 2);
  insert("3", "B");
  assert.throws(() => apply(stale), /changed|stale/i);
  const result = apply(inspect("plan"));
  assert.equal(result.active.length, 2);
  const unique = result.active.find((x) => x.unique);
  const manual = () => db.prepare("select count(*) as n from sqlite_master where name='manual'").get().n;
  assert.equal(manual(), 1);
  assert.throws(() => insert("4", "A"), /UNIQUE/);
  db.prepare("INSERT INTO kp_documents VALUES ('other','1',?)").run(
    JSON.stringify({ region: "NA", code: "A" }),
  );
  const { expression } = require("../templates/core/db/indexKey");
  const exp = expression("sqlite", "product", "region", false);
  const explain = db
    .prepare("EXPLAIN QUERY PLAN SELECT record FROM kp_documents WHERE " + exp + "=?")
    .all(JSON.stringify("NA"));
  assert.ok(
    explain.some((r) => r.detail.includes(unique.name)),
    JSON.stringify(explain),
  );
  assert.equal(inspect("status").active.length, 2);
  assert.ok(!inspect("plan").approval);
  const workspace = require("../gui/project")(root, [process.execPath, require.resolve("../bin/cli")]);
  const current = workspace.read();
  current.design.modules[0].behavior.indexes.splice(0, 1);
  const change = await workspace.review(current.revision, current.design);
  workspace.apply(change.id);
  const retire = inspect("plan");
  assert.equal(retire.drop.length, 1);
  assert.equal(retire.drop[0].name, unique.name);
  assert.equal(apply(retire).active.length, 1);
  insert("4", "A");
  assert.equal(manual(), 1);
  assert.throws(() => apply(retire), /changed|stale/i);
  // A manual object with a managed name must never be silently adopted/dropped.
  const remaining = inspect("status").active[0];
  db.exec(
    "DROP INDEX " + remaining.name + "; CREATE INDEX " + remaining.name + " ON kp_documents(collection)",
  );
  const drift = inspect("plan");
  assert.match(drift.issues[0], /changed outside/);
  assert.ok(!drift.approval);
  const source = path.join(root, "src/modules/product/product.spec.js");
  const before = fs.readFileSync(source, "utf8");
  fs.writeFileSync(source, before.replace('"code": -1', '"code": 1'));
  assert.throws(() => inspect("plan"), /regenerate/i);
  fs.writeFileSync(source, before);
  assert.equal(manual(), 1);
});
