const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { DatabaseSync } = require("node:sqlite");
const { sample, generate, service } = require("./fixtures/workflow-service.cjs");
const { evaluateTransition } = require("../templates/core/utils/workflow-policy.mjs");

const extra = "claims:highValue";
const gate = { unlessRule: "ordinary", extraPermission: extra };
const exposed = m => [...(m.reviewGrants || []), ...(m.escalationGrants || [])];
const stale = m => m.staleReviewPolicy === true || m.staleDeadlinePolicy === true;
const staleAdmin = async workspace => (await workspace.console.handle("admin", {
  action: "describe", revision: workspace.read().revision,
})).reviewSetup?.stale || [];
const matches = guard => ({ unlessRule:guard.unlessRule, extraPermission:guard.extraPermission });
const predicate = { id: "ordinary", condition: { field: "amount", op: "lt", value: "100.00" } };
const setGuard = (m) => {
  m.fields.push({ name: "amount", type: "decimal", arg: "18,2", required: false, array: false });
  m.behavior.workflowPolicy.rules.push(structuredClone(predicate));
  Object.assign(m.behavior.workflowPolicy.guards[1], gate);
};

const setRelated = (m) => {
  m.fields.push({ name: "prior", type: "ref", arg: "claim", array: false, required: false });
  const policy = m.behavior.workflowPolicy;
  policy.rules.push({
    id: gate.unlessRule,
    condition: { any: [
      { field: "@related.prior.status", op: "absent" },
      { field: "@related.prior.status", op: "eq", value: "submitted" },
    ] },
  });
  Object.assign(policy.guards[0], gate);
};

test("linked grant checks target just the condition in use, without forcing unrelated runtime upgrades", () => {
  const { usesConditionalRelated, supportsConditionalPermission } = require("../utils/reviewProtection");
  const model = { fields: [], behavior: { workflowPolicy: { guards: [{}], rules: [] } } };
  setRelated(model);
  const policy = model.behavior.workflowPolicy;
  assert.equal(usesConditionalRelated(policy), true);
  policy.rules.push({ id: "local", condition: { field: "quantity", op: "gte", value: "1" } });
  policy.guards[0].unlessRule = "local";
  assert.equal(usesConditionalRelated(policy), false);
  const read = relative => fs.readFileSync(path.resolve(__dirname, "../templates/core", relative), "utf8")
    .replace("supportsConditionalRelated: true", "supportsConditionalRelated: false");
  assert.equal(supportsConditionalPermission(read), true);
  assert.equal(supportsConditionalPermission(read, true), false);
});

test("a transition keeps the public condition and named grant in command generation and in the IAM catalogue", async () => {
  const { validateBehavior, consumerReviewGrants, reviewerGrants } = await import("../gui/web/domain.mjs");
  const { commands, plan } = await import("../gui/web/design.mjs");
  for (const runtime of ["go", "node"]) {
    const design = await sample(runtime);
    const m = design.modules[0];
    setGuard(m);
    const check = mod => validateBehavior(mod, runtime + ":sqlite");
    assert.doesNotThrow(() => check(m));
    const policy = m.behavior.workflowPolicy;
    assert.ok(reviewerGrants(policy).includes(extra));
    assert.ok(consumerReviewGrants(policy).includes(extra));
    const command = commands(plan(design)).find(v => v.includes("--module-options"));
    const saved = JSON.parse(command[command.indexOf("--module-options") + 1]).workflowPolicy;
    assert.deepEqual(matches(saved.guards[1]), gate);
    for (const invalid of [
      {unlessRule:null, extraPermission:null}, {unlessRule:"",extraPermission:""},
      {unlessRule:"unavailable"}, {unlessRule:"positive"}, {unlessRule:"eligible"},
      ...["*", "claims:*", "iam:read", "user:read", "workflow:assign", "role:finance",
        "claims:approve", "session:token", "Console:read", "system:jobs"].map(extraPermission => ({extraPermission})),
    ]) {
      const damaged = structuredClone(m);
      Object.assign(damaged.behavior.workflowPolicy.guards[1], invalid);
      assert.throws(() => check(damaged), /conditional permission/i);
    }
    const blocked = structuredClone(m);
    blocked.lockedIndexes = ["amount"];
    assert.throws(() => check(blocked));
    const legacy = structuredClone(m);
    delete legacy.behavior.workflowPolicy.guards[1].unlessRule;
    delete legacy.behavior.workflowPolicy.guards[1].extraPermission;
    assert.doesNotThrow(() => check(legacy));
    assert.ok(!reviewerGrants(legacy.behavior.workflowPolicy).includes(extra));
    const expiry = await sample(runtime);
    const timed = expiry.modules[0];
    require("./fixtures/expiry-gateway.cjs").setup(timed);
    plan(expiry);
    timed.behavior.workflowPolicy.rules = [
      { id: gate.unlessRule, condition: { field:"quantity", op:"lte", value:"5" } },
    ];
    Object.assign(timed.behavior.workflowPolicy.guards[0], gate);
    assert.throws(() => plan(expiry), /expiry/i);
  }
});

