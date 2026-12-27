const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const postgres = require("./fixtures/private-postgres.cjs");

function fixture(t, runtime, root, db = "postgres") {
  root ??= fs.mkdtempSync(path.join(os.tmpdir(), "kp-inspection-"));
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-status-"));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  const design = { name: "inventory", runtime, database: db, nodeDatabase: db, modules: [
    { name: "crmSurvey", domain: "", fields: [{ name: "rating", type: "integer" },
      { name: "private", type: "string", readPermission: "protected" }] },
    { name: "roles", domain: "iam", fields: [] },
  ] };
  let source = "spec-1";
  const ctx = { root, stateDir, busy: () => false, read: () => ({ design, revision: source }) };
  const settings = require("../gui/settings")(ctx);
  const session = require("../gui/database")({ ...ctx, env: settings.env, settings });
  const visit = (action, body = {}) => session.handle({ action, revision: settings.snapshot().revision, ...body });
  const view = () => visit("read");
  const write = (action, body) => {
    const change = { action, revision: settings.snapshot().revision, confirmed: true, changeId: randomUUID(), ...body };
    return settings.changes.run("database", change, () => session.handle(change));
  };
  const inspect = (proof, operation, extra) =>
    visit("catalog", { source, proof, operation, ...extra });
  return { visit, view, write, inspect, root, stateDir, design, updated: () => { source = "spec-2"; } };
}

for (const runtime of ["go", "node"]) {
  test(runtime + " separates profile selection from testing and rejects unverified inspection", async (t) => {
    const { visit, view, inspect, root } = fixture(t, runtime);
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    fs.writeFileSync(path.join(root, ".env"), "DATABASE_URL=\n", { mode: 0o600 });
    const snapshot = await view();
    assert.equal(snapshot.active, "");
    assert.equal(snapshot.connection?.state, "unconfigured");
    assert.equal(snapshot.connection.comparison, "unchecked");
    assert.equal(snapshot.connection.apply, "unchecked");
    assert.equal(snapshot.connection.testedAt, undefined);
    await assert.rejects(visit("test"), /Configure a connection/);
    await assert.rejects(inspect(randomUUID(), "overview"), /Test the selected profile/);
    assert.equal(fs.existsSync(path.join(root, "app.db")), false);
  });
}

