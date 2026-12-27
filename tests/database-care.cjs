const test = require("node:test");
const assert = require("node:assert/strict");
const prepare = require("./fixtures/database-care.cjs");

const safe = (response) =>
  assert.doesNotMatch(
    JSON.stringify(response),
    /first-private|other-private|never show|orphan|approval|DATABASE_URL|:[/][/]|[a-f0-9]{64}/,
  );
const live = process.env.KP_OPERATIONS_LIVE === "1" && !!process.env.KIMEPOP_GUI_TEST_GO;

for (const driver of ["sqlite", "postgres"]) {
  test(
    "Go " + driver + " reviews statistics, protects link repair and backfills one reviewed batch",
    {
      timeout: 240000,
      skip: !live || (driver === "postgres" && !process.env.KP_PRIVATE_PG_BIN),
    },
    async (t) => {
      const pg = driver === "postgres" ? await require("./fixtures/private-postgres.cjs")(t) : null;
      if (pg) {
        t.diagnostic(pg.version);
        await pg.sql("CREATE DATABASE kp_workflow");
      }
      const { run, sql, workspace, api, apply, open, addDefault, profile } = await prepare(t, pg);
      const inspection = await api("inspect");
      safe(inspection);
      assert.equal(inspection.kind, "inspect");
      assert.deepEqual(inspection.repairs, ["claim.source"]);
      assert.equal(inspection.plans[0].module, "claim");
      assert.ok(inspection.databaseBytes > 0);
      assert.equal(inspection.id, undefined);
      for (const [mode, target, changes] of [
        ["vacuum"],
        ["repair"],
        ["repair", "claim.evidence"],
        ["inspect", "claim"],
        ["repair", "claim.source", { settings: "old" }],
        ["maintain", null, { apply: true }],
        ["maintain", null, { compareOnly: true }],
        ["maintain", null, { receiptCleanup: true }],
      ])
        await assert.rejects(api(mode, target, changes));
      if (pg) {
        await sql("GRANT SELECT ON ALL TABLES IN SCHEMA public TO kp_reader");
        const privileged = await api("maintain");
        profile("kp_reader");
        await assert.rejects(apply(privileged));
        const readOnly = await api("inspect");
        assert.ok(readOnly.restricted);
        const limited = await api("repair", "claim.source");
        assert.ok(limited.restricted);
        assert.equal(limited.id, undefined);
        safe(limited);
        profile("kp_denied");
        await assert.rejects(api("inspect"), /read access/i);
        profile("kp_owner");
      }
      const statistics = await api("maintain");
      safe(statistics);
      assert.deepEqual(statistics.tables, ["kp_records"]);
      assert.equal((await apply(statistics)).status, "complete");
      const preview = () => api("repair", "claim.source");
      const stale = await preview();
      safe(stale);
      assert.equal(stale.count, 1);
      const audits = async () =>
        Number((await sql(`SELECT count(*) AS n FROM kp_audit WHERE module='claim'`))[0].n);
      for (const bad of [
        { target: "claim.other" },
        { actor: "" },
        { count: 2 },
        { confirmed: false },
        { kind: "revision" },
        { existing: 2 },
        { force: true },
      ])
        await assert.rejects(apply(stale, bad));
      assert.equal(await audits(), 0);
      await sql("UPDATE kp_records SET version=2 WHERE id='first-private'");
      const rejected = await apply(stale);
      assert.equal(rejected.status, "rejected");
      assert.equal(await audits(), 0);
      await sql("UPDATE kp_records SET version=1 WHERE id='first-private'");
      const plan = await preview();
      const submission = apply(plan);
      await assert.rejects(apply(plan));
      const receipt = await submission;
      assert.equal(receipt.status, "complete");
      assert.equal(receipt.applied, 1);
      assert.equal(await audits(), 1);
      assert.equal((await preview()).id, undefined);
      const reopened = open();
      t.after(() => reopened.console.close());
      const completed = reopened.migrations.status({ id: plan.id });
      assert.equal(completed.status, "complete");
      assert.equal(completed.target, "claim.source");
      run("migrate", "verify");
      addDefault();
      const next = await api("inspect");
      assert.equal(next.pending, true);
      assert.ok(next.backfills.includes("claim.category"));
      const batch = await api("backfill", "claim.category");
      assert.equal(batch.count, 2);
      assert.equal((await apply(batch)).applied, 2);
      assert.equal(await audits(), 3);
      run("migrate", "apply");
      run("migrate", "verify");
    },
  );
}
