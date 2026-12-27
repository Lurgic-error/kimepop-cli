// The caller supplies a runtime name only. All credentials, service roots,
// backups and PostgreSQL data directories belong to this disposable test.
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const privatePostgres = require("./private-postgres.cjs");
const { service } = require("./workflow-service.cjs");

module.exports = async function recovery(t, runtime) {
  const go = runtime === "go";
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "kp-review-home-"));
  const prior = process.env.KIMEPOP_GUI_HOME;
  process.env.KIMEPOP_GUI_HOME = home;
  t.after(() => {
    if (prior === undefined) delete process.env.KIMEPOP_GUI_HOME;
    else process.env.KIMEPOP_GUI_HOME = prior;
    fs.rmSync(home, { recursive: true, force: true });
  });
  const pg = await privatePostgres(t);
  const db = "kp_workflow";
  const sql = (statement, parameters, target = db) => pg.sql(statement, parameters, target);
  await pg.sql("CREATE DATABASE kp_workflow");
  const { field } = await import("../../gui/web/design.mjs");
  const { server, request, root, workspace, run } = await service(
    t,
    runtime,
    (m) => {
      m.fields = [
        field("label", "string", true),
        field("rating", "integer", true),
        field("code", "string", true),
        field("active", "boolean", true),
        field("notes", "string"),
      ];
      m.behavior = {};
      m.statuses = [];
    },
    pg,
  );
  t.after(() => workspace.console.close());
  const records = [];
  for (const rating of [2, 4]) {
    const added = await request("fixture", "POST", "", {
      label: "private-test-" + rating,
      rating,
      code: "synthetic-shared",
      active: true,
    });
    assert.equal(added.code, 201, "The authenticated service should create a test record");
    assert.equal(added.data.version, 1);
    assert.ok(added.data.claimId);
    records.push(added.data);
  }
  assert.notEqual(records[0].claimId, records[1].claimId);
  await server.stop();
  t.diagnostic("Two authorized writes through the generated service. Writers stopped.");
  if (!go) {
    run("migrate", "create", "baseline");
    run("migrate", "apply");
  }
  run("migrate", "verify");
  await sql("GRANT SELECT ON ALL TABLES IN SCHEMA public TO kp_reader");
  await sql("ALTER ROLE kp_reader SET default_transaction_read_only = on");
  const connect = (role) =>
    fs.writeFileSync(path.join(root, ".env"), "DATABASE_URL=" + pg.uri(db, role) + "\n", { mode: 0o600 });
  connect("kp_owner");

  const data = async (target) => ({
    records: await sql(
      go
        ? "SELECT * FROM kp_records ORDER BY module, id"
        : "SELECT * FROM kp_documents WHERE collection='claim' ORDER BY collection, record",
      [],
      target,
    ),
    audits: await sql(
      go
        ? "SELECT * FROM kp_audit ORDER BY id"
        : "SELECT * FROM kp_documents WHERE collection='auditLog' ORDER BY collection, record",
      [],
      target,
    ),
    others: go
      ? []
      : await sql(
          "SELECT * FROM kp_documents WHERE collection NOT IN " +
            "('_schema_revisions', '_control', 'claim', 'auditLog') ORDER BY collection, record",
          [],
          target,
        ),
  });
  const initial = await data();
  assert.equal(initial.records.length, 2);
  assert.equal(initial.audits.length, 2, "Each authenticated create should produce one durable business audit");
  const history = async (target = db) => ({
    versions: await sql(
      go
        ? "SELECT * FROM kp_migrations ORDER BY version"
        : "SELECT * FROM kp_documents WHERE collection='_schema_revisions' ORDER BY record",
      [],
      target,
    ),
    journal: go ? await sql("SELECT * FROM kp_migration_events ORDER BY version", [], target) : [],
  });
  const indexes = () =>
    sql(
      "SELECT indexname, indexdef FROM pg_indexes WHERE schemaname='public' " +
        "AND tablename=$1 ORDER BY indexname",
      [go ? "kp_records" : "kp_documents"],
    );
  const files = () => {
    const dir = path.join(root, "migrations");
    return fs
      .readdirSync(dir, { recursive: true })
      .filter((f) => f.endsWith(".json"))
      .sort()
      .map((f) => [f, fs.readFileSync(path.join(dir, f), "utf8")]);
  };
  const baseline = await history();
  assert.equal(baseline.versions.length, 1);
  assert.equal(files().length, 1);
  // Single-user template clone after the service has stopped. Verify the
  // actual saved copy before the browser acknowledges its backup gate.
  await pg.sql("CREATE DATABASE kp_recovery_backup TEMPLATE kp_workflow");
  async function verifyBackup() {
    assert.ok(isDeepStrictEqual(await data("kp_recovery_backup"), initial), "Backup contents changed");
    assert.ok(isDeepStrictEqual(await history("kp_recovery_backup"), baseline), "Backup revision changed");
  }
  await verifyBackup();
  let checkpoints = 0;
  async function preserved(expected) {
    assert.ok(isDeepStrictEqual(await data(), initial), "Business records, identifiers, versions or audit changed");
    assert.ok(isDeepStrictEqual(await history(), expected), "Unexpected applied migration or journal change");
    checkpoints++;
  }
  async function save(adjust) {
    const { revision, design } = workspace.read();
    adjust(design.modules.find((m) => m.name === "claim"));
    const plan = await workspace.review(revision, design);
    workspace.apply(plan.id);
  }
  const ratingIndex = { fields: { rating: 1 } };
  await save((m) => {
    m.fields.push(field("priority", "integer"));
    m.behavior = { ...m.behavior, indexes: [ratingIndex] };
  });
  await preserved(baseline);
  const preview = () =>
    workspace.migrations.revisionPlan({ wholeProject: true, revision: workspace.read().revision });
  const backfill = () =>
    workspace.migrations.preview({
      target: "claim",
      revision: workspace.read().revision,
      values: [{ field: "notes", value: "reviewed" }],
    });
  const index = (action, id) =>
    workspace.indexes({
      target: "claim",
      action,
      id,
      revision: workspace.read().revision,
      confirmed: action === "apply",
    });
  const restart = async () => {
    const [{ started }] = await sql("SELECT pg_postmaster_start_time()::text AS started");
    pg.restart();
    assert.notEqual((await sql("SELECT pg_postmaster_start_time()::text AS started"))[0].started, started);
  };
  const pauseWrite = async () => {
    // nextval is not rolled back. It proves the approved write reached
    // PostgreSQL instead of merely failing its preflight check. NOT VALID
    // leaves existing revisions alone. This guard exists only in the test.
    await sql("CREATE SEQUENCE kp_recovery_probe");
    await sql(
      go
        ? "ALTER TABLE kp_migrations ADD CONSTRAINT kp_stop_revision CHECK (nextval('kp_recovery_probe') < 0) NOT VALID"
        : "ALTER TABLE kp_documents ADD CONSTRAINT kp_stop_revision CHECK " +
            "(CASE WHEN collection='_schema_revisions' THEN nextval('kp_recovery_probe') < 0 ELSE true END) NOT VALID",
    );
  };
  const writeAttempts = async () => {
    const [row] = await sql("SELECT is_called, last_value FROM kp_recovery_probe");
    return row.is_called ? Number(row.last_value) : 0;
  };
  const resume = async () => {
    await sql(
      go
        ? "ALTER TABLE kp_migrations DROP CONSTRAINT kp_stop_revision"
        : "ALTER TABLE kp_documents DROP CONSTRAINT kp_stop_revision",
    );
    await sql("DROP SEQUENCE kp_recovery_probe");
  };
  const reread = async () => {
    run("migrate", "verify");
    await server.start(workspace.read().design, "test", new AbortController().signal, []);
    try {
      for (const row of records) {
        const route = "/" + row.claimId;
        assert.equal((await request("fixture", "GET", route, undefined, ["claim:create"])).code, 403);
        const response = await request("fixture", "GET", route);
        assert.equal(response.code, 200);
        assert.ok(isDeepStrictEqual(response.data, row), "Changed service result after restart");
      }
    } finally {
      await server.stop();
    }
    await verifyBackup();
  };
  t.diagnostic(pg.version + " · authenticated creates, two records, two audits and a verified copy");
  return {
    root,
    workspace,
    baseline,
    history,
    indexes,
    files,
    connect,
    preview,
    backfill,
    index,
    sql,
    restart,
    pauseWrite,
    writeAttempts,
    resume,
    reread,
    save,
    ratingIndex,
    preserved,
    checkpoints: () => checkpoints,
  };
};
