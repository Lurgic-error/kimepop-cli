const test = require("node:test");
const assert = require("node:assert/strict");
const prepare = require("./fixtures/postgres-comparison.cjs");

for (const runtime of ["node", "go"]) test(runtime + " PostgreSQL comparison never issues approval and distinguishes unverified results from conflicts", {
  skip: !process.env.KP_PRIVATE_PG_BIN || (runtime === "go" && !process.env.KIMEPOP_GO),
  timeout: 300000,
}, async (t) => {
  const { session, connect, db, snapshot, unchanged, sql, edit, previousSource, migrate, version } = await prepare(t, runtime);
  const state = () => session.console.handle("database", { action:"read" });
  const request = async () => ({
    compareOnly:true, wholeProject:true, revision:session.read().revision, settings:(await state()).revision,
  });
  const preview = () => session.migrations.revisionPlan({ wholeProject:true, revision:session.read().revision });
  if (runtime === "node") {
    // A query error is not proof that migration files conflict. The Node
    // CLI intentionally uses the same generic message for several causes.
    await sql("ALTER TABLE kp_documents RENAME COLUMN payload TO fixture_content");
    try {
      await assert.rejects(preview());
      assert.equal((await state()).connection.comparison, "failed", "Unverified history was reported as incompatible");
    } finally { await sql("ALTER TABLE kp_documents RENAME COLUMN fixture_content TO payload"); }
  }
  async function compare(finding) {
    const before = await snapshot();
    const result = await session.migrations.revisionPlan(await request());
    assert.equal(result.kind, "comparison");
    assert.equal(result.finding, finding);
    assert.ok(Number.isFinite(Date.parse(result.reviewedAt)));
    assert.ok(!/fixtureName|kp_reader|kp_owner|kp_denied|postgres:\/\/|repeated|[a-f0-9]{64}/i.test(JSON.stringify(result)));
    assert.ok(!("id" in result || "changes" in result || "approval" in result || "values" in result));
    await assert.rejects(session.migrations.apply({ kind:"revision", id:result.id, confirmed:true }));
    await unchanged(before);
    return result;
  }
  const current = await compare("matched");
  assert.equal(current.database, db);
  assert.equal(current.applyPermission, "restricted");
  assert.deepEqual([current.sourceChanges, current.sourceRevisions, current.applied, current.pending, current.records],
    [0, 1, 1, 0, 2]);
  const reader = await request();
  assert.equal((await state()).canCompareVersions, true);
  for (const extra of [{ compareOnly:false }, { fileOnly:true }, { rollback:true }, { name:"arbitrary" },
    { target:"crmSurvey" }, { wholeProject:false }, { execute:true }, { settings:"" }, { query:"placeholder" }])
    await assert.rejects(session.migrations.revisionPlan({ ...reader, ...extra }));
  connect("kp_denied");
  await assert.rejects(session.migrations.revisionPlan(reader), /changed/i);
  assert.equal((await compare("restricted")).records, undefined);
  assert.notEqual((await state()).connection.comparison, "incompatible");
  connect("kp_reader");
  const restore = previousSource();
  try {
    const conflict = await compare("history");
    assert.equal(conflict.applied, undefined);
    assert.equal((await state()).connection.comparison, "incompatible");
  } finally { restore(); }
  await compare("matched");
  if (runtime === "node") {
    // The generic compiler error mentions a possible chain problem but does
    // not establish one. No raw database message may reach the client.
    await sql("ALTER TABLE kp_documents RENAME COLUMN payload TO fixture_content");
    try {
      assert.equal((await compare("unknown")).records, undefined);
      assert.equal((await state()).connection.comparison, "failed");
    } finally { await sql("ALTER TABLE kp_documents RENAME COLUMN fixture_content TO payload"); }
  } else {
    await sql("CREATE INDEX kp_version_drift ON kp_records (version)");
    try {
      await compare("drift");
      assert.equal((await state()).connection.comparison, "incompatible");
    } finally { await sql("DROP INDEX kp_version_drift"); }
  }
  const { field } = await import("../gui/web/design.mjs");
  await edit((fields) => fields.push(field("priority", "integer")));
  await assert.rejects(session.migrations.revisionPlan(reader), /changed/i);
  connect("kp_owner");
  const changes = await compare("changes");
  assert.ok(changes.sourceChanges > 0);
  assert.equal(changes.applyPermission, "requires-review");
  const ordinary = await preview();
  assert.ok(ordinary.id, "A separate explicit migration review still works");
  const followup = await compare("changes");
  await assert.rejects(session.migrations.apply({ kind:followup.kind, id:ordinary.id, confirmed:true }));
  migrate("create", "priority");
  connect("kp_reader");
  const pending = await compare("pending");
  assert.deepEqual([pending.sourceRevisions, pending.applied, pending.pending, pending.records], [2, 1, 1, 2]);
  await edit((fields) => fields.push(field("later", "integer")));
  assert.equal((await compare("pending-changes")).pending, 1);
  await edit((fields) => { fields.find((f) => f.name === "notes").required = true; });
  const backfill = await compare("backfill");
  assert.equal(backfill.records, undefined);
  assert.ok(backfill.sourceChanges > 0);
  await edit((fields) => fields.splice(fields.findIndex((f) => f.name === "active"), 1));
  const removed = await compare("source");
  assert.equal(removed.sourceChanges, undefined);
  assert.equal(removed.records, undefined);
  assert.notEqual((await state()).connection.comparison, "incompatible");
  t.diagnostic(version + " · matching, restricted, history recovery, source edits, pending files, backfill and destructive source change");
});
