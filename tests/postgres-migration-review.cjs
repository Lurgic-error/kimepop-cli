// Only a new local, loopback-only cluster. Do not point this at a user's database.
const test = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const fs = require("node:fs");
const path = require("node:path");
const { fixture } = require("./fixtures/database-review.cjs");
const postgres = require("./fixtures/private-postgres.cjs");

test("PostgreSQL read-only comparison, drift, duplicate blocking and verified recovery with preserved records", {
  skip: !process.env.KP_PRIVATE_PG_BIN || !process.env.KIMEPOP_GO,
}, async (t) => {
  const pg = await postgres(t);
  const { root, run, cli } = fixture(t);
  const db = "kp_review";
  await pg.sql("CREATE DATABASE kp_review");
  const sql = (q, params) => pg.sql(q, params, db);
  const folder = path.dirname(root);
  const savedHome = process.env.KIMEPOP_GUI_HOME;
  process.env.KIMEPOP_GUI_HOME = path.join(folder, "private");
  t.after(() => {
    if (savedHome === undefined) delete process.env.KIMEPOP_GUI_HOME;
    else process.env.KIMEPOP_GUI_HOME = savedHome;
  });
  const cliDB = (...args) => run(args, { env: { DATABASE_URL: pg.uri(db) } });
  const connect = (user) => fs.writeFileSync(path.join(root, ".env"), "DATABASE_URL=" + pg.uri(db,user) + "\n", { mode: 0o600 });
  const file = path.join(root, "internal/modules/crmSurvey/crmSurvey.spec.json");
  function update(field, rule) {
    const doc = JSON.parse(fs.readFileSync(file));
    doc.fields[field][rule] = true;
    fs.writeFileSync(file, JSON.stringify(doc, null, 2) + "\n");
    run(["generate", "crmSurvey"]);
  }
  const open = () => require("../gui/project")(root, cli);
  let session = open();
  t.after(() => session.console.close());
  const revision = () => session.read().revision;
  const overview = () => session.console.handle("database", { action: "read" });
  const preview = (options = {}) => session.migrations.revisionPlan({ revision: revision(), wholeProject: true, ...options });
  const apply = (plan) => session.migrations.apply({ kind: plan.kind, id: plan.id, confirmed: true });
  const entries = () => sql("SELECT module, id, version, data FROM kp_records ORDER BY module, id");
  async function preserved(expected, revisions) {
    // Check the complete documents, including the indexed rating and whether notes exists.
    // A preview must leave both the write audit and the schema ledger untouched.
    assert.ok(isDeepStrictEqual(await entries(), expected), "Expected the same IDs, versions and complete record data");
    const [counts] = await sql(`SELECT (SELECT count(*)::int FROM kp_audit) AS audits,
      (SELECT count(*)::int FROM kp_migrations) AS revisions,
      (SELECT count(*)::int FROM kp_migration_events) AS events`);
    assert.deepEqual(counts, { audits: 0, revisions, events: revisions });
  }
  cliDB("migrate", "create", "baseline");
  cliDB("migrate", "apply");
  cliDB("migrate", "verify");
  await sql("GRANT SELECT ON ALL TABLES IN SCHEMA public TO kp_reader");
  await sql("INSERT INTO kp_records(module,id,version,data) VALUES('crmSurvey','one',1,$1),('crmSurvey','two',1,$2)", [
    JSON.stringify({ label: "First", rating: 2, code: "shared", crmSurveyId: "one", version: 1 }),
    JSON.stringify({ label: "Second", rating: 4, code: "shared", crmSurveyId: "two", version: 1 }),
  ]);
  const original = await entries();
  assert.deepEqual(
    original.map(({ id, data }) => [id, data.rating, Object.hasOwn(data, "notes")]),
    [["one", 2, false], ["two", 4, false]],
  );
  await preserved(original, 1);
  update("rating","index");
  connect("kp_reader");
  const readonly = await preview();
  assert.equal(readonly.evidence, "compared");
  assert.equal(readonly.applyPermission, "restricted");
  assert.ok(!readonly.id);
  await assert.rejects(apply(readonly));
  const state = await overview();
  assert.equal(state.connection.comparison, "compared");
  assert.ok(Number.isFinite(Date.parse(state.connection.comparedAt)));
  await preserved(original, 1);
  connect("kp_denied");
  await assert.rejects(preview(), /permission/i);
  assert.notEqual((await overview()).connection.comparison, "compared");
  await preserved(original, 1);
  connect("kp_owner");
  const superseded = await preview({name:"rating"});
  await sql("CREATE INDEX kp_changed_during_review ON kp_records (version)");
  assert.equal((await apply(superseded)).status,"rejected");
  await preserved(original, 1);
  assert.equal(fs.readdirSync(path.join(root,"migrations")).length,1);
  await sql("DROP INDEX kp_changed_during_review");
  const plan = await preview({ name: "rating" });
  assert.equal(plan.changes.length, 1);
  assert.equal(plan.count, 2);
  const applied = await apply(plan);
  assert.equal(applied.status, "complete");
  assert.equal((await overview()).connection.comparison,"applied");
  assert.ok(Number.isFinite(Date.parse(applied.completedAt)));
  await preserved(original, 2);
  await session.console.close();
  session = open();
  const restored = await session.migrations.status({id: plan.id});
  assert.equal(restored.status,"complete");
  assert.equal(restored.completedAt,applied.completedAt);
  assert.equal(applied.database,db + "/public");
  assert.equal(restored.database,applied.database);
  const checked = await preview();
  assert.equal(checked.verified, true);
  assert.equal(checked.versions.length, 2);
  await preserved(original, 2);
  await sql("CREATE INDEX kp_unexpected_test ON kp_records (version)");
  await assert.rejects(preview(), /drift/i);
  assert.equal((await overview()).connection.comparison, "incompatible");
  await preserved(original, 2);
  await sql("DROP INDEX kp_unexpected_test");
  assert.equal((await preview()).verified, true);
  const backfill = await session.migrations.preview({
    revision: revision(), target: "crmSurvey", values: [{ field: "notes", value: "Reviewed" }],
  });
  assert.equal(backfill.changes, 2);
  assert.deepEqual(backfill.issues, []);
  assert.ok(backfill.id);
  await preserved(original, 2);
  update("code", "unique");
  await assert.rejects(preview({ name: "survey-codes" }), /duplicate.*unique/i);
  assert.equal(fs.readdirSync(path.join(root, "migrations")).length, 2);
  await preserved(original, 2);
  await sql("UPDATE kp_records SET data = jsonb_set(data, '{code}', $1::jsonb) WHERE module='crmSurvey' AND id='two'", [JSON.stringify("distinct")]);
  const corrected = structuredClone(original);
  corrected[1].data.code = "distinct";
  await preserved(corrected, 2);
  const repaired = await preview({ name: "survey-codes" });
  assert.equal((await apply(repaired)).status, "complete");
  await preserved(corrected, 3);
  await session.console.close();
  session = open();
  const verified = await preview();
  assert.equal(verified.verified, true);
  assert.equal(verified.versions.length, 3);
  await preserved(corrected, 3);
  t.diagnostic(pg.version + " · 3 verified Go revisions · 2 complete records retained · no preview audit or revision writes");
});

