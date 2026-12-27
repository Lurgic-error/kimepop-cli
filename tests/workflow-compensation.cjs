// A compensation is a second, human-confirmed local status change.
// It must never infer a failure or restore arbitrary fields.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { sample, service, generate } = require("./fixtures/workflow-service.cjs");
const { audit, privateDatabase, engines, requested } = require("./fixtures/workflow-audit.cjs");
const { reviewerIssuer } = require("./fixtures/reviewer-issuer.cjs");
const configure = require("./fixtures/workflow-compensation.cjs");
const base = ["claim:read", "claim:changeStatus", "workflow:human"];
const grants = decision => [...base, "claims:" + decision, ...(decision === "reportFailure" ? ["role:operations"] : [])];

test("Compensation requires a complete, unambiguous, independently authorized recovery path", async () => {
  const { validateBehavior, reviewerGrants } = await import("../gui/web/domain.mjs");
  const { modules: [claim] } = await sample("node");
  configure(claim);
  for (const runtime of ["node", "go"]) {
    const valid = m => validateBehavior(m, runtime + ":sqlite");
    valid(claim);
    assert.deepEqual(reviewerGrants(claim.behavior.workflowPolicy),
      ["claims:compensate", "claims:perform", "claims:reportFailure", "role:operations", "workflow:human"]);
    for (const change of [
      g => g.shift(),
      g => g.pop(),
      g => { g[1].decision = "cancel"; },
      g => { g[2].permission = g[0].permission; },
      g => { delete g[1].independent; },
      g => { delete g[2].reason; },
      (_, t) => t.reserved.push("available"),
      (_, t) => t.failed.push("used"),
      (_, t) => t.used.push("failed"),
      (_, t) => t.used.push("reserved"),
      (g, t) => { g[2].to = "used"; t.failed = ["used"]; },
      (_, t, m) => { m.statuses = ["failed", "reserved", "available", "used"]; },
    ]) {
      const m = structuredClone(claim);
      change(m.behavior.workflowPolicy.guards, m.behavior.transitions, m);
      assert.throws(() => valid(m), /compensat|decision|recovery/i);
    }
  }
});

test("Compensation checks the stored performance and failure, original actor and policy version", async () => {
  const { evaluateTransition } = await import("../templates/core/utils/workflow-policy.mjs");
  const { modules: [claim] } = await sample("node");
  configure(claim);
  const { workflowPolicy: { guards, version } } = claim.behavior;
  const accepted = (index, receipt, extra = {}) => {
    const { from, to, decision } = guards[index];
    return evaluateTransition({ guards, version }, {}, { from, to, receipt, maker: "owner", editor: "writer",
      actor: "other", human: true, grants: grants(decision), reason: "Case-1", record: {}, ...extra }).allowed;
  };
  const completed = { id: "A", from: "available", status: "reserved", decision: "perform", decidedBy: "performer",
    reference: "Case-1", policyVersion: version };
  const failed = { id: "B", from: "reserved", status: "failed", decision: "reportFailure", decidedBy: "reporter",
    reference: "Case-2", previousId: "A", policyVersion: version, operation: {
      id: "A", from: "available", by: "performer", reference: "Case-1",
    } };
  assert.ok(accepted(0));
  assert.ok(accepted(1, completed));
  assert.ok(accepted(2, failed));
  for (const [index, earlier] of [[1, completed], [2, failed]]) {
    for (const actor of ["owner", "writer", "performer", earlier.decidedBy]) assert.equal(accepted(index, earlier, { actor }), false);
    for (const extra of [{ grants: base }, { human: false }, { pending: { votes: [] } }])
      assert.equal(accepted(index, earlier, extra), false);
    for (const receipt of [null, { ...earlier, policyVersion: 10 }, { ...earlier, id: "" }, { ...earlier, decidedBy: "" },
      { ...earlier, decision: "reject" }, { ...earlier, reference: "" }])
      assert.equal(accepted(index, receipt), false);
  }
  assert.equal(accepted(1, { ...completed, from: "used" }), false);
  assert.equal(accepted(2, { ...failed, operation: undefined }), false);
  assert.equal(accepted(2, { ...failed, previousId: "C" }), false);
  assert.equal(accepted(2, { ...failed, operation: { ...failed.operation, from: "used" } }), false);
});