test("PostgreSQL inspections bind to one test, scope and source and never return records", {
  skip: !process.env.KP_PRIVATE_PG_BIN,
}, async (t) => {
  const old = process.env.KIMEPOP_INSPECT_POSTGRES;
  t.after(() => {
    if (old === undefined) delete process.env.KIMEPOP_INSPECT_POSTGRES;
    else process.env.KIMEPOP_INSPECT_POSTGRES = old;
  });
  process.env.KIMEPOP_INSPECT_POSTGRES = "1";
  const pg = await postgres(t);
  await pg.sql("CREATE DATABASE kp_inspect");
  const sql = (q, values) => pg.sql(q, values, "kp_inspect");
  await sql("CREATE TABLE kp_records(module TEXT NOT NULL,id TEXT NOT NULL,version INTEGER NOT NULL,data JSONB NOT NULL,PRIMARY KEY(module,id))");
  await sql("CREATE TABLE kp_migrations(version INTEGER PRIMARY KEY,project TEXT,tenant TEXT,service TEXT)");
  await sql("INSERT INTO kp_migrations VALUES(1,'inventory','','')");
  await sql("CREATE INDEX kp_000000000000000000000000 ON kp_records ((data->>'rating')) WHERE module='crmSurvey'");
  await sql("GRANT SELECT ON kp_records, kp_migrations TO kp_reader");
  await sql("INSERT INTO kp_records VALUES ('crmSurvey', 'protected-id', 1, $1)", [
    JSON.stringify({ rating: 5, private: "protected-value" }),
  ]);
  const { visit, view, write, inspect, root, stateDir, design, updated } = fixture(t, "go");
  await sql(`CREATE SCHEMA archive;
  CREATE TABLE archive.zones (code text PRIMARY KEY);
  CREATE TABLE archive.stores (key text PRIMARY KEY,revision integer NOT NULL DEFAULT 1,zone text REFERENCES archive.zones(code) ON DELETE RESTRICT,caption text NOT NULL,private_note text DEFAULT 'protected-value',UNIQUE(zone,caption));
  INSERT INTO archive.stores(key,caption) VALUES ('protected-id','protected-name');
  GRANT USAGE ON SCHEMA archive TO kp_reader;
  GRANT SELECT ON archive.stores,archive.zones TO kp_reader;`);
  design.modules.push({name:"depot",fields:[{name:"label",type:"string",required:true},{name:"zone",type:"string"}],behavior:{actions:["list","find"],bulk:false,existingTable:{schema:"archive",table:"stores",id:"key",version:"revision",columns:{label:"caption",zone:"zone"}}}});
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const connect = (user) => write("connect", { name: user.slice(3), uri: pg.uri("kp_inspect", user) });
  const saved = await connect("kp_reader");
  assert.equal((await view()).connection.state, "untested");
  const { connection: reader } = await visit("test");
  assert.equal(reader.state, "reachable");
  assert.equal(reader.read, "available");
  assert.equal(reader.apply, "restricted");
  assert.ok(reader.proof && Number.isFinite(Date.parse(reader.testedAt)));
  const overview = await inspect(reader.proof, "overview");
  assert.equal(overview.database, "kp_inspect");
  const mapped=overview.mappings.find(t=>t.module==="depot");
  assert.equal(mapped.source,"archive.stores");
  assert.equal(mapped.columns.find(c=>c.name==="revision").hasDefault,true);
  assert.equal(mapped.columns.find(c=>c.name==="zone").required,false);
  assert.ok(mapped.keys.some(k=>k.kind==="primary" && k.columns.join()==="key"));
  assert.ok(mapped.keys.some(k=>k.kind==="unique" && k.columns.join()==="zone,caption"));
  assert.ok(mapped.keys.some(k=>k.kind==="foreign" && k.onDelete==="restrict" && k.target==="archive.zones"));
  assert.doesNotMatch(JSON.stringify(overview),/private_note|protected-/);
  assert.ok(overview.indexes.some((i) => i.name === "kp_000000000000000000000000" && i.scans >= 0));
  assert.ok(overview.tables.some((r) => r.name === "kp_records"));
  const plan = await inspect(reader.proof, "plan", { module: "crmSurvey" });
  assert.equal(plan.executed, false);
  assert.equal(plan.readOnly, true);
  assert.ok(plan.nodes.length > 0);
  assert.doesNotMatch(JSON.stringify([overview, plan, await view()]), /protected-|kp_reader|postgres:|password/i);
  for (const extra of [
    { sql: "SELECT 1", module: "crmSurvey" }, { module: "roles" }, { module: "missing" },
    { module: "crmSurvey", analyze: true }, { module: "crmSurvey", page: -1 }, { module: ["crmSurvey"] },
  ]) await assert.rejects(inspect(reader.proof, "plan", extra));
  await assert.rejects(inspect(reader.proof, "overview", { source: "stale" }));
  const page = { moduleName: "crmSurvey", page: 0, proof: reader.proof, source: "spec-1" };
  const masked = await visit("inspect", page);
  assert.deepEqual(masked.rows, [{ version: 1, present: ["rating"] }]);
  assert.ok(!/protected-|private|postgres:|password/i.test(JSON.stringify(masked)));
  const audit = path.join(stateDir,"inspection-audit");
  const logs = () => fs.readdirSync(audit).map((name) => {
    const file = path.join(audit,name);
    assert.equal(fs.statSync(file).mode & 0o077,0);
    const event = JSON.parse(fs.readFileSync(file));
    assert.ok(!JSON.stringify(event).includes(reader.proof));
    assert.ok(!/protected-|private|rating|kp_reader|postgres:|password/i.test(JSON.stringify(event)));
    return event;
  });
  const journal = logs();
  assert.equal(journal.length,10);
  assert.deepEqual(journal.filter((item) => item.outcome === "allowed").map((item)=>item.operation).sort(),
    ["overview","plan","rows"]);
  assert.equal(journal.filter((item) => item.outcome === "denied").length,7);
  assert.ok(logs().some((item)=>item.operation === "rows" && item.count === 1 && item.outcome === "allowed"));
  fs.renameSync(audit,audit+"-saved");
  fs.writeFileSync(audit,"cannot append");
  await assert.rejects(visit("inspect", page), /audit/);
  assert.equal(fs.readFileSync(audit,"utf8"),"cannot append");
  fs.unlinkSync(audit);
  fs.renameSync(audit+"-saved",audit);
  await assert.rejects(visit("inspect", { ...page, sql: "SELECT 1" }));
  await assert.rejects(visit("inspect", { ...page, proof: randomUUID() }));
  await assert.rejects(visit("inspect", { ...page, source: "spec-2" }));
  delete process.env.KIMEPOP_INSPECT_POSTGRES;
  await assert.rejects(inspect(reader.proof, "plan", { module: "crmSurvey" }), /not enabled/);
  process.env.KIMEPOP_INSPECT_POSTGRES = "1";
  await sql("UPDATE kp_migrations SET project='other'");
  await assert.rejects(inspect(reader.proof, "overview"), /history|project/);
  await assert.rejects(visit("inspect", page));
  await sql("UPDATE kp_migrations SET project='inventory'");
  await sql("INSERT INTO kp_migrations VALUES(2,NULL,'','')");
  await assert.rejects(inspect(reader.proof, "overview"));
  await assert.rejects(visit("inspect", page));
  await sql("DELETE FROM kp_migrations WHERE version=2");
  await connect("kp_denied");
  const denied = (await visit("test")).connection;
  assert.equal(denied.read, "restricted");
  assert.equal(denied.apply, "restricted");
  await assert.rejects(inspect(reader.proof, "overview"));
  await assert.rejects(inspect(denied.proof, "overview"));
  assert.ok(logs().some((item)=>item.outcome === "denied"));
  await write("activate", { id: saved.active });
  assert.equal((await view()).connection.state, "untested");
  const retested = (await visit("test")).connection;
  assert.notEqual(retested.proof, reader.proof);
  updated();
  assert.equal((await view()).connection.state, "stale");
  await assert.rejects(inspect(retested.proof, "overview"));
  await write("activate", { id: "" });
  for (const [name, uri, message] of [
    ["Invalid account", pg.uri("kp_inspect", "kp_owner").replace("kp_owner:", "unassigned:"), /Sign-in failed/],
    ["Missing target", pg.uri("kp_absent"), /database was not found/],
  ]) {
    const redactedFailure = (error) => {
      assert.match(error.message, message);
      assert.doesNotMatch(error.message, /unassigned|kp_absent|postgres:|password/i);
      return true;
    };
    fs.writeFileSync(path.join(root, ".env"), "DATABASE_URL=" + uri + "\n", { mode: 0o600 });
    await assert.rejects(visit("test"), redactedFailure);
    assert.equal((await view()).connection.state, "failed");
    await assert.rejects(write("connect", { name, uri }), redactedFailure);
    assert.equal((await view()).active, "");
  }
  assert.equal((await sql("SELECT count(*) AS n FROM kp_records"))[0].n, "1");
});