test("Node PostgreSQL preserves complete documents through reviewed revisions, backfill preview and managed index recovery", {
  skip: !process.env.KP_PRIVATE_PG_BIN,
  timeout: 240000,
}, async (t) => {
  const pg = await postgres(t);
  const { root, run, cli } = fixture(t, "node", "index-pair");
  const db = "kp_review_node";
  await pg.sql("CREATE DATABASE kp_review_node");
  const sql = (q, params) => pg.sql(q, params, db);
  const savedHome = process.env.KIMEPOP_GUI_HOME;
  process.env.KIMEPOP_GUI_HOME = path.join(path.dirname(root), "private");
  t.after(() => {
    if (savedHome === undefined) delete process.env.KIMEPOP_GUI_HOME;
    else process.env.KIMEPOP_GUI_HOME = savedHome;
  });
  const connect = (role) => fs.writeFileSync(path.join(root, ".env"), "DATABASE_URL=" + pg.uri(db, role) + "\n", { mode: 0o600 });
  const env = { DATABASE_URL: pg.uri(db), DB_DRIVER: "postgres", KIMEPOP_MIGRATION_ACTOR: "fixture" };
  const migrate = (...args) => run(["migrate", ...args], { env });
  const open = () => require("../gui/project")(root, cli);
  let session = open();
  t.after(() => session.console.close());
  const revision = () => session.read().revision;
  const target = "crmSurvey";
  const preview = () => session.migrations.revisionPlan({ revision: revision(), wholeProject: true, name: "priority" });
  const apply = (plan) => session.migrations.apply({ kind: plan.kind, id: plan.id, confirmed: true });
  const indexes = (action, id) => session.indexes({ target, action, id, revision: revision(), confirmed: action === "apply" });
  // Read every collection except the lock and append-only revision history.
  // An accidental business or audit write must fail the same check as lost data.
  const entries = () => sql(`SELECT collection, record, payload::jsonb AS data FROM kp_documents
    WHERE collection NOT IN ('_control', '_schema_revisions') ORDER BY collection, record`);
  async function preserved(expected, revisions) {
    assert.ok(isDeepStrictEqual(await entries(), expected), "Expected the same IDs, versions, documents and audit history");
    const [counts] = await sql("SELECT count(*)::int AS revisions FROM kp_documents WHERE collection='_schema_revisions'");
    assert.equal(counts.revisions, revisions);
  }
  migrate("create", "baseline");
  migrate("apply");
  migrate("verify");
  await sql("GRANT SELECT ON ALL TABLES IN SCHEMA public TO kp_reader");
  const original = ["one", "two"].map((record, i) => ({
    collection: target, record,
    data: { crmSurveyId: record, label: i ? "Second" : "First", rating: i ? 4 : 2, code: "shared", active: true, version: 1 },
  }));
  for (const { collection, record, data } of original)
    await sql("INSERT INTO kp_documents(collection,record,payload) VALUES($1,$2,$3)", [collection, record, JSON.stringify(data)]);
  await preserved(original, 1);
  // Document indexes are installed separately from the reviewed field revision.
  const saved = session.read();
  const survey = saved.design.modules.find((m) => m.name === target);
  const { field } = await import("../gui/web/design.mjs");
  survey.fields.push(field("priority", "integer"));
  survey.behavior = { ...survey.behavior, indexes: [
    { fields: { rating: 1 } },
    { fields: { code: 1, active: 1 }, options: { unique: true } },
  ] };
  const change = await session.review(saved.revision, saved.design);
  session.apply(change.id);
  connect("kp_reader");
  const readonly = await preview();
  assert.equal(readonly.evidence, "compared");
  assert.equal(readonly.applyPermission, "restricted");
  assert.ok(!readonly.id);
  await assert.rejects(apply(readonly));
  await preserved(original, 1);
  connect("kp_denied");
  await assert.rejects(preview(), /permission/i);
  await preserved(original, 1);

  connect("kp_owner");
  const superseded = await preview();
  const changed = structuredClone(original);
  changed[0].data.rating = 3;
  const replace = (row) => sql("UPDATE kp_documents SET payload=$1 WHERE collection=$2 AND record=$3",
    [JSON.stringify(row.data), row.collection, row.record]);
  await replace(changed[0]);
  assert.equal((await apply(superseded)).status, "rejected");
  await preserved(changed, 1);
  await replace(original[0]);
  const plan = await preview();
  assert.equal(plan.count, 2);
  assert.ok(plan.changes.some((item) => item.includes("crmSurvey.priority")));
  assert.equal((await apply(plan)).status, "complete");
  await preserved(original, 2);
  await session.console.close();
  session = open();
  assert.equal((await session.migrations.status({ id: plan.id })).status, "complete");
  assert.equal((await preview()).verified, true);
  const previewNotes = () => session.migrations.preview({
    revision: revision(), target, values: [{ field: "notes", value: "Reviewed" }],
  });
  const backfill = await previewNotes();
  assert.equal(backfill.changes, 2);
  assert.ok(backfill.issues.some((issue) => /duplicate combination/i.test(issue)));
  assert.ok(!backfill.id);
  await preserved(original, 2);
  const blocked = await indexes("plan");
  assert.ok(blocked.issues.some((issue) => /duplicate/i.test(issue)));
  assert.ok(!blocked.id);
  await assert.rejects(indexes("apply", blocked.id));
  await preserved(original, 2);
  const corrected = structuredClone(original);
  corrected[1].data.code = "distinct";
  await replace(corrected[1]);
  const repaired = await indexes("plan");
  assert.equal(repaired.create.length, 2);
  assert.ok(repaired.id);
  const installed = await indexes("apply", repaired.id);
  assert.equal(installed.active.length, 2);
  await preserved(corrected, 2);
  const rating = installed.active.find((index) => !index.unique).name;
  assert.match(rating, /^kp_[a-z0-9_]{12,60}$/);
  await sql("ALTER INDEX " + rating + " RENAME TO original_rating_index");
  await sql("CREATE INDEX " + rating + " ON kp_documents (record)");
  const drift = await indexes("plan");
  assert.ok(drift.issues.some((issue) => /changed outside/i.test(issue)));
  assert.ok(!drift.id);
  await preserved(corrected, 2);
  await sql("DROP INDEX " + rating);
  await sql("ALTER INDEX original_rating_index RENAME TO " + rating);
  await session.console.close();
  session = open();
  assert.equal((await indexes("status", repaired.id)).status, "complete");
  const checked = await preview();
  assert.equal(checked.verified, true);
  assert.equal(checked.versions.length, 2);
  const catalog = await indexes("plan");
  assert.equal(catalog.active.length, 2);
  assert.ok(!catalog.id);
  assert.deepEqual(catalog.issues, []);
  const ready = await previewNotes();
  assert.equal(ready.changes, 2);
  assert.deepEqual(ready.issues, []);
  assert.ok(ready.id);
  await preserved(corrected, 2);
  t.diagnostic(pg.version + " · 2 verified Node revisions · 2 managed indexes · 2 complete documents retained");
});

