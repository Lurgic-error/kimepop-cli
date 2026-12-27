const { DatabaseSync } = require("node:sqlite");
const fs = require("node:fs");
const path = require("node:path");
const { generate } = require("./workflow-service.cjs");

// Keep every name and URL private to this test. No existing project is touched.
module.exports = async function prepare(t, pg, { projection = false } = {}) {
  const prior = process.env.KIMEPOP_GUI_HOME;
  const home = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "kp-db-care-"));
  process.env.KIMEPOP_GUI_HOME = home;
  t.after(() => {
    if (prior === undefined) delete process.env.KIMEPOP_GUI_HOME;
    else process.env.KIMEPOP_GUI_HOME = prior;
    fs.rmSync(home, { recursive: true, force: true });
  });
  const { root, run, env, workspace } = await generate(
    t,
    "go",
    (m) => {
      m.fields = [m.fields[2]];
      m.statuses = [];
      delete m.behavior;
    },
    pg,
  );
  t.after(() => workspace.console.close());
  const source = path.join(root, "internal/modules/claim/claim.spec.json");
  const spec = JSON.parse(fs.readFileSync(source));
  const save = () => {
    fs.writeFileSync(source, JSON.stringify(spec, null, 2) + "\n");
    run("generate");
  };
  if (projection) {
    run("m", "asset", "-f", "evidence:string");
    const hybridPath = path.join(root, "internal/modules/asset/asset.spec.json");
    const hybrid = JSON.parse(fs.readFileSync(hybridPath));
    Object.assign(hybrid, { storage: "hybrid", columns: ["evidence"] });
    fs.writeFileSync(hybridPath, JSON.stringify(hybrid, null, 2) + "\n");
  }
  spec.fields.source = { type: "ref", to: "claim", onDelete: "unlink" };
  save();
  run("migrate", "create", "initial");
  run("migrate", "apply");
  fs.writeFileSync(path.join(root, ".env"), "DATABASE_URL=" + env.DATABASE_URL + "\n", { mode: 0o600 });
  const db = pg ? null : new DatabaseSync(env.DATABASE_URL);
  if (db) t.after(() => db.close());
  const sql = async (text) => {
    if (pg) return pg.sql(text, [], "kp_workflow");
    return db.prepare(text).all();
  };
  await sql(`INSERT INTO kp_records(module,id,version,data) VALUES
    ('claim','first-private',1,'{"evidence":"never show","claimId":"first-private","version":1,"source":"orphan"}'),
    ('claim','other-private',1,'{"evidence":"sibling","claimId":"other-private","version":1,"source":"first-private"}')`);
  if (projection)
    await sql(`INSERT INTO kp_records(module,id,version,data) VALUES
    ('asset','fixture-a',1,'{"assetId":"fixture-a","version":1,"evidence":"private proof"}'),
    ('asset','fixture-b',1,'{"assetId":"fixture-b","version":1,"evidence":"hidden proof"}')`);
  const open = () => require("../../gui/project")(root, [process.env.KIMEPOP_GUI_TEST_GO]);
  const addDefault = () => {
    spec.fields.category = { type: "string", default: "general" };
    save();
    run("migrate", "create", "expand");
    run("migrate", "apply");
    spec.fields.category.required = true;
    save();
    run("migrate", "create", "require-category");
  };
  const api = async (op, target, options) => {
    const profile = await workspace.console.handle("database", { action: "read" });
    return workspace.migrations.revisionPlan({
      revision: workspace.read().revision,
      settings: profile.revision,
      wholeProject: true,
      maintenance: op,
      ...(target && { target }),
      ...options,
    });
  };
  const apply = (plan, changes) =>
    workspace.migrations.apply({
      id: plan.id,
      kind: plan.kind,
      confirmed: true,
      count: plan.count,
      existing: plan.existing,
      target: plan.target,
      actor: "test-operator",
      ...changes,
    });
  const profile = (role) =>
    fs.writeFileSync(path.join(root, ".env"), "DATABASE_URL=" + pg.uri("kp_workflow", role) + "\n", {
      mode: 0o600,
    });
  return { root, run, sql, workspace, api, apply, open, addDefault, profile };
};
