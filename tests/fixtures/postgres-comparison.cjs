// Private, test-owned source tree and loopback cluster. No URL is accepted.
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const { fixture } = require("./database-review.cjs");
const privatePostgres = require("./private-postgres.cjs");

module.exports = async function prepare(t, runtime) {
  const pg = await privatePostgres(t);
  const { root, run, cli } = fixture(t, runtime, "index-pair");
  const go = runtime === "go";
  const previous = process.env.KIMEPOP_GUI_HOME;
  process.env.KIMEPOP_GUI_HOME = path.join(path.dirname(root), "private");
  t.after(() => previous === undefined ? delete process.env.KIMEPOP_GUI_HOME : process.env.KIMEPOP_GUI_HOME = previous);
  const db = "kp_versions";
  await pg.sql("CREATE DATABASE kp_versions");
  const sql = (query, params) => pg.sql(query, params, db);
  const migrate = (...args) => run(["migrate", ...args], {
    env: { DATABASE_URL: pg.uri(db), DB_DRIVER: "postgres", KIMEPOP_MIGRATION_ACTOR: "fixture" },
  });
  const connect = (role) => fs.writeFileSync(path.join(root, ".env"),
    "DATABASE_URL=" + pg.uri(db, role) + "\n", { mode: 0o600 });
  migrate("create", "baseline");
  migrate("apply");
  migrate("verify");
  await sql("GRANT SELECT ON ALL TABLES IN SCHEMA public TO kp_reader");
  for (const id of ["first", "second"]) {
    const row = { crmSurveyId: id, label: "fixtureName", rating: 3, active: true, code: "repeated", version: 1 };
    await sql(go ? "INSERT INTO kp_records(module,id,version,data) VALUES('crmSurvey',$1,1,$2)"
      : "INSERT INTO kp_documents(collection,record,payload) VALUES('crmSurvey',$1,$2)", [id, JSON.stringify(row)]);
  }
  connect("kp_reader");
  const session = require("../../gui/project")(root, cli);
  t.after(() => session.console.close());
  async function edit(fields) {
    const { revision, design } = session.read();
    fields(design.modules.find((m) => m.name === "crmSurvey").fields);
    session.apply((await session.review(revision, design)).id);
  }
  const files = () => fs.readdirSync(path.join(root, "migrations"), { recursive: true }).filter((name) => name.endsWith(".json"));
  const snapshot = async () => ({
    files: files().map((name) => fs.readFileSync(path.join(root, "migrations", name))),
    records: await sql(go ? "SELECT * FROM kp_records ORDER BY module,id" : "SELECT * FROM kp_documents ORDER BY collection,record"),
    history: go && await sql("SELECT * FROM kp_migrations ORDER BY version"),
    events: go && await sql("SELECT * FROM kp_migration_events ORDER BY version"),
    audit: go && await sql("SELECT * FROM kp_audit"),
  });
  const unchanged = async (before) => assert.ok(isDeepStrictEqual(await snapshot(), before),
    "Source revision files, complete records, audit and migration history must be unchanged");
  // Temporarily select a valid earlier source tree while keeping the database intact.
  function previousSource() {
    const name = files().sort().at(-1);
    const file = path.join(root, "migrations", name);
    const saved = path.join(path.dirname(root), "later-version");
    fs.renameSync(file, saved);
    return () => fs.renameSync(saved, file);
  }
  return { root, session, sql, edit, connect, db, snapshot, unchanged, previousSource, migrate, version: pg.version };
};