test("conditional grant checks can only narrow an existing transition", () => {
  const input = {
    from: "submitted", to: "approved", actor: "reviewer",
    now: "2026-01-01T00:00:00Z", enteredAt: "2026-01-01T00:00:00Z",
  };
  const policy = {
    version: 1, rules: [predicate],
    guards: [{from:input.from,to:input.to,permission:"claims:approve",...gate}],
  };
  const attempt = (amount, grants, selected = policy) =>
    evaluateTransition(selected, { amount: "decimal" }, { ...input, record:{amount}, grants });
  const base = ["claims:approve"];
  const full = [...base, extra];
  assert.ok(attempt("99.99", base).allowed);
  assert.ok(attempt("100.00", full).allowed);
  assert.equal(attempt("100.00", base).allowed, false);
  assert.equal(attempt("100.01", [...base,"*","claims:*"]).allowed, false);
  assert.equal(attempt("100.01", [extra]).allowed, false);
  assert.equal(attempt("0.00", [extra]).allowed, false);
  for (const value of [null, undefined, "unavailable"]) {
    const denied = attempt(value, base);
    assert.equal(denied.allowed, false);
    assert.equal(denied.code, "access");
  }
  assert.equal(attempt("0", base, { ...policy, rules: [] }).allowed, false);
  assert.equal(attempt("0", base, { ...policy, rules: [{ ...predicate, start: "2030-01-01" }] }).allowed, false);
});

