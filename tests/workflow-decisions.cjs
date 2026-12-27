// These are real generated status writes. The private issuer supplies only
// synthetic validated sessions. No decision can name another actor.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { sample, generate, service } = require("./fixtures/workflow-service.cjs");
const { audit, privateDatabase, engines, requested } = require("./fixtures/workflow-audit.cjs");
const { reviewerIssuer } = require("./fixtures/reviewer-issuer.cjs");
const configure = require("./fixtures/workflow-decisions.cjs");
const base = ["claim:read", "claim:changeStatus", "workflow:human"];
const grants = decision => [...base, "claims:" + decision];

test("Named decisions require a declared edge, human role, reason and exact business permission", async () => {
  const { validateBehavior, reviewerGrants } = await import("../gui/web/domain.mjs");
  const { modules: [claim] } = await sample("node");
  configure(claim);
  for (const runtime of ["go", "node"]) {
    const valid = m => validateBehavior(m, runtime + ":sqlite");
    valid(claim);
    assert.deepEqual(reviewerGrants(claim.behavior.workflowPolicy),
      ["claims:cancel", "claims:reject", "claims:reopen", "claims:resubmit", "claims:withdraw", "workflow:human"]);
    for (const patch of [
      { decision: "unknown" }, { decision: null }, { decision: "" }, { permission: "workflow:assign" },
      { permission: "role:reviewer" }, { permission: "purpose:claims" }, { permission: "claims:*" },
      { reason: false }, { independent: false }, { reviewers: [{ permission: "review:legal", count: 1 }] },
      { decision: "withdraw" }, { guidance: "x".repeat(181) }, { guidance: "start\nend" },
    ]) {
      const m = structuredClone(claim);
      Object.assign(m.behavior.workflowPolicy.guards[2], patch);
      assert.throws(() => valid(m), /decision|permission|guidance/i);
    }
    for (const actions of [["find"], ["changeStatus"]]) {
      const m = structuredClone(claim);
      m.behavior.actions = actions;
      assert.throws(() => valid(m), /decision|action|status/i);
    }
    const custom = structuredClone(claim);
    custom.behavior.workflowPolicy.guards[0].guidance = "Check receipt.";
    assert.throws(() => valid(custom), /guidance|decision/i);
    const closed = structuredClone(claim);
    closed.behavior.workflowPolicy.finalStatuses = ["cancelled"];
    assert.throws(() => valid(closed), /final status.*outgoing/i);
    closed.behavior.workflowPolicy.finalStatuses = ["approved"];
    valid(closed);
  }
});

test("Decision previews distinguish return rights, a completed receipt and an unresolved approval", async () => {
  const { evaluateTransition } = await import("../templates/core/utils/workflow-policy.mjs");
  const { modules: [claim] } = await sample("node");
  configure(claim);
  const policy = claim.behavior.workflowPolicy;
  const check = (actor, decision, extra = {}) => {
    const { from, to } = policy.guards.find(g => g.decision === decision);
    return evaluateTransition({ guards: policy.guards }, {}, { actor, from, to, maker: "owner", editor: "writer", human: true,
      grants: grants(decision), record: { evidence: "fixture" }, reason: "Case-4", ...extra });
  };
  const receipt = { id: "a".repeat(64), from: "submitted", status: "returned", decision: "reject", reference: "Case-1" };
  for (const decision of ["reject", "cancel", "reopen"]) {
    const extra = decision === "reopen" ? { receipt: { ...receipt, status: "cancelled", decision: "cancel" } } : {};
    assert.equal(check("reviewer", decision, extra).allowed, true);
    for (const actor of ["owner", "writer"]) assert.equal(check(actor, decision, extra).allowed, false);
    assert.equal(check("reviewer", decision, { ...extra, human: false }).allowed, false);
    assert.equal(check("reviewer", decision, { ...extra, pending: { votes: [{ actor: "reviewer" }] } }).allowed, false);
  }
  assert.equal(check("reviewer", "reopen").allowed, false);
  assert.equal(check("owner", "withdraw").allowed, true);
  assert.equal(check("reviewer", "withdraw").allowed, false);
  assert.equal(check("owner", "resubmit").allowed, false);
  assert.equal(check("reviewer", "resubmit", { receipt }).allowed, false);
  assert.equal(check("owner", "resubmit", { receipt: { ...receipt, from: "draft" } }).allowed, false);
  assert.equal(check("owner", "resubmit", { receipt }).allowed, true);
});

