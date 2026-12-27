const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { bookshop, go } = require("./fixtures/offline-rollback.cjs");

for (const runtime of ["go", "node"]) {
  for (const database of ["sqlite", "postgres", "mysql", "mongodb"]) {
    test(
      runtime + " " + database + " reads rollback guidance without opening a store or granting a write",
      {
        timeout: 55000,
        skip: runtime === "go" && !go,
      },
      async (t) => {
        const ctx = await bookshop(t, runtime, database);
        await ctx.review({}, 422);
        ctx.create("initial");
        const first = await ctx.input();
        assert.match(ctx.sourcePlan(), /reviewed|snapshot/i);
        const baseline = await ctx.review();
        assert.equal(baseline.kind, "offline-rollback");
        assert.equal(baseline.evidence, "source");
        assert.equal(baseline.file, "000001-initial.json");
        assert.equal(baseline.restoreRequired, true);
        assert.deepEqual(baseline.changes, []);
        assert.equal(baseline.id, undefined);
        ctx.addLabel();
        await ctx.review({}, 422);
        ctx.create("labels");
        const current = await ctx.input();
        assert.notEqual(current.revision, first.revision);
        await ctx.review(first, 422);
        const original = ctx.revisions();
        assert.equal(original.length, 2);
        const cli = ctx.sourcePlan().split(/\r?\n/);
        const steps = cli.filter((s) => /^(Retire unused |DROP INDEX )/.test(s));
        assert.ok(steps.includes("Retire unused book.label"));
        const plan = await ctx.review();
        assert.equal(plan.kind, "offline-rollback");
        assert.equal(plan.file, "000002-labels.json");
        assert.equal(plan.evidence, "source");
        assert.deepEqual(plan.changes, steps);
        assert.equal(plan.restoreRequired, false);
        assert.ok(Number.isFinite(Date.parse(plan.reviewedAt)));
        for (const key of ["id", "approval", "verified", "count", "database", "applyPermission"])
          assert.equal(plan[key], undefined);
        assert.ok(!JSON.stringify(plan).includes(ctx.dir));
        await ctx.server.request("/fields/apply", { kind: plan.kind, confirmed: true }, 422);
        assert.deepEqual(ctx.revisions(), original);
        assert.deepEqual(await ctx.input(), current);
        assert.ok(ctx.databaseAbsent());
        if (database === "sqlite") {
          await ctx.review({}, 403, randomUUID());
          await ctx.duplicate();
          for (const bad of [
            { wholeProject: false },
            { target: "book" },
            { offlineRollback: "yes" },
            { rollback: true },
            { fileOnly: true },
            { name: "changed" },
            { confirmed: true },
            { settings: "changed" },
            { receiptCleanup: true },
            { maintenance: "inspect" },
          ])
            await ctx.review(bad, 422);
        }
      },
    );
  }
}

test("only matching compiler lines become offline rollback actions", () => {
  const parse = require("../gui/rollback-report");
  const design = {
    runtime: "node",
    nodeDatabase: "sqlite",
    modules: [{ name: "book", fields: [{ name: "title" }] }],
  };
  const version = "000002-book.json";
  const intro = "Pause writes and back up the database before changing " + version + ".";
  const end = "Populated additions block rollback. Verify the matching source before restarting.";
  const statement = "Retire unused book.title";
  function plan(...lines) {
    return parse(lines.join("\n"), design, version);
  }
  const valid = plan(intro, statement, end);
  assert.equal(valid.operations[0].sql, statement);
  assert.equal(valid.operations[0].module, "book");
  assert.equal(valid.operations[0].fields[0].name, "title");
  for (const lines of [
    [intro, end],
    [intro, statement],
    [intro, "Unexpected private value", end],
    [intro, "Retire unused book.unknown", end],
    [intro, "Retire unused other.title", end],
    [intro, "DROP INDEX kp_" + "a".repeat(24) + ";", end],
    [intro.replace("002", "003"), statement, end],
    [intro, statement, statement, end],
    [intro, statement, "extra", end],
  ])
    assert.throws(
      () => plan(...lines),
      (e) => /rollback plan/i.test(e.message) && !e.message.includes("private value"),
    );
});

test("offline rollback rejects tenant scope and stale source identity without recording database evidence", async (t) => {
  const fs = require("node:fs"),
    path = require("node:path"),
    os = require("node:os");
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-plan-identity-")));
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }));
  const entry = path.join(dir, "cli.cjs"),
    mark = path.join(dir, "observed");
  fs.writeFileSync(
    entry,
    [
      'const fs=require("node:fs");',
      "if (process.env.DATABASE_URL || process.env.MONGO_URI || process.env.KIMEPOP_OPERATOR_PRIVATE) process.exit(2);",
      'const action=process.argv.slice(2).join(" ");',
      'if(action==="migrate diff --json")console.log(JSON.stringify({service:"bookshop",driver:"sqlite",sourceOnly:true,baseline:"000001-initial.json",operations:[]}));',
      'else if(action==="migrate rollback-plan"){fs.writeFileSync("observed","seen"); console.log("Pause writes and back up the database before changing 000001-initial.json.\\nRestore a separate copy using the previous source and its reviewed snapshot.");}',
      "else process.exit(1);",
    ].join("\n"),
  );
  const design = {
    runtime: "node",
    nodeDatabase: "sqlite",
    name: "bookshop",
    modules: [{ name: "book", fields: [] }],
  };
  const env = {
    DATABASE_URL: "must-not-be-used",
    MONGO_URI: "must-not-be-used",
    KIMEPOP_OPERATOR_PRIVATE: "private",
  };
  const req = { revision: "1", wholeProject: true, offlineRollback: true };
  let tenant = true;
  const current = () => ({
    revision: fs.existsSync(mark) ? "2" : "1",
    design,
    ...(tenant && { deployment: { tenant: "synthetic" } }),
  });
  let observed = false;
  const plans = require("../gui/migrations")(
    dir,
    [process.execPath, entry],
    current,
    () => env,
    () => "scope",
    undefined,
    () => {
      observed = true;
    },
  );
  await assert.rejects(plans.revisionPlan(req), /main project|service/i);
  assert.equal(fs.existsSync(mark), false);
  tenant = false;
  env.KIMEPOP_TENANT_MODE = "isolated";
  await assert.rejects(plans.revisionPlan(req), /main project|service/i);
  delete env.KIMEPOP_TENANT_MODE;
  await assert.rejects(plans.revisionPlan(req), /changed/i);
  assert.ok(fs.existsSync(mark));
  assert.equal(observed, false);
});
