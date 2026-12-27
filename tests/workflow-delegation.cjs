// Service-qualified routing is independent from an IAM permission delegation.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { sample, generate, service } = require("./fixtures/workflow-service.cjs");
const fs = require("node:fs");
const path = require("node:path");

const configure = module => {
  const guard = module.behavior.workflowPolicy.guards[1];
  guard.reviewers = [{ permission: "review:legal", count: 1 }];
  guard.claimMinutes = 15;
  guard.delegateMinutes = 3;
  guard.withinMinutes = 10;
};
const base = ["claim:read", "claim:changeStatus", "claims:approve", "role:finance", "workflow:human"];
const legal = [...base, "review:legal"];
const assign = [...base, "workflow:assign"];
const time = minute => new Date(Date.UTC(2026, 11, 1, 9, minute)).toISOString();

test("Task delegation opts in on a bounded sequential reviewer claim in the GUI and Node.js CLI", async () => {
  const { validateBehavior } = await import("../gui/web/domain.mjs");
  const { modules: [claim] } = await sample("node");
  configure(claim);
  for (const runtime of ["node", "go"]) {
    const valid = module => validateBehavior(module, runtime + ":sqlite");
    valid(claim);
    for (const invalid of [0, -1, 16, null, 1.5, true, "1"]) {
      const draft = structuredClone(claim);
      draft.behavior.workflowPolicy.guards[1].delegateMinutes = invalid;
      assert.throws(() => valid(draft), /delegat/i);
    }
    const unassigned = structuredClone(claim);
    delete unassigned.behavior.workflowPolicy.guards[1].claimMinutes;
    assert.throws(() => valid(unassigned), /delegat/i);
  }
});

test("A delegation is bounded by the current vote and cannot outlive either claimant or the deadline", async () => {
  const { evaluateTransition } = await import("../templates/core/utils/workflow-policy.mjs");
  const guard = { from: "submitted", to: "approved", permission: "claims:approve", role: "finance",
    claimMinutes: 15, delegateMinutes: 3, withinMinutes: 10, escalation: "claims:late",
    reviewers: [{ permission: "review:legal", count: 1 }] };
  const evaluate = (actor, reviewAction, when, pending, grants = actor === "coordinator" ? assign : legal, g = guard) =>
    evaluateTransition({ guards: [g] }, {}, {
      from: "submitted", to: "approved", record: {}, actor, maker: "maker", editor: "maker", human: true,
      grants, now: time(when), enteredAt: time(0), reason: "Case." + (reviewAction || "vote"), reviewAction,
      pending,
    });
  const step = (...args) => {
    const result = evaluate(...args);
    assert.ok(result.allowed && result.pending, "Expected " + args[1] + ". " + result.message);
    return result.pending;
  };
  const denied = (...args) => assert.equal(evaluate(...args).allowed, false,
    "Ineligible " + args[0] + " performed " + (args[1] || "a vote"));
  const requested = step("owner", "request", 0);
  const held = step("coordinator", "assign", 1, requested);
  const candidate = step("peer", "request", 1, held);
  const original = structuredClone(candidate);
  denied("owner", "delegate", 2, held);
  denied("owner", "delegate", 2, candidate, legal, { ...guard, delegateMinutes: undefined });
  denied("peer", "delegate", 2, candidate);
  denied("other", "delegate", 2, candidate);
  denied("owner", "delegate", 2, candidate, [...legal, "workflow:assign"]);
  denied("owner", "delegate", 2, candidate, base);
  const proposal = step("owner", "delegate", 2, candidate);
  assert.deepEqual(candidate, original, "Routing must not mutate an earlier workflow state.");
  assert.deepEqual(proposal.claims.assignment, candidate.claims.assignment);
  assert.equal(proposal.claims.delegation.actor, "peer");
  assert.equal(proposal.claims.delegation.until, time(5));
  assert.equal(proposal.claims.delegation.approved, undefined);
  denied("peer", undefined, 2, proposal);
  denied("owner", "approveDelegation", 2, proposal, assign);
  denied("peer", "approveDelegation", 2, proposal, assign);
  denied("other", "approveDelegation", 2, proposal, legal);
  denied("coordinator", "reassign", 2, proposal);
  const withdrawn = step("owner", "reclaim", 2, proposal);
  assert.deepEqual(withdrawn.claims.assignment, held.claims.assignment);
  assert.equal(withdrawn.claims.delegation, undefined);
  denied("coordinator", "approveDelegation", 5, proposal);
  const active = step("coordinator", "approveDelegation", 4, proposal);
  assert.equal(active.claims.delegation.until, time(5));
  assert.equal(active.claims.delegation.approved, "Case.approveDelegation");
  denied("owner", undefined, 4, active);
  denied("peer", "delegate", 4, active);
  denied("peer", "reclaim", 4, active);
  denied("other", "request", 4, active);
  denied("peer", undefined, 4, active, base);
  denied("peer", undefined, 4, active, [...legal, "workflow:assign"]);
  assert.equal(evaluate("peer", undefined, 4, active).allowed, true);
  for (const resumed of [step("coordinator", "revokeDelegation", 4, active), step("owner", "reclaim", 4, active)]) {
    assert.deepEqual(resumed.claims.assignment, held.claims.assignment);
    assert.equal(resumed.claims.delegation, undefined);
    assert.ok(resumed.claims.lastDelegation?.reference.startsWith("Case."));
    denied("peer", undefined, 4, resumed);
    assert.equal(evaluate("owner", undefined, 4, resumed).allowed, true);
  }
  denied("peer", undefined, 5, active);
  assert.equal(evaluate("owner", undefined, 5, active).allowed, true);
  const capped = step("owner", "delegate", 9, candidate);
  assert.equal(capped.claims.delegation.until, time(10));
  denied("coordinator", "approveDelegation", 10, capped, [...assign, "claims:late"]);
  denied("owner", "delegate", 11, candidate, [...legal, "claims:late"]);
  for (const side of ["request", "assignment"]) {
    const shortened = structuredClone(candidate);
    shortened.claims[side].until = time(3);
    const proposed = step("owner", "delegate", 2, shortened);
    assert.equal(proposed.claims.delegation.until, time(3));
  }
});

