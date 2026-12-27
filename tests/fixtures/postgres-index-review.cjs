const fs = require("node:fs"),
  path = require("node:path");
const assert = require("node:assert/strict");
const postgres = require("./private-postgres.cjs");
const { fixture } = require("./database-review.cjs");

// Generated projects use only the generated test cluster, its owner for
// setup and the read-only login for every inspection. No shared database.
module.exports = async function setup(t, runtime, fieldIndex = false) {
  const pg = await postgres(t);
  const { root, run, cli } = fixture(t, runtime, "index-pair");
  const db = "kp_opt_" + runtime;
  const sql = (text, params = []) => pg.sql(text, params, db);
  for (const [k, v] of Object.entries({
    KIMEPOP_INSPECT_POSTGRES: "1",
    KIMEPOP_GUI_HOME: path.join(path.dirname(root), "home"),
  })) {
    const prev = process.env[k];
    process.env[k] = v;
    t.after(() => {
      if (prev === undefined) delete process.env[k];
      else process.env[k] = prev;
    });
  }
  const project = require("../../gui/project")(root, cli);
  t.after(() => project.console.close());
  const { design, revision } = project.read();
  const m = design.modules.find((m) => m.name === "crmSurvey");
  if (fieldIndex) m.fields.find((f) => f.name === "label").options = { index: true };
  m.behavior = {
    ...m.behavior,
    indexes: [
      { fields: { label: 1, rating: -1 } },
      { fields: { code: -1, label: 1 }, options: { unique: true } },
    ],
  };
  const change = await project.review(revision, design);
  project.apply(change.id);
  await pg.sql("CREATE DATABASE " + db);
  const owner = pg.uri(db);
  const migrate = (...args) =>
    run(args, { env: { DATABASE_URL: owner, DB_DRIVER: "postgres", KIMEPOP_MIGRATION_ACTOR: "fixture" } });
  migrate("migrate", "create", "baseline");
  migrate("migrate", "apply");
  if (runtime === "node") {
    const plan = JSON.parse(migrate("indexes", "plan", "crmSurvey", "--json"));
    assert.equal(plan.create.length, fieldIndex ? 3 : 2);
    assert.ok(plan.approval);
    migrate("indexes", "apply", "crmSurvey", "--approve", plan.approval, "--json");
  }
  const table = runtime === "go" ? "kp_records" : "kp_documents";
  const id = runtime === "go" ? "id" : "record";
  const add = async (n, values, module = "crmSurvey") => {
    const args = [module, "private-id-" + n, JSON.stringify({ code: "hidden-code-" + n, ...values })];
    if (runtime === "go")
      await sql("INSERT INTO kp_records(module,id,version,data) VALUES ($1,$2,1,$3)", args);
    else await sql("INSERT INTO kp_documents(collection,record,payload) VALUES($1,$2,$3)", args);
  };
  const hidden = "isolation-marker";
  await add(1, { label: hidden, rating: 2 });
  await add(2, { label: hidden, rating: 2 });
  await add(3, { label: hidden, rating: 4 });
  await add(4, { label: hidden });
  await add(5, { label: hidden, rating: null });
  await add(6, { label: hidden, rating: 2 }, "crmRecord");
  await sql("GRANT SELECT ON ALL TABLES IN SCHEMA public TO kp_reader");
  fs.writeFileSync(path.join(root, ".env"), "DATABASE_URL=" + pg.uri(db, "kp_reader") + "\n", {
    mode: 0o600,
  });
  const call = (action, body = {}) => project.console.handle("database", { action, ...body });
  const setup = await call("read");
  const access = { revision: setup.revision, source: project.read().revision };
  const proof = async () => {
    const { connection } = await call("test", { revision: access.revision });
    assert.equal(connection.read, "available");
    assert.equal(connection.apply, "restricted");
    return connection.proof;
  };
  const inspect = (proof, extra = {}) =>
    call("catalog", { ...access, proof, operation: "indexes", module: "crmSurvey", ...extra });
  return { root, db, table, id, sql, proof, inspect, project, clusterSql: pg.sql };
};
