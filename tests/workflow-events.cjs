const assert = require("node:assert/strict");
const test = require("node:test");
const path = require("node:path");
const fs = require("node:fs");
const { DatabaseSync } = require("node:sqlite");
const { sample, generate, service } = require("./fixtures/workflow-service.cjs");
const { reviewerIssuer } = require("./fixtures/reviewer-issuer.cjs");

function configure(m, runtime) {
  if (runtime === "go") m.behavior.auditTrail = true;
  Object.assign(m.behavior.workflowPolicy.guards[0], {
    decision: "record", reason: true, independent: true, permission: "claims:submit", auditEvent: "claims.submitted",
  });
}

test("A workflow event names only a verified, independent decision and requires a case reference", async () => {
  const { validateBehavior } = await import("../gui/web/domain.mjs");
  for (const runtime of ["node", "go"]) {
    const claim = (await sample(runtime)).modules[0];
    configure(claim, runtime);
    const valid = m => validateBehavior(m, runtime + ":sqlite");
    valid(claim);
    for (const auditEvent of ["", null, 9, false, "case", "system.status", "audit.read", "STATUS_CHANGED",
      "claims.submitted\n", "claims. issued", "claims." + "k".repeat(40), "some.thing.else"]) {
      const m = structuredClone(claim);
      m.behavior.workflowPolicy.guards[0].auditEvent = auditEvent;
      assert.throws(() => valid(m), /audit event/i);
    }
    for (const key of ["decision", "independent", "reason", "permission", "auditEvent"]) {
      const m = structuredClone(claim);
      delete m.behavior.workflowPolicy.guards[0][key];
      assert.throws(() => valid(m), /audit event|decision/i);
    }
    const duplicate = structuredClone(claim);
    Object.assign(duplicate.behavior.workflowPolicy.guards[1], { decision: "record", auditEvent: "claims.submitted" });
    assert.throws(() => valid(duplicate), /audit event/i);
  }
});

for (const runtime of ["node", "go"]) {
  const go = runtime === "go";
  const skip = process.env.KP_OPERATIONS_LIVE !== "1" || go && !process.env.KIMEPOP_GUI_TEST_GO;
  test(runtime + " workflow event requires a compatible transaction writer and protected projection", { skip }, async t => {
    const { workspace, root, run } = await generate(t, runtime, m => configure(m, runtime));
    const loaded = () => workspace.read({ recordAccess: true }).design.modules.find(m => m.name === "claim");
    assert.ok(loaded().reviewGrants.includes("claims:submit"));
    const hook = path.join(root, go ? "internal/modules/claim/hooks.go" : "src/modules/claim/policies/claim.policy.js");
    fs.appendFileSync(hook, "\n// Service-owned review policy.\n");
    const authored = fs.readFileSync(hook);
    const file = path.join(root, go ? "internal/application/audit.go" : "src/core/builders/buildMakeRoutes.js");
    const current = fs.readFileSync(file, "utf8");
    const old = current.replaceAll("workflowEvent", "olderLabel");
    assert.notEqual(old, current);
    fs.writeFileSync(file, old);
    assert.equal(loaded().staleReviewPolicy, true);
    assert.equal(loaded().reviewGrants, undefined);
    const saved = workspace.read();
    await assert.rejects(workspace.review(saved.revision, saved.design), /upgrade.*workflow event/i);
    assert.throws(() => run("generate"), err => /upgrade.*workflow event/i.test(String(err.stderr)));
    const preview = await workspace.review(saved.revision, saved.design, "upgrade");
    assert.ok(preview.files.some(f => f.path === path.relative(root, file)));
    assert.equal(fs.readFileSync(file, "utf8"), old);
    workspace.apply(preview.id);
    assert.equal(fs.readFileSync(file, "utf8"), current);
    run("generate");
    assert.deepEqual(fs.readFileSync(hook), authored);
    assert.ok(loaded().reviewGrants.includes("claims:submit"));
  });

  test(runtime + " status and labelled audit commit together and history filters require access to that record", { skip }, async t => {
    let running;
    t.after(() => running?.stop());
    const { request, env, server, design } = await service(t, runtime, m => configure(m, runtime), null, { reviewerIssuer });
    running = server;
    const created = await request("maker", "POST", "", { quantity: 2, cost: "18.00", evidence: "Input-3" });
    assert.equal(created.code, 201);
    const id = created.data.claimId;
    const item = "/" + id;
    const base = ["claim:read", "claim:changeStatus", "workflow:human", "claims:submit"];
    const submit = (actor = "reviewer", reason = "Case-12", grants = base) =>
      request(actor, "PATCH", item + "/status", { version: 1, status: "submitted", reason }, grants);
    const read = () => request("maker", "GET", item, undefined, ["claim:read"]);
    const inspect = ["claim:read", go ? "claim:audit" : "console:audit"];
    const history = (filter = "", permissions = inspect) => request("auditor", "GET", item + "/audit" + filter, undefined, permissions);
    const filter = "?workflowEvent=claims.submitted";
    assert.equal((await submit("maker")).code, 403);
    assert.equal((await submit("peer", "Case-11", base.slice(0,-1))).code, 403);
    assert.ok([400, 422].includes((await submit("reviewer", "private text")).code));
    assert.equal((await history(filter, ["claim:read"])).code, 403);
    assert.equal((await history(filter, [inspect[1]])).code, 403);
    // Synthetic fault on only the event insert, after the attempted business write.
    const db = new DatabaseSync(env.DATABASE_URL);
    try {
      const table = go ? "kp_audit" : "kp_documents";
      const path = go ? "json_extract(NEW.event, '$.metadata.workflowEvent')" : "json_extract(NEW.payload, '$.workflowEvent')";
      db.exec("CREATE TRIGGER test_label BEFORE INSERT ON " + table + " WHEN " + path +
        " IS NOT NULL BEGIN SELECT RAISE(ABORT, 'synthetic audit failure'); END");
      assert.ok((await submit()).code >= 500, "the failed audit must roll back the business write");
      db.exec("DROP TRIGGER test_label");
    } finally { db.close(); }
    assert.equal((await read()).data.version, 1);
    const before = await history(filter);
    assert.equal(before.code, 200, "The authorized history filter must read this record.");
    assert.deepEqual(before.data, []);
    const race = await Promise.all([submit(), submit()]);
    assert.deepEqual(race.map(r => r.code).sort(), [200, 409]);
    await server.stop();
    await server.start(design, "restart", new AbortController().signal, []);
    const receipt = (await read()).data.metadata.workflow.receipt;
    assert.equal(receipt.auditEvent, "claims.submitted");
    assert.equal(receipt.reference, "Case-12");
    const result = await history(filter);
    assert.equal(result.code, 200);
    assert.equal(result.data.length, 1);
    const event = result.data[0];
    assert.equal(event.action || event.event, "CLAIM_STATUS_CHANGED");
    assert.equal(event.workflowEvent, "claims.submitted");
    assert.equal(event.workflowReceipt, receipt.id);
    assert.doesNotMatch(JSON.stringify(event), /private text|reviewer|claims:submit|workflow:human/);
    assert.ok((await history()).data.some(e => e.workflowEvent === receipt.auditEvent));
    assert.deepEqual((await history("?workflowEvent=claims.other")).data, []);
    for (const query of ["?workflowEvent=*", "?workflowEvent=", filter + "&workflowEvent=claims.other"])
      assert.equal((await history(query)).code, 400);
  });
}
