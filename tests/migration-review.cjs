const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const { fixture } = require("./fixtures/database-review.cjs");

for (const driver of ["postgres", "mysql", "mongodb", "sqlite"]) {
  test(`Node ${driver} keeps the plain diff and attributes the same fields and references in the console`, async (t) => {
    const { root, cli, run } = fixture(t, "node", "index-pair", driver);
    const home = process.env.KIMEPOP_GUI_HOME;
    process.env.KIMEPOP_GUI_HOME = path.join(path.dirname(root), "private");
    t.after(() => {
      if (home === undefined) delete process.env.KIMEPOP_GUI_HOME;
      else process.env.KIMEPOP_GUI_HOME = home;
    });
    const plain = run(["migrate", "diff"]).trim().split("\n");
    const read = () => JSON.parse(run(["migrate", "diff", "--json"]));
    const report = read();
    assert.equal(report.sourceOnly, true);
    assert.equal(report.service, "field-review");
    assert.equal(report.driver, driver);
    assert.equal(report.baseline, undefined);
    assert.deepEqual(report.operations.map((op) => op.sql), plain);
    assert.equal(report.operations.filter((op) => op.operation === "Add module").length, 2);
    const ref = report.operations.find((op) => op.sql === "add crmSurvey.recordId");
    assert.equal(ref.module, "crmSurvey");
    assert.equal(ref.operation, "Add field");
    assert.deepEqual(ref.fields, [{ name: "recordId" }]);
    assert.deepEqual(ref.dependsOn, ["crmRecord"]);
    assert.equal(ref.origin, "declared");
    assert.equal(ref.table, driver === "mongodb" ? "crmsurveys" : "kp_documents");
    assert.ok(!JSON.stringify(report).includes("Example recordId"), "Never return sample values");
    assert.throws(() => run(["migrate", "create", "invalid", "--json"]));
    assert.equal(fs.existsSync(path.join(root, "migrations")), false);
    const project = require("../gui/project")(root, cli);
    t.after(() => project.console.close());
    const preview = await project.migrations.revisionPlan({
      revision: project.read().revision, wholeProject: true, fileOnly: true, name: "baseline",
    });
    assert.deepEqual(preview.operations, report.operations);
    assert.deepEqual(preview.changes, plain);
    assert.equal(preview.evidence, "source");
    assert.equal(preview.count, undefined);
    assert.equal(fs.existsSync(path.join(root, "migrations")), false);
    run(["migrate", "create", "baseline"]);
    const next = read();
    assert.equal(next.baseline, "000001-baseline.json");
    assert.deepEqual(next.operations, []);
  });
}

for (const runtime of ["go", "node"]) test(`an unreadable or mismatched ${runtime} review stays unconfirmed and keeps raw CLI output private`, async () => {
  const migrations = require("../gui/migrations");
  const design = { runtime, name: "ledger", database: "mysql", nodeDatabase: "mysql", modules: [{ name: "line" }] };
  const report = { service: design.name, driver: design.database, sourceOnly: true, operations: [] };
  const operation = { sql: "add line.privateFixture", module: "line", operation: "Add field", origin: "declared" };
  for (const raw of [
    "", "add line.privateFixture", "null", "{", JSON.stringify({ ...report, driver: "mongodb" }),
    JSON.stringify({ ...report, operations: [null] }), JSON.stringify({ ...report, sourceOnly: false }),
    JSON.stringify({ ...report, baseline: "../privateFixture" }),
    ...[{ fields: "privateFixture" }, { fields: [null] }, { fields: [{ name: "line", direction: "back" }] },
      { dependsOn: "privateFixture" }, { origin: "privateFixture" }, { sql: " " }, { operation: null },
      { service: "elsewhere" }].map((data) => JSON.stringify({ ...report, operations: [{ ...operation, ...data }] })),
  ]) {
    const cli = [process.execPath, "-e", 'process.stdout.write(process.env.FIXTURE_OUTPUT)', "--"];
    const session = migrations(process.cwd(), cli, () => ({ revision: "r", design }),
      () => ({ FIXTURE_OUTPUT: raw }), () => "scope");
    await assert.rejects(
      session.revisionPlan({ revision: "r", wholeProject: true, fileOnly: true }),
      (err) => err instanceof require("../utils/project").UserError &&
        /migration report/i.test(err.message) && !err.message.includes("privateFixture"),
    );
  }
});