for (const runtime of ["go", "node"]) {
  const go = runtime === "go";
  const skip = process.env.KP_OPERATIONS_LIVE !== "1" || (go && !process.env.KIMEPOP_GUI_TEST_GO);
  test(runtime + " conditional grant is an IAM choice and is never assigned to a seeded role",
    { skip, timeout: 240000 }, async t => {
      const { root, workspace, run } = await generate(t, runtime, setGuard);
      t.after(() => workspace.console.close());
      const transfer = workspace.issuer(workspace.read().revision);
      assert.equal(transfer.permissions.has(extra), true);
      assert.equal(transfer.permissions.has("workflow:assign"), false);
      run("add-iam");
      run("generate");
      const installed = workspace.read({ recordAccess: true }).design;
      const directory = require("../gui/admin").catalogue(fs.realpathSync(root), installed, "/api/v1");
      assert.ok(directory.iam);
      assert.ok(directory.grants.includes(extra));
      assert.equal(directory.routes.some(route => route.permission === extra), false);
      const roles = path.join(root, go ? "internal" : "src", "modules", "roles", "seed", "roles.json");
      const seeds = JSON.parse(fs.readFileSync(roles, "utf8"));
      assert.ok(seeds.length > 0);
      assert.equal(seeds.some(role => role.permissions.includes(extra)), false);
    });

  test(runtime + " direct CLI rejects incomplete conditional guards before writing a valid local module",
    { skip, timeout: 240000 }, async t => {
    const api = await generate(t, runtime);
    t.after(() => api.workspace.console.close());
    const review = extraGate => {
      const guard = { from:"draft", to:"posted", reason:true, ...extraGate };
      const workflowPolicy = { version:1, rules:[predicate], guards:[guard] };
      api.run("m", "invoice", "--fields", "amount:decimal(18,2)", "--statuses", "draft,posted",
        "--module-options", JSON.stringify({transitions:{draft:["posted"],posted:[]}, workflowPolicy}));
    };
    const revision = api.workspace.read().revision;
    for (const invalid of [{unlessRule:null,extraPermission:null}, {unlessRule:"",extraPermission:""},
      { unlessRule:"ordinary" }, { extraPermission:extra }, { ...gate, extraPermission:"iam:create" },
      { ...gate, unlessRule:"missing" }, { ...gate, extraPermission:"claims:*" }]) {
      assert.throws(() => review(invalid));
      assert.equal(api.workspace.read().revision, revision);
    }
    review(gate);
    const m = api.workspace.read().design.modules.find(mod => mod.name === "invoice");
    assert.deepEqual(matches(m.behavior.workflowPolicy.guards[0]), gate);
  });

  test(runtime + " permission rule reads the current status of an authorized local relation",
    { skip, timeout: 240000 }, async t => {
    let authority;
    const { request, grant, workspace, env } = await require("./fixtures/related-rules.cjs")(t, runtime, setRelated, {
      async reviewerIssuer(fixture, settings) {
        authority = { ...settings };
        const issue = await require("./fixtures/reviewer-issuer.cjs").reviewerIssuer(fixture, authority);
        Object.assign(settings, authority);
        return issue;
      },
    });
    t.after(() => workspace.console.close());
    const make = async prior => {
      const result = await request("maker", "POST", "", { quantity:2, cost:"17.00", evidence:"present", prior });
      assert.equal(result.code, 201);
      return result.data.claimId;
    };
    const submit = (id, permissions) =>
      request("maker", "PATCH", "/" + id + "/status", { status: "submitted", version: 1 }, permissions);
    const read = async id => (await request("reader", "GET", "/" + id)).data;
    const parent = await make();
    const waiting = await make(parent), exception = await make(parent);
    const previous = await read(waiting);
    assert.equal((await submit(waiting, grant)).code, 403, "A draft parent requires the additional permission");
    assert.deepEqual(await read(waiting), previous);
    assert.equal((await submit(exception, [...grant, extra])).code, 200);
    assert.equal((await submit(parent, grant)).code, 200);
    assert.equal((await submit(waiting, ["claim:changeStatus",extra])).code, 403, "The grant cannot replace target access");
    authority.TENANT_ID = "other";
    try {
      assert.ok([401, 403].includes((await submit(waiting, [...grant, extra])).code), "The grant cannot change tenant scope");
    } finally {
      authority.TENANT_ID = env.TENANT_ID;
    }
    assert.deepEqual(await read(waiting), previous);
    const accepted = await submit(waiting, grant);
    assert.equal(accepted.code, 200, "A submitted parent meets the standard rule");
    assert.equal(accepted.data.version, 2);
    assert.doesNotMatch(JSON.stringify(accepted.data), /@related/);
  });

  test(runtime + " conditional permission enforces the current amount with no side effects on denied writes",
    { skip, timeout: 320000 }, async t => {
    const api = await service(t, runtime, setGuard);
    t.after(() => api.workspace.console.close());
    const first = await api.workspace.read({ recordAccess: true });
    assert.ok(exposed(first.design.modules[0]).includes(extra));
    const db = new DatabaseSync(api.env.DATABASE_URL, { readOnly: true });
    t.after(() => db.close());
    const audit = db.prepare(go
      ? "SELECT count(*) AS n FROM kp_audit WHERE id=?"
      : "SELECT count(*) AS n FROM kp_documents WHERE json_extract(payload,'$.entityId')=?");
    const make = async amount => {
      const created = await api.request("maker", "POST", "", {
        amount, quantity: 4, cost: "50.00", evidence:"reviewed", signedRef:"present", verified: true,
      });
      assert.equal(created.code, 201);
      const id = created.data.claimId;
      const submitted = await api.request("maker","PATCH","/" + id + "/status",{ status:"submitted" });
      assert.equal(submitted.code, 200);
      assert.equal(submitted.data.version, 2);
      assert.equal(audit.get(id).n, 2);
      return id;
    };
    const lower = await make("99.99"), exact = await make("100.00"), missing = await make();
    const base = api.grant;
    const full = [...base, extra];
    const approve = (id, grants, actor = "reviewer") => api.request(actor,"PATCH","/" + id + "/status",
      { status:"approved", version:2, reason:"reviewed" }, grants);
    const read = async id => (await api.request("reader","GET","/" + id)).data;
    const denied = async (id, grants, actor) => {
      const previous = await read(id);
      assert.equal((await approve(id, grants, actor)).code, 403);
      const confirmed = await read(id);
      assert.deepEqual(confirmed, previous, "No changed amount, vote, status or revision on denial");
      assert.equal(confirmed.version, 2);
      assert.equal(confirmed.status, "submitted");
      assert.equal(audit.get(id).n, 2);
    };
    await denied(lower, full.filter(g => g !== "claims:approve"));
    assert.equal((await approve(lower, base)).code, 200);
    await denied(exact, base);
    await denied(exact, [...base, "claims:*", "*"]);
    await denied(exact, full.filter(g => g !== "role:finance"));
    await denied(exact, full.filter(g => g !== "claim:*"));
    await denied(exact, full, "maker");
    await denied(missing, base);
    await api.server.stop();
    await api.server.start(api.workspace.read().design, "restart", new AbortController().signal, []);
    await denied(exact, base);
    await denied(missing, base);
    assert.equal((await approve(exact, full)).code, 200);
    for (const id of [lower, exact]) {
      const row = await read(id);
      assert.equal(row.status, "approved");
      assert.equal(row.version, 3);
      assert.equal(audit.get(id).n, 3);
    }
  });

  test(runtime + " conditional guard requires a current writer and a reviewed upgrade keeps authored hooks",
    { skip, timeout: 300000 }, async t => {
    const { run, root, workspace } = await generate(t, runtime, setGuard);
    t.after(() => workspace.console.close());
    const project = () => workspace.read({ recordAccess: true }).design.modules.find(m => m.name === "claim");
    const hook = path.join(root, go ? "internal/modules/claim/hooks.go" : "src/modules/claim/policies/claim.policy.js");
    fs.appendFileSync(hook, "\n// Keep this local decision.\n");
    const authored = fs.readFileSync(hook);
    const file = path.join(root, go ? "internal/application/workflow_policy.go" : "src/core/utils/workflow-policy.mjs");
    const current = fs.readFileSync(file, "utf8");
    const previous = current.replaceAll(go ? "permit(g.ExtraPermission)" : "supportsConditionalPermission", "previousGuard");
    assert.notEqual(previous, current);
    fs.writeFileSync(file, previous);
    assert.equal(stale(project()), true);
    assert.equal(exposed(project()).length, 0);
    assert.deepEqual(await staleAdmin(workspace), ["claim"], "The pending upgrade is visible to administration");
    const before = workspace.read();
    assert.throws(() => workspace.issuer(before.revision), /upgrade.*regenerate/i);
    await assert.rejects(workspace.review(before.revision, before.design), /upgrade.*conditional permission/i);
    assert.throws(() => run("generate"), e => /upgrade.*conditional permission/i.test(String(e.stderr)));
    assert.throws(() => run("m", "note", "--fields", "title:string!"),
      e => /upgrade.*conditional permission/i.test(String(e.stderr)));
    assert.equal(workspace.read().revision, before.revision);
    const preview = await workspace.review(before.revision, before.design, "upgrade");
    assert.equal(fs.readFileSync(file, "utf8"), previous);
    assert.ok(preview.files.some(x => x.path === path.relative(root, file)));
    workspace.apply(preview.id);
    run("generate");
    assert.equal(fs.readFileSync(file, "utf8"), current);
    assert.deepEqual(fs.readFileSync(hook), authored);
    assert.ok(exposed(project()).includes(extra));
    const after = workspace.read();
    assert.deepEqual(await staleAdmin(workspace), []);
    const version = after.design.modules[0].behavior.workflowPolicy.version;
    after.design.modules[0].behavior.workflowPolicy.rules.at(-1).condition.value = "150.00";
    await assert.rejects(workspace.review(after.revision, after.design), /version/i);
    assert.equal(workspace.read().revision, after.revision);
    after.design.modules[0].behavior.workflowPolicy.version = version + 1;
    const approved = await workspace.review(after.revision, after.design);
    assert.equal(workspace.read().revision, after.revision);
    workspace.apply(approved.id);
    const final = workspace.read().design.modules[0].behavior.workflowPolicy;
    assert.deepEqual(matches(final.guards[1]), gate);
    assert.equal(final.rules.at(-1).condition.value, "150.00");
    assert.deepEqual(fs.readFileSync(hook), authored);
  });
}