test("history stores only the verified database and schema identifiers", (t) => {
  const { randomUUID } = require("node:crypto");
  const root = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "kp-review-history-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const journal = require("../gui/migration-history")(root);
  for (const [database, expected] of [
    ["sales/customer_a","sales/customer_a"], ["sales.db","sales.db"],
    ["../private",undefined], ["sales/path/private", undefined], ["postgres://private/sales",undefined],
    ["sales?password=private",undefined],
  ]) {
    const id = randomUUID();
    journal.begin({id, kind:"revision", target:"sales", revision:"test"});
    journal.finish({id, database, status:"complete"});
    assert.equal(journal.lookup(id).database, expected);
  }
});

test("Go PostgreSQL applies exactly the reviewed catalogue and separates the runtime role", {
  skip: !process.env.KP_PRIVATE_PG_BIN || !process.env.KIMEPOP_GO,
  timeout: 180000,
}, async (t) => {
  const pg = await postgres(t);
  const { run } = fixture(t, "go", "comparison");
  const db = "kp_actual", reference = "kp_approved";
  await pg.sql("CREATE DATABASE kp_actual");
  await pg.sql("CREATE DATABASE kp_approved");
  const migrate = (...args) => run(["migrate", ...args], { env: { DATABASE_URL: pg.uri(db) } });
  const { operations } = JSON.parse(migrate("diff", "--json"));
  const tables = operations.filter(op => op.operation === "Create table");
  const indexes = operations.filter(op => op.operation === "Create index");
  assert.equal(operations.length, 219);
  assert.equal(indexes.length, 111);
  assert.equal(tables.length, 3);
  // Execute the exact reviewed statements in a separate, empty database.
  // PostgreSQL canonicalizes expression trees and casts in both catalogues.
  for (const op of [...tables, ...indexes]) await pg.sql(op.sql, [], reference);
  const names = ["kp_records", "kp_login_budget", "kp_audit"];
  async function catalogue(target) {
    const query = text => pg.sql(text, [names], target);
    return {
      columns: await query(`SELECT table_name, column_name, ordinal_position, data_type, is_nullable, column_default
        FROM information_schema.columns WHERE table_schema='public' AND table_name = ANY($1)
        ORDER BY table_name, ordinal_position`),
      constraints: await query(`SELECT c.relname, k.conname, k.convalidated, pg_get_constraintdef(k.oid) AS definition
        FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid
        WHERE c.relnamespace='public'::regnamespace AND c.relname = ANY($1) ORDER BY 1,2`),
      indexes: await query(`SELECT c.relname, x.relname AS name, i.indisvalid, i.indisunique,
          i.indoption::text AS ordering, pg_get_expr(i.indpred,i.indrelid) AS predicate,
          pg_get_indexdef(i.indexrelid) AS definition
        FROM pg_index i JOIN pg_class c ON c.oid=i.indrelid JOIN pg_class x ON x.oid=i.indexrelid
        WHERE c.relnamespace='public'::regnamespace AND c.relname = ANY($1) ORDER BY 1,2`),
    };
  }
  const expected = await catalogue(reference);
  assert.equal(expected.columns.length, 10);
  assert.equal(expected.constraints.length, 2);
  assert.equal(expected.indexes.length, indexes.length + 2);
  const entry = indexes.find(op => op.module === "crmEntry" && op.fields?.[0]?.name === "isArchived" && op.fields?.[1]?.name === "createdAt");
  const actualEntry = expected.indexes.find(row => row.name === entry.object);
  assert.match(actualEntry.definition, /isArchived.*createdAt.*DESC/);
  assert.match(actualEntry.predicate, /module = 'crmEntry'/);
  migrate("create","baseline");
  migrate("apply");
  migrate("verify");
  assert.deepEqual(await catalogue(db), expected);
  assert.deepEqual(JSON.parse(migrate("diff","--json")).operations, []);
  const history = () => pg.sql("SELECT count(*)::int AS revisions FROM kp_migrations",[],db);
  assert.deepEqual(await history(), [{revisions: 1}]);
  migrate("apply");
  assert.deepEqual(await history(), [{revisions: 1}]);
  await pg.sql("GRANT SELECT,INSERT,UPDATE,DELETE ON kp_records TO kp_reader",[],db);
  const runtime = new (require("pg").Client)({connectionString: pg.uri(db,"kp_reader")});
  await runtime.connect();
  try {
    const row = await runtime.query("INSERT INTO kp_records(module,id,version,data) VALUES($1,$2,1,$3) RETURNING data", ["crmEntry","demo", {label:"retained"}]);
    assert.deepEqual(row.rows,[{data:{label:"retained"}}]);
    await assert.rejects(runtime.query("ALTER TABLE kp_records ADD COLUMN extra text"), {code:"42501"});
    await assert.rejects(runtime.query("CREATE TABLE kp_unapproved(id text)"), {code:"42501"});
  } finally {
    await runtime.end();
  }
  pg.restart();
  migrate("verify");
  assert.deepEqual(await catalogue(db),expected);
  assert.deepEqual(await pg.sql("SELECT data FROM kp_records WHERE module='crmEntry' AND id='demo'",[],db),[{data:{label:"retained"}}]);
  t.diagnostic(pg.version + " · 219 operations · 10 columns, 2 constraints, 111 indexes and 2 primary keys matched after restart · runtime wrote data but both DDL operations denied");
});