for (const runtime of ["go", "node"]) {
  const skip = process.env.KP_OPERATIONS_LIVE !== "1" || runtime === "go" && !process.env.KIMEPOP_GUI_TEST_GO;
  const name = runtime + " private " + (engines[requested] || "SQLite");
  test(runtime + " compensation rejects old writers until an explicit upgrade preserves authored code", { skip }, async t => {
    const go = runtime === "go";
    const { root, workspace, run } = await generate(t, runtime, configure);
    const module = () => workspace.read({ recordAccess: true }).design.modules.find(m => m.name === "claim");
    assert.ok(module().reviewGrants.includes("claims:compensate"));
    const hook = path.join(root, go ? "internal/modules/claim/hooks.go" : "src/modules/claim/policies/claim.policy.js");
    fs.appendFileSync(hook, "\n// Human-authored local reservation logic.\n");
    const authored = fs.readFileSync(hook);
    const name = go ? "internal/application/workflow_policy.go" : "src/core/utils/workflow-policy.mjs";
    const writer = path.join(root, name);
    const current = fs.readFileSync(writer, "utf8");
    const old = go ? current.replaceAll("RecoveryOrigin(", "PreviousOrigin(") :
      current.replace("export const supportsWorkflowCompensation = true;", "export const supportsWorkflowCompensation = false;");
    assert.notEqual(old, current);
    fs.writeFileSync(writer, old);
    assert.equal(module().staleReviewPolicy, true, "A scanned decision writer alone cannot implement compensation.");
    assert.equal(module().reviewGrants, undefined);
    const saved = workspace.read();
    await assert.rejects(workspace.review(saved.revision, saved.design), /upgrade.*compensat/i);
    assert.throws(() => run("generate"), err => /upgrade.*compensat/i.test(String(err.stderr)));
    const preview = await workspace.review(saved.revision, saved.design, "upgrade");
    assert.ok(preview.files.some(f => f.path === name));
    assert.equal(fs.readFileSync(writer, "utf8"), old);
    workspace.apply(preview.id);
    assert.equal(fs.readFileSync(writer, "utf8"), current);
    run("generate");
    const generated = fs.readFileSync(path.join(root, go ? "internal/modules/claim/module_gen.go" :
      "src/modules/claim/_generated/schema.js"), "utf8");
    assert.ok(generated.includes(go ? "core.Module.RecoveryOrigin" : ".supportsWorkflowCompensation !== true"));
    assert.ok(module().reviewGrants.includes("claims:compensate"));
    assert.deepEqual(fs.readFileSync(hook), authored);
    const next = workspace.read();
    assert.equal((await workspace.review(next.revision, next.design)).files.length, 0);
  });
  test(name + " permits one local compensation after explicit, independently reported failure", { skip }, async t => {
    let running;
    t.after(() => running?.stop());
    const database = await privateDatabase(t, requested || null, runtime);
    const { request, env, server, design, workspace } = await service(t, runtime, configure, database, { reviewerIssuer });
    t.after(() => workspace.console.close());
    running = server;
    const response = await request("maker", "POST", "", { quantity: 2, cost: "18.00", evidence: "A" });
    assert.equal(response.code, 201);
    const id = response.data.claimId;
    const read = async () => (await request("maker", "GET", "/" + id, undefined, ["claim:read"])).data;
    const history = () => audit(runtime, env, id, database);
    const send = (actor, item, permissions, type) => request(actor, "PATCH", "/" + id + "/status", item, permissions, type);
    const step = async (who, status, decision, version, extraDenied = []) => {
      const row = await read();
      const reason = "Case-" + version;
      const patch = { status, version, reason };
      assert.equal(row.version, version);
      const access = grants(decision);
      const reject = async (actor, perms, denied = [403], change = {}, type) => {
        const result = await send(actor, { ...patch, ...change }, perms, type);
        assert.ok(denied.includes(result.code), "unexpected HTTP " + result.code + " for " + decision);
        assert.equal((await read()).version, version);
        assert.equal((await history()).length, version);
      };
      await reject(who, [...base, "claims:*"]);
      await reject(who, access, [401, 403], {}, "service");
      await reject(who, access.filter(p => p !== "claim:read"));
      await reject(who, access, [400, 409, 422], { version: undefined });
      await reject(who, access, [400, 422], { reason: "not a reference" });
      if (decision === "reportFailure") await reject(who, [...base, "claims:reportFailure"]);
      if (version > 1) await reject(who, access, [409], { version: version - 1 });
      for (const actor of ["maker", ...extraDenied]) await reject(actor, access);
      const race = await Promise.all([send(who, patch, access), send(who, patch, access)]);
      assert.deepEqual(race.map(r => r.code).sort(), [200, 409]);
      assert.equal((await send(who, patch, access)).code, 409);
      const stored = await read();
      assert.equal(stored.version, version + 1);
      assert.equal(stored.status, status);
      const receipt = stored.metadata.workflow.receipt;
      assert.equal(receipt.decision, decision);
      assert.equal(receipt.from, row.status);
      assert.equal(receipt.reference, reason);
      assert.equal(receipt.policyVersion, 1);
      assert.equal(receipt.previousId, row.metadata.workflow.receipt?.id);
      assert.deepEqual((await history()).filter(e => e[2] === reason), [["CLAIM_STATUS_CHANGED", who, reason]]);
      return receipt;
    };
    const performed = await step("performer", "reserved", "perform", 1);
    assert.equal((await read()).status, "reserved");
    const failed = await step("reporter", "failed", "reportFailure", 2, ["performer"]);
    assert.equal(failed.previousId, performed.id);
    assert.deepEqual(failed.operation, { id: performed.id, by: performed.decidedBy, from: "available", reference: "Case-1" });
    await server.stop();
    await server.start(design, "restart", new AbortController().signal, []);
    assert.deepEqual((await read()).metadata.workflow.receipt, failed);
    const done = await step("compensator", "available", "compensate", 3, ["performer", "reporter"]);
    assert.equal(done.previousId, failed.id);
    assert.deepEqual(done.operation, failed.operation);
    assert.equal(done.failureReference, failed.reference);
    assert.equal((await read()).evidence, "A");
    assert.equal((await history()).length, 4);
    const docs = await (await fetch(server.origin() + "/openapi.json", { redirect: "error" })).json();
    const status = docs.paths["/api/v1/claims/{claimId}/status"].patch.requestBody.content["application/json"].schema;
    const shape = status.$ref ? docs.components.schemas[status.$ref.split("/").at(-1)] : status;
    assert.deepEqual(shape["x-kimepop-decisions"].map(d => d.decision).sort(), ["compensate", "perform", "reportFailure"]);
    assert.match(shape.description, /local status/i);
    if (requested) return;
    // A restart with a newer workflow must not strand a pending recovery
    // by adopting the record into an incompatible receipt chain.
    const other = await request("maker", "POST", "", { quantity: 2, cost: "18.00" });
    const secondId = other.data.claimId;
    const route = "/" + secondId + "/status";
    assert.equal((await request("performer", "PATCH", route,
      { status: "reserved", version: 1, reason: "Case-B1" }, grants("perform"))).code, 200);
    assert.equal((await request("reporter", "PATCH", route,
      { status: "failed", version: 2, reason: "Case-B2" }, grants("reportFailure"))).code, 200);
    await server.stop();
    const state = workspace.read();
    const policy = state.design.modules.find(m => m.name === "claim").behavior.workflowPolicy;
    policy.version = 2;
    policy.migrateFrom = 1;
    const plan = await workspace.review(state.revision, state.design);
    workspace.apply(plan.id);
    await server.start(workspace.read().design, "updated", new AbortController().signal, []);
    const migrate = (key, status, version) => request("migrator", "PATCH", "/" + key + "/status",
      { status, version, reason: "Adopt.2" }, [...base, "workflow:migrate"]);
    assert.equal((await migrate(secondId, "failed", 3)).code, 409, "Resolve the reported failure before migration.");
    assert.equal((await migrate(id, "available", 4)).code, 200);
    assert.equal((await read()).metadata.workflow.receipt.id, done.id);
    assert.equal((await audit(runtime, env, secondId, database)).length, 3);
  });
}