test("an older Node CLI must reject the option explicitly to use its line-oriented diff", async () => {
  const design = { runtime: "node", name: "ledger", nodeDatabase: "mysql", modules: [{ name: "line" }] };
  const cli = [process.execPath, "-e", `
    if (process.argv.includes("--json")) {
      console.error("error: unknown option '--json'");
      process.exit(1);
    }
    if (process.argv.includes("diff")) console.log("add line.label");
    else if (process.argv.includes("create") && process.argv.includes("--dry-run"))
      console.log("migrations/kimepop/000001-guided-fields.json " + "a".repeat(64));
    else process.exit(2);
  `, "--"];
  const session = require("../gui/migrations")(process.cwd(), cli, () => ({ revision: "r", design }),
    () => ({}), () => "scope");
  const report = await session.revisionPlan({ revision: "r", wholeProject: true, fileOnly: true });
  assert.deepEqual(report.changes, ["add line.label"]);
  assert.equal(report.operations, undefined);
  assert.equal(report.evidence, "source");
});

for (const driver of ["mysql", "mongodb", "sqlserver", "oracle"]) {
  test(`Go ${driver} offline GUI review attributes fields, saves one revision and reopens cleanly`, {
    skip: !process.env.KIMEPOP_GO,
  }, async (t) => {
    const { root, cli, run } = fixture(t, "go", "index-pair", driver);
    const prior = process.env.KIMEPOP_GUI_HOME;
    process.env.KIMEPOP_GUI_HOME = path.join(root, ".gui-backups");
    t.after(() => {
      if (prior === undefined) delete process.env.KIMEPOP_GUI_HOME;
      else process.env.KIMEPOP_GUI_HOME = prior;
    });
    const open = require("../gui/project");
    const inspect = (session) => session.migrations.revisionPlan({
      revision: session.read().revision, wholeProject: true, fileOnly: true, name: "baseline",
    });
    const project = open(root, cli);
    t.after(() => project.console.close());
    const review = await inspect(project);
    assert.equal(review.evidence, "source");
    assert.equal(review.database, undefined);
    assert.equal(review.kind, "source");
    assert.deepEqual(review.changes, run(["migrate", "diff"]).trim().split("\n"));
    assert.ok(review.operations.some((op) =>
      op.module === "crmSurvey" && op.operation === "Add field" && op.fields[0].name === "rating"));
    assert.equal(fs.existsSync(path.join(root, "migrations")), false);
    const apply = (confirmed) => project.migrations.apply({ id: review.id, kind: review.kind, confirmed });
    await assert.rejects(apply(false), /Confirm this preview/);
    assert.equal(fs.existsSync(path.join(root, "migrations")), false);
    const result = await apply(true);
    assert.equal(result.status, "complete");
    await assert.rejects(apply(true));
    assert.deepEqual(fs.readdirSync(path.join(root, "migrations")), ["000001-baseline.json"]);
    const reopened = open(root, cli);
    t.after(() => reopened.console.close());
    const next = await inspect(reopened);
    assert.equal(next.evidence, "source");
    assert.equal(next.verified, true);
    assert.equal(next.id, undefined);
    assert.deepEqual(JSON.parse(run(["migrate", "diff", "--json"])).operations, []);
  });
}

