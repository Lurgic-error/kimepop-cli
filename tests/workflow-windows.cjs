const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { sample, generate, service } = require("./fixtures/workflow-service.cjs");
const { evaluateTransition } = require("../templates/core/utils/workflow-policy.mjs");

const timed = { withinMinutes: 30, escalation: "claims:late", escalationMinutes: 60 };
const setWindow = m => Object.assign(m.behavior.workflowPolicy.guards[1], timed);
test("The time budget excludes closed days, reports rounded-up minutes and stops at the limit", () => {
  const { remainingMinutes } = require("../templates/core/utils/workflow-policy.mjs");
  const calendar = { weekdays: [1, 2, 3, 4, 5], holidays: ["2026-12-21"] };
  const start = "2026-12-18T23:30:00Z";
  const remaining = now => remainingMinutes(start, 90, calendar, now);
  assert.equal(remaining("2026-12-18T23:31:30Z"), 89);
  assert.equal(remaining("2026-12-20T03:00:00Z"), 60);
  assert.equal(remaining("2026-12-21T17:41:00Z"), 60);
  assert.equal(remaining("2026-12-22T00:59:59Z"), 1);
  assert.equal(remaining("2026-12-22T01:00:00Z"), 0);
  assert.equal(remaining("2027-01-22T01:00:00Z"), 0);
  assert.equal(remainingMinutes(start, 90, null, "2026-12-19T00:50:00Z"), 10);
  assert.throws(() => remaining("not a clock"));
  assert.throws(() => remaining("2026-12-17T23:30:00Z"));
});
test("A bounded extension requires a finite deadline, an exact business permission and an end", async () => {
  const { validateBehavior } = await import("../gui/web/domain.mjs");
  for (const runtime of ["go", "node"]) {
    const baseline = (await sample(runtime)).modules[0];
    setWindow(baseline);
    const check = m => validateBehavior(m, runtime + ":sqlite");
    check(baseline);
    for (const invalid of [
      ...[null, 0, -1, "5", 1.5, 10081].map(escalationMinutes => ({ escalationMinutes })),
      { withinMinutes: 527040 }, { withinMinutes: undefined }, { escalation: undefined },
      { escalation: "role:manager" }, { escalation: "workflow:assign" },
    ]) {
      const m = structuredClone(baseline);
      Object.assign(m.behavior.workflowPolicy.guards[1], invalid);
      assert.throws(() => check(m), /extension|late review/i);
    }
  }
});
test("An extension closes on the exact UTC work clock, without widening late access", () => {
  const guard = { from: "open", to: "done", ...timed };
  const policy = { version: 1, calendar: { weekdays: [1,2,3,4,5], holidays: ["2026-12-21"] }, guards: [guard] };
  const check = (now, grants = []) => evaluateTransition(policy, {}, {
    actor: "qualified", now, grants, from: guard.from, to: guard.to, record: {}, enteredAt: "2026-12-18T23:30:00Z",
  });
  assert.equal(check("2026-12-19T00:00:00Z").allowed, true);
  assert.equal(check("2026-12-19T00:00:00.001Z", ["*"]).allowed, false);
  assert.equal(check("2026-12-21T15:00:00Z", [timed.escalation]).allowed, true);
  assert.equal(check("2026-12-22T01:00:00Z", [timed.escalation]).allowed, true);
  assert.equal(check("2026-12-22T01:00:00.001Z", [timed.escalation]).allowed, false);
  delete guard.escalationMinutes;
  assert.equal(check("2026-12-23T00:00:00Z", [timed.escalation]).allowed, true);
});

for (const runtime of ["go", "node"]) {
  const go = runtime === "go";
  const skip = process.env.KP_OPERATIONS_LIVE !== "1" || go && !process.env.KIMEPOP_GUI_TEST_GO;
  test(runtime + " rejects expired extensions at the real write boundary after restart", { skip, timeout: 240000 }, async t => {
    const { env, request, grant, design, server } = await service(t, runtime, setWindow);
    const ids = [];
    for (let i = 0; i < 2; i++) {
      const result = await request("maker", "POST", "", {
        quantity: 2, cost: "12.00", verified: true, evidence: "complete", signedRef: "checked",
      });
      assert.equal(result.code, 201);
      const id = result.data.claimId;
      ids.push(id);
      assert.equal((await request("maker", "PATCH", "/" + id + "/status", { status: "submitted" })).code, 200);
    }
    await server.stop();
    // Age only the synthetic persisted clock, once, on this stopped disposable
    // service. All writes, permissions and observations use the generated HTTP app.
    const db = new DatabaseSync(env.DATABASE_URL);
    try {
      const age = db.prepare(go
        ? "UPDATE kp_records SET data=json_set(data, '$.metadata.workflow.enteredAt', ?) WHERE id=? AND module='claim'"
        : "UPDATE kp_documents SET payload=json_set(payload, '$.metadata.workflow.enteredAt', ?) WHERE json_extract(payload, '$.claimId')=?");
      for (const [i, id] of ids.entries())
        assert.equal(age.run(new Date(Date.now() - [45, 95][i] * 60000).toISOString(), id).changes, 1);
    } finally { db.close(); }
    await server.start(design, "restart", new AbortController().signal, []);
    const late = [...grant, timed.escalation];
    const approve = (index, actor, grants) =>
      request(actor, "PATCH", "/" + ids[index] + "/status", { status: "approved", reason: "Checked-1", version: 2 }, grants);
    assert.equal((await approve(0, "peer", grant)).code, 403);
    assert.equal((await approve(0, "maker", late)).code, 403);
    assert.equal((await approve(0, "peer", late)).code, 200);
    const expired = await approve(1, "peer", late);
    assert.equal(expired.code, 422);
    const original = (await request("maker", "GET", "/" + ids[1])).data;
    assert.equal(original.status, "submitted");
    assert.equal(original.version, 2);
  });

  test(runtime + " fails closed on pre-extension helpers and retains authored policy through reviewed upgrade", { skip, timeout: 240000 }, async t => {
    const { run, root, workspace } = await generate(t, runtime, setWindow);
    const project = () => workspace.read({ recordAccess: true }).design.modules.find(m => m.name === "claim");
    assert.ok(project().escalationGrants.includes(timed.escalation));
    const hook = path.join(root, go ? "internal/modules/claim/hooks.go" : "src/modules/claim/policies/claim.policy.js");
    fs.appendFileSync(hook, "\n// Keep local hook.\n");
    const authored = fs.readFileSync(hook);
    const file = path.join(root, go ? "internal/application/workflow_policy.go" : "src/core/utils/workflow-policy.mjs");
    const current = fs.readFileSync(file, "utf8");
    const previous = current.replaceAll(go ? "ExtensionEnd" : "extensionEnd", "oldDeadline");
    assert.notEqual(previous, current);
    fs.writeFileSync(file, previous);
    assert.equal(project().staleDeadlinePolicy, true);
    assert.equal(project().escalationGrants, undefined);
    const before = workspace.read();
    await assert.rejects(workspace.review(before.revision, before.design), /upgrade.*extension/i);
    assert.throws(() => run("generate"), e => /upgrade.*extension/i.test(String(e.stderr)));
    const preview = await workspace.review(before.revision, before.design, "upgrade");
    assert.equal(fs.readFileSync(file, "utf8"), previous);
    assert.ok(preview.files.some(x => x.path === path.relative(root, file)));
    workspace.apply(preview.id);
    run("generate");
    assert.equal(fs.readFileSync(file, "utf8"), current);
    assert.deepEqual(fs.readFileSync(hook), authored);
    assert.ok(project().escalationGrants.includes(timed.escalation));
  });
}