const { audit, privateDatabase, engines, requested } = require("./fixtures/workflow-audit.cjs");

for (const runtime of ["node", "go"]) {
  const go = runtime === "go";
  const skip = process.env.KP_OPERATIONS_LIVE !== "1" || go && !process.env.KIMEPOP_GUI_TEST_GO;
  test(runtime + " delegated reviews require a compatible installed runtime and preserve custom hooks", { skip }, async t => {
    const { root, workspace, run, env } = await generate(t, runtime, configure);
    const module = () => workspace.read({ recordAccess: true }).design.modules.find(m => m.name === "claim");
    assert.equal(module().behavior.workflowPolicy.guards[1].delegateMinutes, 3);
    assert.ok(module().reviewGrants?.includes("workflow:assign"));
    const writer = go ? "internal/modules/claim/module_gen.go" : "src/modules/claim/_generated/schema.js";
    const marker = go ? "core.Module.ReviewerDelegation" : ".supportsReviewerDelegation";
    assert.ok(fs.readFileSync(path.join(root, writer), "utf8").includes(marker),
      "A deployed module needs a build or startup guard for an older review core");
    const hooks = path.join(root, go ? "internal/modules/claim/hooks.go" : "src/modules/claim/policies/claim.policy.js");
    fs.appendFileSync(hooks, "\n// preserve the local review policy\n");
    const custom = fs.readFileSync(hooks);
    const file = go ? "internal/application/reviewer_claims.go" : "src/core/utils/workflow-policy.mjs";
    const target = path.join(root, file);
    const current = fs.readFileSync(target, "utf8");
    // Simulate a copied generated module paired with a prior runtime.
    const withoutSupport = go ? current.replaceAll("ReviewerDelegation(", "OldReviewerDelegation(") :
      current.replace("export const supportsReviewerDelegation = true;", "export const supportsReviewerDelegation = false;");
    assert.ok(withoutSupport !== current);
    fs.writeFileSync(target, withoutSupport);
    const check = () => require("node:child_process").execFileSync(go ? "go" : process.execPath,
      go ? ["build", "./internal/modules/claim"] :
        ["-e", "require('./src/modules/claim/_generated/schema.js').applyClaimIndexes(new (require('mongoose').Schema)({}));"],
      { cwd: root, env: { ...env, GOFLAGS: "-p=1", GOPROXY: "off" }, stdio: "pipe" });
    assert.throws(check, e => (go ? /ReviewerDelegation.*undefined|undefined.*ReviewerDelegation/ :
      /upgrade.*review delegation/).test(String(e.stderr)), "older cores must refuse the generated module");
    const old = current.replaceAll("approveDelegation", "legacyRouting");
    assert.ok(old !== current);
    fs.writeFileSync(target, old);
    assert.equal(module().staleReviewPolicy, true, "an older writer cannot offer delegated votes");
    assert.equal(module().reviewGrants, undefined);
    const before = workspace.read();
    await assert.rejects(workspace.review(before.revision, before.design), /upgrade.*delegat/i);
    assert.throws(() => run("generate"), err => /upgrade.*delegat/i.test(String(err.stderr)));
    assert.equal(workspace.read().revision, before.revision);
    const upgrade = await workspace.review(before.revision, before.design, "upgrade");
    assert.ok(upgrade.files.some(f => f.path === file));
    assert.equal(workspace.read().revision, before.revision);
    workspace.apply(upgrade.id);
    assert.ok(fs.readFileSync(target, "utf8") === current);
    assert.ok(module().reviewGrants?.includes("workflow:assign"));
    run("generate");
    check();
    assert.deepEqual(fs.readFileSync(hooks), custom);
    const after = workspace.read();
    assert.equal((await workspace.review(after.revision, after.design)).files.length, 0);
  });
  for (const engine of requested ? [null, requested] : [null]) {
    const profile = engine ? runtime + " private " + engines[engine] : runtime;
    const title = " live reviewer delegation preserves versions, deadlines and exact audits across restart and a vote race";
    test(profile + title, { skip }, async t => {
      let running;
      // Stop the application before either private database or source cleanup.
      t.after(() => running?.stop());
      const database = await privateDatabase(t, engine, runtime);
      const { reviewerIssuer } = require("./fixtures/reviewer-issuer.cjs");
      // Create valid sessions with one disposable authority. Keep its tenant
      // and purpose settings independent of the service's fixed audience.
      let authority;
      const { request, env, server, design } = await service(t, runtime, configure, database, {
        reviewerIssuer: async (fixture, settings) => {
          authority = { ...settings };
          const issue = await reviewerIssuer(fixture, authority);
          Object.assign(settings, authority);
          return issue;
        },
      });
      running = server;
      const docs = await fetch(server.origin() + "/openapi.json", { redirect: "error" });
      assert.equal(docs.status, 200);
      const spec = await docs.json();
      const status = spec.paths["/api/v1/claims/{claimId}/status"].patch.requestBody.content["application/json"].schema;
      const options = (status.$ref ? spec.components.schemas[status.$ref.split("/").at(-1)] : status).oneOf;
      const route = options.find(o => o.properties?.reviewTask);
      assert.deepEqual(route.properties.reviewTask.properties.action.enum.sort(), [
        "approveDelegation", "assign", "decline", "delegate", "reassign", "reclaim", "release", "request", "revokeDelegation",
      ]);
      assert.equal(route.properties.reviewTask.additionalProperties, false);
      const created = await request("maker", "POST", "", {
        quantity: 1, cost: "10.01", verified: true, evidence: "fixture", signedRef: "fixture",
      });
      assert.equal(created.code, 201);
      const id = created.data.claimId;
      const read = async () => {
        const r = await request("observer", "GET", "/" + id, undefined, ["claim:read"]);
        assert.equal(r.code, 200);
        return r.data;
      };
      const patch = (actor, grants, body, type) => request(actor, "PATCH", "/" + id + "/status", body, grants, type);
      const history = () => audit(runtime, env, id, database);
      const submitted = await patch("maker", base, { status: "submitted", version: 1 });
      assert.equal(submitted.code, 200);
      let version = 2;
      const expected = [];
      const body = action => ({
        ...(action === "vote" ? { status: "approved" } : { reviewTask: { action, to: "approved" } }),
        version, reason: "Ref." + version,
      });
      const allow = async (who, grants, action, event) => {
        const input = body(action);
        const result = await patch(who, grants, input);
        assert.equal(result.code, 200, action + " at version " + version + " got HTTP " + result.code);
        expected.push(["CLAIM_REVIEW_" + event, who, input.reason]);
        assert.equal(result.data.version, ++version);
        assert.equal(result.data.status, "submitted");
        assert.equal(result.data.metadata.workflow.enteredAt, submitted.data.metadata.workflow.enteredAt);
        const { claims, votes } = result.data.metadata.workflow.pending;
        assert.equal(votes.length, 0);
        return claims;
      };
      const deny = async (who, grants, action, codes = [403], type) => {
        const result = await patch(who, grants, typeof action === "string" ? body(action) : action, type);
        assert.ok(codes.includes(result.code), "denied operation at " + version + " got HTTP " + result.code);
        assert.ok(!result.data);
        assert.equal((await read()).version, version);
        assert.equal((await history()).length, version);
      };
      const denyOtherScope = async (who, grants, action) => {
        for (const key of ["TENANT_ID", "SERVICE_PURPOSE"]) {
          authority[key] = "other";
          let response;
          try { response = await patch(who, grants, body(action)); }
          finally { authority[key] = env[key]; }
          assert.ok([401, 403].includes(response.code), key + " scope was not enforced for " + action);
          assert.ok(!response.data);
          assert.equal((await read()).version, version);
          assert.equal((await history()).length, version);
        }
      };
      await allow("holder", legal, "request", "REQUESTED");
      const { assignment } = await allow("router", assign, "assign", "ASSIGNED");
      await allow("peer", legal, "request", "REQUESTED");
      await deny("holder", legal, { ...body("delegate"), reviewTask: { action: "delegate", to: "approved", actor: "peer" } },
        [400, 422]);
      await deny("holder", legal, { ...body("delegate"), version: version - 1 }, [409]);
      await deny("peer", legal, "delegate");
      await deny("maker", legal, "delegate");
      for (const missing of legal)
        await deny("holder", legal.filter(g => g !== missing), "delegate");
      await deny("holder", legal, "delegate", [403], "service");
      await denyOtherScope("holder", legal, "delegate");
      const offered = await allow("holder", legal, "delegate", "DELEGATION_REQUESTED");
      assert.deepEqual(offered.assignment, assignment);
      await deny("holder", assign, "approveDelegation");
      await deny("peer", assign, "approveDelegation");
      await deny("maker", assign, "approveDelegation");
      await deny("other", legal, "approveDelegation");
      await denyOtherScope("router", assign, "approveDelegation");
      await deny("peer", legal, "vote");
      await deny("router", assign, "reassign", [409]);
      const withdrawn = await allow("holder", legal, "reclaim", "RECLAIMED");
      assert.deepEqual(withdrawn.assignment, assignment);
      assert.equal(withdrawn.delegation, undefined);
      assert.equal(withdrawn.lastDelegation.action, "reclaim");
      async function offer() {
        await allow("peer", legal, "request", "REQUESTED");
        const request = await allow("holder", legal, "delegate", "DELEGATION_REQUESTED");
        const active = await allow("router", assign, "approveDelegation", "DELEGATED");
        assert.deepEqual(active.assignment, assignment);
        assert.equal(active.delegation.until, request.delegation.until);
        assert.equal(active.delegation.approved, "Ref." + (version - 1));
        return active;
      }
      const active = await offer();
      await server.stop();
      await server.start(design, "test", new AbortController().signal, []);
      const reloaded = await read();
      assert.equal(reloaded.version, version);
      assert.equal(reloaded.metadata.workflow.enteredAt, submitted.data.metadata.workflow.enteredAt);
      assert.deepEqual(reloaded.metadata.workflow.pending.claims, active);
      await deny("holder", legal, "vote");
      await deny("peer", base, "vote");
      await denyOtherScope("peer", legal, "vote");
      await deny("peer", legal, "delegate");
      await deny("peer", assign, "revokeDelegation");
      await deny("other", legal, "request", [409]);
      const revoked = await allow("router", assign, "revokeDelegation", "DELEGATION_REVOKED");
      assert.deepEqual(revoked.assignment, assignment);
      assert.equal(revoked.lastDelegation.action, "revokeDelegation");
      await deny("peer", legal, "vote");
      await offer();
      const raced = await Promise.all([patch("holder", legal, body("reclaim")), patch("peer", legal, body("vote"))]);
      assert.deepEqual(raced.map(r => r.code).sort(), [200, 409]);
      if (raced[0].code === 200) {
        expected.push(["CLAIM_REVIEW_RECLAIMED", "holder", "Ref." + version++]);
        await deny("peer", legal, "vote");
        assert.equal((await patch("holder", legal, body("vote"))).code, 200);
      }
      const completed = await read();
      assert.equal(completed.version, ++version);
      assert.equal(completed.status, "approved");
      assert.equal(completed.metadata.workflow.pending, undefined);
      const entries = await history();
      assert.equal(entries.length, version);
      assert.deepEqual(entries.filter(e => e[0].startsWith("CLAIM_REVIEW_")).sort(), expected.sort());
      assert.ok(entries.some(([event, actor]) => event === "CLAIM_STATUS_CHANGED" && actor ===
        (raced[0].code === 200 ? "holder" : "peer")));
    });
  }
}