test("a source-only GUI plan has compiler attribution and never needs a database", {
  skip: !process.env.KIMEPOP_GO,
}, async (t) => {
  const { root, cli } = fixture(t);
  process.env.KIMEPOP_GUI_HOME = path.join(root, ".gui-backups");
  const session = require("../gui/project")(root, cli);
  t.after(() => session.console.close());
  const { revision } = session.read();
  const preview = await session.migrations.revisionPlan({ revision, wholeProject: true, fileOnly: true });
  assert.equal(preview.evidence, "source");
  assert.equal(preview.database, undefined);
  assert.equal(preview.count, undefined);
  assert.equal(preview.operations.length, preview.changes.length);
  const index = preview.operations.find((v) => v.module === "crmEntry" && v.fields?.[0]?.name === "isArchived");
  assert.equal(index.table, "kp_records");
  assert.equal(index.fields[1].direction, "DESC");
  await assert.rejects(session.migrations.revisionPlan({ revision, wholeProject: true }), /Configure a connection/);
  assert.equal(fs.existsSync(path.join(root, "migrations")), false);
  const info = await session.console.handle("database", { action: "read" });
  assert.equal(info.connection.comparison, "unchecked");
});

test("Go offline structured diff preserves every operation and isolates one field index", {
  skip: !process.env.KIMEPOP_GO,
}, (t) => {
  const { root, run } = fixture(t);
  const source = require("../gui/project").describeSource(root);
  assert.equal(source.design.modules.length, 18);
  const fields = source.design.modules.flatMap((m) => m.fields);
  assert.equal(fields.length, 106);
  assert.equal(fields.filter((f) => f.type === "ref").length, 12);
  const plain = run(["migrate", "diff"]).trim().split("\n");
  const read = () => JSON.parse(run(["migrate", "diff", "--json"]));
  const baseline = read();
  assert.equal(baseline.sourceOnly, true);
  assert.equal(baseline.driver, "postgres");
  assert.equal(baseline.service, "field-review");
  assert.equal(baseline.baseline, undefined);
  assert.ok(plain.length > 150);
  assert.deepEqual(baseline.operations.map((v) => v.sql), plain);
  const entry = baseline.operations.find((v) => v.module === "crmEntry" && v.operation === "Create index" &&
    v.fields?.[0]?.name === "isArchived" && v.fields?.[1]?.name === "createdAt");
  assert.deepEqual(entry.fields, [{ name: "isArchived", direction: "ASC" }, { name: "createdAt", direction: "DESC" }]);
  assert.equal(entry.origin, "generated");
  assert.equal(entry.table, "kp_records");
  assert.match(entry.predicate, /module = 'crmEntry'/);
  assert.match(entry.expression, /data ->> 'createdAt'/);
  assert.ok(!fs.existsSync(path.join(root, "migrations")));
  assert.throws(() => run(["migrate", "create", "invalid", "--json"]));
  assert.ok(!fs.existsSync(path.join(root, "migrations")));
  run(["migrate", "create", "baseline"]);
  assert.deepEqual(read().operations, []);
  const spec = path.join(root, "internal/modules/crmSurvey/crmSurvey.spec.json");
  const data = JSON.parse(fs.readFileSync(spec));
  data.fields.rating.index = true;
  fs.writeFileSync(spec, JSON.stringify(data, null, 2) + "\n");
  run(["generate", "crmSurvey"]);
  const next = read();
  assert.equal(next.baseline, "000001-baseline.json");
  assert.equal(next.operations.length, 1);
  assert.equal(next.operations[0].module, "crmSurvey");
  assert.equal(next.operations[0].operation, "Create index");
  assert.equal(next.operations[0].fields[0].name, "rating");
  assert.equal(next.operations[0].origin, "declared");
  assert.equal(next.operations[0].unique, false);
  assert.deepEqual(next.operations.map((v) => v.sql), run(["migrate", "diff"]).trim().split("\n"));
  t.diagnostic(JSON.stringify({ modules: source.design.modules.length, fields: fields.length,
    operations: baseline.operations.length, indexes: baseline.operations.filter((op) => op.operation === "Create index").length,
    delta: next.operations.length }));
});