for (const runtime of ["go", "node"]) {
  const go = runtime === "go";
  const skip = process.env.KP_OPERATIONS_LIVE !== "1" || go && !process.env.KIMEPOP_GUI_TEST_GO;
  test(runtime + " decisions require a compatible writer and survive source refresh", { skip }, async t => {
    const { root, workspace, run, env } = await generate(t, runtime, configure);
    const load = () => workspace.read({ recordAccess: true }).design.modules.find(m => m.name === "claim");
    assert.equal(load().behavior.workflowPolicy.guards[2].decision, "reject");
    assert.ok(load().reviewGrants?.includes("claims:reject"));
    const writer = go ? "internal/modules/claim/module_gen.go" : "src/modules/claim/_generated/schema.js";
    const marker = go ? "core.Module.LifecycleDecision" : ".supportsWorkflowDecisions";
    assert.ok(fs.readFileSync(path.join(root, writer), "utf8").includes(marker));
    const hook = path.join(root, go ? "internal/modules/claim/hooks.go" : "src/modules/claim/policies/claim.policy.js");
    fs.appendFileSync(hook, "\n// private intake policy\n");
    const authored = fs.readFileSync(hook);
    const file = path.join(root, go ? "internal/application/workflow_policy.go" : "src/core/utils/workflow-policy.mjs");
    const current = fs.readFileSync(file, "utf8");
    const stale = go ? current.replaceAll("LifecycleDecision(", "EarlierDecision(") :
      current.replace("export const supportsWorkflowDecisions = true;", "export const supportsWorkflowDecisions = false;");
    assert.ok(stale !== current);
    fs.writeFileSync(file, stale);
    const check = () => require("node:child_process").execFileSync(go ? "go" : process.execPath,
      go ? ["build", "./internal/modules/claim"] :
        ["-e", "require('./src/modules/claim/_generated/schema.js').applyClaimIndexes(new (require('mongoose').Schema)({}));"],
      { cwd: root, env: { ...env, GOFLAGS: "-p=1", GOPROXY: "off" }, stdio: "pipe" });
    assert.throws(check, err => (go ? /LifecycleDecision.*undefined|undefined.*LifecycleDecision/ :
      /upgrade.*workflow decisions/i).test(String(err.stderr)), "An old writer cannot accept a named decision.");
    assert.equal(load().staleReviewPolicy, true);
    assert.equal(load().reviewGrants, undefined);
    const before = workspace.read();
    await assert.rejects(workspace.review(before.revision, before.design), /upgrade.*decision/i);
    assert.throws(() => run("generate"), err => /upgrade.*decision/i.test(String(err.stderr)));
    assert.equal(fs.readFileSync(file, "utf8"), stale);
    const preview = await workspace.review(before.revision, before.design, "upgrade");
    assert.ok(preview.files.some(f => f.path === path.relative(root, file)));
    assert.equal(workspace.read().revision, before.revision);
    workspace.apply(preview.id);
    assert.ok(fs.readFileSync(file, "utf8") === current);
    assert.ok(load().reviewGrants.includes("claims:reject"));
    run("generate");
    check();
    assert.deepEqual(fs.readFileSync(hook), authored);
    const after = workspace.read();
    assert.equal((await workspace.review(after.revision, after.design)).files.length, 0);
  });

  for (const engine of requested ? [requested] : [null]) {
    const name = runtime + " private " + (engines[engine] || "SQLite");
    test(name + " rejects, corrects, resubmits, withdraws, cancels and reopens with linked evidence", { skip }, async t => {
      let running;
      t.after(() => running?.stop());
      const database = await privateDatabase(t, engine, runtime);
      const { request, env, server, design } = await service(t, runtime, module => {
        configure(module);
        if (engine) {
          module.statuses.push("archived");
          module.behavior.transitions.archived = [];
        }
      }, database, { reviewerIssuer });
      running = server;
      const fresh = await request("maker", "POST", "", { quantity: 1, cost: "12.00", evidence: "draft" });
      assert.equal(fresh.code, 201);
      const id = fresh.data.claimId;
      const patch = (who, input, permissions, type) => request(who, "PATCH", "/" + id + "/status", input, permissions, type);
      const read = async () => (await request("maker", "GET", "/" + id, undefined, ["claim:read"])).data;
      const history = () => audit(runtime, env, id, database);
      const outcomes = [];
      assert.equal((await patch("maker", { status: "submitted", version: 1 }, base)).code, 200);
      let version = 2;
      const input = status => ({ status, reason: "Case-" + version, version });
      const deny = async (who, status, permissions, codes = [403], fields = {}, type) => {
        const result = await patch(who, { ...input(status), ...fields }, permissions, type);
        assert.ok(codes.includes(result.code), "unexpected " + result.code + " for " + status + " at " + version);
        assert.equal((await read()).version, version);
        assert.equal((await history()).length, version);
      };
      const step = async (actor, status, decision, race = false) => {
        const before = await read();
        const command = input(status);
        const send = () => patch(actor, command, grants(decision));
        const results = await Promise.all(race ? [send(), send()] : [send()]);
        assert.equal(results.filter(r => r.code === 200).length, 1, decision + " got HTTP " + results.map(r => r.code));
        if (race) assert.ok(results.some(r => r.code === 409));
        const row = await read();
        assert.equal(row.version, ++version);
        assert.equal(row.status, status);
        const receipt = row.metadata.workflow.receipt;
        assert.equal(receipt.from, before.status);
        assert.equal(receipt.decision, decision);
        assert.equal(receipt.reference, command.reason);
        assert.equal(receipt.previousId, before.metadata.workflow.receipt.id);
        assert.notEqual(receipt.id, receipt.previousId);
        assert.equal(receipt.revision, version);
        outcomes.push(["CLAIM_STATUS_CHANGED", actor, command.reason]);
        return receipt;
      };
      await deny("maker", "returned", grants("reject"));
      await deny("reviewer", "returned", base);
      await deny("reviewer", "returned", [...base, "claims:*"]);
      await deny("reviewer", "returned", ["claims:reject", "claim:changeStatus", "workflow:human"]);
      await deny("reviewer", "returned", grants("reject"), [401, 403], {}, "service");
      await deny("reviewer", "returned", grants("reject"), [400, 409, 422], { version: undefined });
      await deny("reviewer", "returned", grants("reject"), [400, 422], { reason: "private text is not a reference" });
      const rejected = await step("reviewer", "returned", "reject", true);
      await deny("peer", "submitted", grants("resubmit"));
      const edited = await request("maker", "PATCH", "/" + id, { version, evidence: "corrected" });
      assert.equal(edited.code, 200);
      version++;
      await server.stop();
      await server.start(design, "restart", new AbortController().signal, []);
      assert.deepEqual((await read()).metadata.workflow.receipt, rejected);
      await deny("maker", "submitted", grants("resubmit"), [409], { version: version - 1 });
      await step("maker", "submitted", "resubmit");
      await deny("peer", "withdrawn", grants("withdraw"));
      await step("maker", "withdrawn", "withdraw");
      await step("maker", "submitted", "resubmit");
      await deny("maker", "cancelled", grants("cancel"));
      const cancelled = await step("reviewer", "cancelled", "cancel");
      const enteredAt = (await read()).metadata.workflow.enteredAt;
      await deny("reviewer", "submitted", grants("reopen"));
      await deny("maker", "submitted", grants("reopen"));
      assert.equal((await request("archiver", "PATCH", "/" + id + "/archive",
        { version, reason: "Archive-1" })).code, 200);
      version++;
      const blocked = await patch("supervisor", input("submitted"), grants("reopen"));
      assert.ok([400, 403, 404, 409, 422].includes(blocked.code), "An archived record cannot be reopened.");
      assert.equal((await history()).length, version);
      assert.equal((await request("restorer", "PATCH", "/" + id + "/restore",
        { version, reason: "Restore-1" })).code, 200);
      version++;
      assert.equal((await read()).status, "cancelled");
      assert.deepEqual((await read()).metadata.workflow.receipt, cancelled);
      assert.equal((await read()).metadata.workflow.enteredAt, enteredAt);
      await deny("reviewer", "submitted", grants("reopen"));
      await step("supervisor", "submitted", "reopen", true);
      const journal = await history();
      assert.equal(journal.length, version);
      for (const entry of outcomes)
        assert.deepEqual(journal.filter(e => e[2] === entry[2]), [entry], "Each decision must have one named audit.");
      const res = await fetch(server.origin() + "/openapi.json", { redirect: "error" });
      assert.equal(res.status, 200);
      const docs = await res.json();
      const status = docs.paths["/api/v1/claims/{claimId}/status"].patch.requestBody.content["application/json"].schema;
      const shape = status.$ref ? docs.components.schemas[status.$ref.split("/").at(-1)] : status;
      assert.ok(shape.properties.version && shape.properties.reason);
      assert.deepEqual(shape["x-kimepop-decisions"].map(d => d.decision).sort(),
        ["cancel", "reject", "reopen", "resubmit", "resubmit", "withdraw"]);
      assert.match(shape.description, /case reference/i);
      assert.ok(!JSON.stringify(shape).includes("reviewTask"));
    });
  }
}