test("Node document inspection binds to the verified ledger and projects only present public fields", {
  skip: !process.env.KP_PRIVATE_PG_BIN,
}, async (t) => {
  const old = process.env.KIMEPOP_INSPECT_POSTGRES;
  t.after(() => {
    if (old === undefined) delete process.env.KIMEPOP_INSPECT_POSTGRES;
    else process.env.KIMEPOP_INSPECT_POSTGRES = old;
  });
  process.env.KIMEPOP_INSPECT_POSTGRES = "1";
  const pg = await postgres(t);
  await pg.sql("CREATE DATABASE kp_documents");
  const sql = (q, values) => pg.sql(q, values, "kp_documents");
  await sql("CREATE TABLE kp_documents(collection TEXT NOT NULL,record TEXT NOT NULL,payload TEXT NOT NULL, PRIMARY KEY(collection, record))");
  await sql("GRANT SELECT ON kp_documents TO kp_reader");
  const event = require("../templates/core/db/revisions").revision(1, "apply", {
    project:"inventory", driver:"postgres", version:1, hash:"a".repeat(64), contract:"b".repeat(64),
  });
  await sql("INSERT INTO kp_documents VALUES('_schema_revisions',$1,$2)", [event._id, JSON.stringify(event)]);
  await sql("INSERT INTO kp_documents VALUES('crmSurvey','protected-id',$1)", [
    JSON.stringify({rating: 2, private: "protected-value", version:"protected-version"}),
  ]);
  const { visit, inspect, root, write } = fixture(t, "node");
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  await write("connect", {name:"Read only", uri: pg.uri("kp_documents","kp_reader")});
  const { connection } = await visit("test");
  const page = { source:"spec-1", proof: connection.proof, moduleName:"crmSurvey", page:0 };
  const rows = await visit("inspect", page);
  assert.deepEqual(rows.rows, [{present:["rating"]}]);
  assert.ok(!/protected-|private|postgres:|password/.test(JSON.stringify(rows)));
  const plan = await inspect(connection.proof,"plan",{module:"crmSurvey"});
  assert.equal(plan.executed, false);
  assert.equal(plan.table, "kp_documents");
  await sql("UPDATE kp_documents SET payload='{}' WHERE collection='_schema_revisions'");
  await assert.rejects(visit("inspect", page));
  await assert.rejects(inspect(connection.proof, "overview"));
});

test("a late profile result cannot overwrite the selected connection or revive superseded evidence", async () => {
  let revision = "one", release;
  const evidence = require("../gui/connection-evidence")({
    settings: { snapshot: () => ({ revision }) },
    read: () => ({ revision: "source" }),
  });
  const first = { revision, source: "source", active: "previous", config: { database: "one" } };
  const delayed = evidence.test(first, true, () => new Promise((resolve) => { release = resolve; }));
  assert.equal(evidence.snapshot(first).state, "testing");
  revision = "two";
  const second = { ...first, revision, active: "next", config: { database: "two" } };
  const result = await evidence.test(second, true, async () => ({}));
  release({});
  await assert.rejects(delayed, /changed/);
  assert.equal(evidence.snapshot(second).proof, result.proof);
  assert.equal(evidence.snapshot(first).state, "untested");
  assert.equal(evidence.snapshot(second).state, "untested");
});