test("node recognizes a writer that can evaluate local permission rules but cannot read their linked facts",
  { skip: process.env.KP_OPERATIONS_LIVE !== "1", timeout: 240000 }, async t => {
    const { root, run, workspace, env } = await generate(t, "node", setRelated);
    const loadGeneratedModel = () => spawnSync(process.execPath, ["-e", `
      const { Schema } = require("mongoose");
      const model = require("./src/modules/claim/_generated/schema");
      model.applyClaimIndexes(new Schema(model.claimFields, model.claimSchemaOptions));
    `], { cwd: root, env, encoding: "utf8", stdio: "pipe", timeout: 60000 });
    t.after(() => workspace.console.close());
    const project = () => workspace.read({ recordAccess: true }).design.modules.find(m => m.name === "claim");
    const file = path.join(root, "src/core/utils/workflow.js");
    const hook = path.join(root, "src/modules/claim/policies/claim.policy.js");
    fs.appendFileSync(hook, "\n// Local policy is preserved by the upgrade.\n");
    const authored = fs.readFileSync(hook);
    const current = fs.readFileSync(file, "utf8");
    const previous = current.replace("supportsConditionalRelated: true", "supportsConditionalRelated: false");
    fs.writeFileSync(file, previous);
    assert.equal(stale(project()), true, "Do not expose a stale permission to IAM");
    assert.deepEqual(exposed(project()), []);
    assert.deepEqual(await staleAdmin(workspace), ["claim"], "An old related writer cannot approve status changes");
    const blocked = loadGeneratedModel();
    assert.notEqual(blocked.status, 0);
    assert.ok(/upgrade.*conditional permission/i.test(blocked.stderr));
    const before = workspace.read();
    assert.throws(() => workspace.issuer(before.revision), /upgrade.*regenerate/i);
    await assert.rejects(workspace.review(before.revision, before.design), /upgrade.*conditional permission/i);
    assert.throws(() => run("generate"), e => /upgrade.*conditional permission/i.test(String(e.stderr)));
    assert.throws(() => run("m", "note", "--fields", "body:string!"),
      e => /upgrade.*conditional permission/i.test(String(e.stderr)));
    assert.equal(workspace.read().revision, before.revision);
    const review = await workspace.review(before.revision, before.design, "upgrade");
    assert.equal(fs.readFileSync(file, "utf8"), previous);
    assert.ok(review.files.some(change => change.path === path.relative(root, file)));
    workspace.apply(review.id);
    run("generate");
    assert.equal(fs.readFileSync(file, "utf8"), current);
    assert.deepEqual(fs.readFileSync(hook), authored);
    assert.ok(exposed(project()).includes(extra));
    assert.deepEqual(await staleAdmin(workspace), []);
    assert.equal(loadGeneratedModel().status, 0);
  });
