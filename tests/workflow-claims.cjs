// Local service acceptance. Only the generated claim fixture and its own
// disposable SQLite database participate. No operator accounts are used.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { randomBytes, randomUUID } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { service, sample, generate } = require("./fixtures/workflow-service.cjs");

function qualified(mod) {
  const guard = mod.behavior.workflowPolicy.guards[1];
  guard.reviewers = [
    { permission: "review:legal", count: 1 },
    { permission: "review:audit", count: 1 },
  ];
  guard.claimMinutes = 30;
}

test("Claim deadlines use the original request instant, even when the coordinator acts late", async () => {
  const { evaluateTransition } = await import("../templates/core/utils/workflow-policy.mjs");
  const policy = { guards: [{ from: "ready", to: "done", claimMinutes: 1, reviewers: [{ permission: "legal:sign", count: 1 }] }] };
  const evaluate = (actor, reviewAction, minute, second, pending) => evaluateTransition(policy, {}, {
    from: "ready", to: "done", record: {}, actor, maker: "maker", editor: "maker", human: true,
    grants: [actor === "coordinator" ? "workflow:assign" : "legal:sign"],
    now: new Date(Date.UTC(2026, 11, 1, 9, minute, second)).toISOString(),
    reason: "Case.634", reviewAction, pending,
  });
  const request = evaluate("person", "request", 0, 0);
  assert.ok(request.allowed && request.pending, "request must leave a pending decision");
  const pending = structuredClone(request.pending);
  const assignment = evaluate("coordinator", "assign", 0, 59, request.pending);
  assert.ok(assignment.allowed && assignment.pending);
  assert.deepEqual(request.pending, pending, "the interpreter cannot overwrite earlier history");
  assert.ok(!evaluate("coordinator", "assign", 1, 0, request.pending).allowed);
  assert.ok(!evaluate("person", undefined, 1, 0, assignment.pending).allowed);
  const renew = evaluate("person", "request", 1, 0, assignment.pending);
  const fresh = evaluate("coordinator", "assign", 1, 1, renew.pending);
  assert.ok(fresh.allowed && fresh.pending);
  const vote = evaluate("person", undefined, 1, 2, fresh.pending);
  assert.ok(vote.allowed && !vote.pending);
});

test("Reviewer claims require a bounded, sequential status route with visible records", async () => {
  const { validateBehavior } = await import("../gui/web/domain.mjs");
  const { modules: [claim] } = await sample("node");
  qualified(claim);
  for (const runtime of ["go", "node"]) {
    const validate = (m) => validateBehavior(m, runtime + ":sqlite");
    validate(claim);
    for (const override of [
      { claimMinutes: 0 }, { claimMinutes: 1441 }, { claimMinutes: "60" }, { claimMinutes: null },
      { claimMinutes: 0.5 }, { reviewers: undefined }, { parallel: true },
      { permission: "workflow:assign" }, { reviewers: [{ permission: "workflow:assign", count: 1 }] },
      { permission: "role:update" }, { reviewers: [{ permission: "workflow:human", count: 1 }] },
      { role: "update" }, { role: "read" }, { role: "changeStatus" },
      { reviewers: [{ permission: "user:delegate", count: 1 }] },
    ]) {
      const draft = structuredClone(claim);
      Object.assign(draft.behavior.workflowPolicy.guards[1], override);
      assert.throws(() => validate(draft), /claim|reviewer/i);
    }
    const hidden = structuredClone(claim);
    hidden.behavior.actions = ["changeStatus", "create"];
    assert.throws(() => validate(hidden), /claim|reviewer/i);
    const original = structuredClone(claim);
    delete original.behavior.workflowPolicy.guards[1].claimMinutes;
    original.behavior.workflowPolicy.guards[1].parallel = true;
    validate(original);
  }
});

function audit(runtime, env, id) {
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(env.DATABASE_URL, { readOnly: true });
  try {
    const sql = runtime === "go" ? "SELECT event FROM kp_audit WHERE id=?"
      : "SELECT payload AS event FROM kp_documents WHERE json_extract(payload, '$.entityId')=?";
    return db.prepare(sql).all(id).map(({ event }) => {
      const entry = JSON.parse(event);
      return { action: entry.eventName || entry.action, actor: entry.actor?.userId, reason: entry.reason };
    });
  } finally {
    db.close();
  }
}

test("node enabling reviewer claims upgrades untouched handlers and preserves authored changes", {
  skip: process.env.KP_OPERATIONS_LIVE !== "1",
}, async t => {
  const { root, workspace, run } = await generate(t, "node");
  const controller = "src/modules/claim/controllers/changeClaimStatus.js";
  const file = path.join(root, controller);
  const stock = fs.readFileSync(file, "utf8");
  const edited = stock + "\n// retain the authored check\n";
  const before = workspace.read();
  const next = structuredClone(before.design);
  qualified(next.modules[0]);
  next.modules[0].behavior.workflowPolicy.version = 2;
  fs.writeFileSync(file, edited);
  const revision = workspace.read().revision;
  await assert.rejects(workspace.review(revision, next), /authored.*changeClaimStatus\.js/i);
  assert.equal(workspace.read().revision, revision);
  fs.writeFileSync(file, stock);
  const proposal = await workspace.review(workspace.read().revision, next);
  assert.ok(proposal.files.some(f => f.path === controller));
  assert.ok(proposal.files.some(f => f.path === controller.replace("controllers", "use-cases")));
  assert.ok(!fs.readFileSync(file, "utf8").includes("reviewTask"));
  workspace.apply(proposal.id);
  assert.ok(fs.readFileSync(file, "utf8").includes("reviewTask"));
  fs.writeFileSync(file, edited);
  const manual = workspace.read().revision;
  assert.throws(() => run("generate"), e => /authored.*changeClaimStatus\.js/i.test(String(e.stderr)));
  assert.equal(workspace.read().revision, manual);
  assert.equal(fs.readFileSync(file, "utf8"), edited);
});

const general = ["claim:read", "claim:changeStatus", "workflow:human", "claims:approve", "role:finance"];
const legal = [...general, "review:legal"];
const finance = [...general, "review:audit"];
const assign = [...general, "workflow:assign"];
const task = (action, version, reason = "Case.47") => ({ reviewTask: { action, to: "approved" }, version, reason });
const vote = (version) => ({ status: "approved", reason: "Evidence verified", version });
const seed = { quantity: 1, cost: "10.01", verified: true, evidence: "example-proof", signedRef: "example-signature" };

async function checkStatusContract(server) {
  const response = await fetch(server.origin() + "/openapi.json", { redirect: "error" });
  assert.equal(response.status, 200);
  const doc = await response.json();
  const patch = doc.paths["/api/v1/claims/{claimId}/status"]?.patch;
  assert.ok(patch, "The generated service must document the actual approval endpoint");
  const schema = patch.requestBody.content["application/json"].schema;
  const contract = schema.$ref ? doc.components.schemas[schema.$ref.split("/").at(-1)] : schema;
  assert.equal(contract.oneOf?.length, 2, "Document voting and routing as separate, exclusive operations");
  const status = contract.oneOf.find(entry => entry.properties?.status);
  const route = contract.oneOf.find(entry => entry.properties?.reviewTask);
  for (const entry of [status, route]) {
    assert.equal(entry.additionalProperties, false);
    assert.equal(entry.properties.version.minimum, 1);
  }
  assert.ok(status.required.includes("status") && status.required.includes("version"));
  assert.deepEqual(route.required.sort(), ["reason", "reviewTask", "version"]);
  const task = route.properties.reviewTask;
  assert.equal(task.additionalProperties, false);
  assert.deepEqual(task.required.sort(), ["action", "to"]);
  assert.deepEqual(Object.keys(task.properties).sort(), ["action", "to"]);
  assert.deepEqual(task.properties.action.enum.sort(), ["assign", "decline", "reassign", "release", "request"]);
  assert.deepEqual(task.properties.to.enum, ["approved"]);
  assert.ok(new RegExp(route.properties.reason.pattern).test("Case.47"));
  assert.ok(!new RegExp(route.properties.reason.pattern).test("bad case"));
}

// Separate console sessions always keep the authority administrator and
// the business user independent, even when the generated service hosts both.
async function iamReview(t, runtime, embedded = false) {
  const issuer = embedded ? runtime : runtime === "go" ? "node" : "go";
  const cwd = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "kp-claims-linked-"));
  const cleanup = [];
  t.after(async () => {
    try {
      for (const close of cleanup.reverse()) await close();
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });
  const spec = await sample(runtime);
  qualified(spec.modules[0]);
  const guard = spec.modules[0].behavior.workflowPolicy.guards[1];
  if (!embedded) {
    delete guard.role;
    guard.delegateMinutes = 12;
  }
  guard.reviewers.pop();
  const { plan } = await import("../gui/web/design.mjs");
  const input = plan({ ...spec, ...(embedded ? { iam: "embedded" } :
    { iam: "standalone", iamRuntime: issuer, iamDatabase: "sqlite" }) });
  const zip = await require("../gui/generate")(input, AbortSignal.timeout(120000));
  for (const [name, bytes] of Object.entries(require("fflate").unzipSync(zip))) {
    const file = path.resolve(cwd, name);
    assert.ok(file.startsWith(path.join(cwd, spec.name) + path.sep));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes, { mode: 0o600 });
  }
  const shared = {
    ...require("../scripts/verify-gui.cjs").testEnvironment(process.env, cwd),
    AUTH_MODE: "jwt", JWT_SECRET: randomBytes(48).toString("hex"),
    JWT_ISSUER: "urn:fixture:issuer", JWT_AUDIENCE: "urn:fixture:claims", TENANT_ID: "local",
    SERVICE_PURPOSE: "claims", DB_DRIVER: "sqlite", NODE_ENV: "test", APP_ENV: "development", LOG_LEVEL: "silent",
  };
  const consoleSession = (context, server) => {
    const handler = require("../gui/admin")({ ...context, origin: server.origin, bindIssuer: server.bindIssuer });
    cleanup.push(() => handler.close());
    const act = (action, data) => handler({
      action, id: randomUUID(), revision: context.read().revision, confirmed: true, ...data,
    });
    const call = async (route, body, expected = 200, params) => {
      const result = await act("call", { route, body, params });
      assert.ok([expected].flat().includes(result.status), route + " returned HTTP " + result.status);
      return result.body.data;
    };
    return { act, call };
  };
  const endpoint = (name, engine) => {
    const root = embedded ? path.join(cwd, spec.name) : path.join(cwd, spec.name, "services", name);
    const env = { ...shared, DATABASE_URL: path.join(cwd, name + ".db") };
    if (name === "identity")
      env.KIMEPOP_ACCOUNT_POLICY = JSON.stringify({ sessionLimit: 10 });
    const cli = engine === "go" ? [process.env.KIMEPOP_GUI_TEST_GO] : [process.execPath, require.resolve("../bin/cli")];
    const project = require("../gui/project")(root, cli);
    cleanup.push(() => project.console.close());
    const stateDir = path.join(cwd, name + "-state");
    fs.mkdirSync(stateDir);
    const context = { read: project.read, stateDir, root, env: () => env };
    const server = require("../gui/operation-runtime").runtime(context, () => {}, () => {});
    cleanup.push(() => server.stop());
    const execute = args => execFileSync(cli[0], [...cli.slice(1), ...args], { cwd: root, env, stdio: "pipe" });
    if (engine === "go") {
      execute(["migrate", "create", "initial"]);
      execute(["migrate", "apply"]);
    } else execFileSync(process.execPath, ["src/db.js", "migrate"], { cwd: root, env, stdio: "pipe" });
    return { ...consoleSession(context, server), context, server, root, env, start: () => {
      const projectState = project.read();
      return server.start(projectState.design, projectState.revision, new AbortController().signal, []);
    } };
  };
  const identity = endpoint("identity", issuer);
  const resource = embedded ? consoleSession(identity.context, identity.server) : endpoint(spec.name, runtime);
  const user = name => ({ email: name + "@example.test", password: randomBytes(24).toString("hex") });
  const owner = user("owner"), applicant = user("applicant"), coordinator = user("coordinator");
  assert.equal((await identity.act("seed", owner)).status, 201);
  await identity.start();
  assert.equal((await identity.act("login", owner)).status, 200);
  const expectedGrants = ["claims:approve", "workflow:human", ...(embedded ? ["role:finance"] : [])];
  const sharedGrants = ["claim:read", "claim:changeStatus", ...expectedGrants];
  let reviewerRole;
  for (const [name, account, grant] of [
    ["localreviewer", applicant, "review:legal"],
    ["localcoordinator", coordinator, "workflow:assign"],
  ]) {
    const role = await identity.call("POST /api/v1/roles", { name, permissions: [...sharedGrants, grant] }, 201);
    if (account === applicant) reviewerRole = role;
    await identity.call("POST /api/v1/users", { ...account, fullName: "Local " + name, roles: [name] }, 201);
  }
  if (!embedded) {
    await resource.start();
    const pathName = path.join(identity.root, ".kimepop/consumer-permissions.json");
    const approved = fs.readFileSync(pathName);
    const declared = JSON.parse(approved);
    assert.ok(["workflow:assign", "workflow:human", "review:legal"].every(p => declared.includes(p)));
    fs.writeFileSync(pathName, JSON.stringify(declared.filter(p => p !== "workflow:assign")));
    assert.equal((await resource.act("describe")).issuers.length, 0, "missing coordinator grant");
    fs.writeFileSync(pathName, approved);
  }
  const account = identity.env.KIMEPOP_ACCOUNT_POLICY;
  delete identity.env.KIMEPOP_ACCOUNT_POLICY;
  const disabled = await resource.act("describe");
  assert.equal(disabled.issuers.length, 0, "a static issuer cannot verify assigned votes");
  assert.equal(disabled.reviewSetup?.needsSession, true);
  identity.env.KIMEPOP_ACCOUNT_POLICY = account;
  if (!embedded) {
    const available = (await resource.act("describe")).issuers;
    assert.equal(available.length, 1);
    assert.equal((await resource.act("link", { issuer: available[0].id })).status, 200);
  }
  assert.equal((await resource.act("describe")).reviewSetup.needsSession, false);
  const login = async account => assert.equal((await resource.act("login", account)).status, 200);
  const logout = async () => assert.equal((await resource.act("logout")).status, 200);
  const scope = async () => {
    const { archiveScope } = await resource.act("describe");
    const visible = await resource.act("permitted-routes", { archiveScope, reviewModule: "claim" });
    assert.ok(Array.isArray(visible.reviewGrants), "signed-in review controls need explicit module grants");
    const other = await resource.act("permitted-routes", { archiveScope, reviewModule: "missing" });
    assert.ok(!other.reviewGrants?.length);
    assert.equal(other.reviewSubject, undefined);
    return visible.reviewGrants.sort();
  };
  await login(owner);
  assert.deepEqual(await scope(), [], "wildcards do not qualify a reviewer");
  const { claimId } = await resource.call("POST /api/v1/claims", seed, 201);
  const route = (await resource.act("describe")).routes.find(r => r.id.endsWith("/status") && r.module === "claim");
  assert.ok(route);
  const step = (body, code) => resource.call(route.id, body, code, { claimId });
  await step({ status: "submitted", version: 1 });
  await logout();
  await login(applicant);
  assert.deepEqual(await scope(), [...expectedGrants, "review:legal"].sort());
  await step(task("request", 2));
  await step(task("assign", 3), 403);
  await logout();
  await login(coordinator);
  assert.deepEqual(await scope(), [...expectedGrants, "workflow:assign"].sort());
  await step(task("assign", 3));
  await step(vote(4), 403);
  await logout();
  await login(applicant);
  // A slot is not a grant. The linked issuer constrains both the old session
  // and a fresh sign-in after a role change. Neither attempt may consume it.
  const setReviewer = async permissions => {
    reviewerRole = await identity.call("PATCH /api/v1/roles/{roleId}",
      { permissions, version: reviewerRole.version }, 200, { roleId: reviewerRole.roleId });
  };
  await setReviewer(sharedGrants);
  await step(vote(4), [401, 403]);
  await login(applicant);
  assert.deepEqual(await scope(), [...expectedGrants].sort());
  await step(vote(4), 403);
  await setReviewer([...sharedGrants, "review:legal"]);
  await login(applicant);
  const decision = await step(vote(4));
  assert.equal(decision.version, 5);
  assert.equal(decision.status, "approved");
  if (!embedded) {
    // The holder and applicant have separate roles. Withdrawing the
    // applicant's business grant cannot strand or transfer the original vote.
    const peer = user("candidate");
    const role = await identity.call("POST /api/v1/roles",
      { name: "standby", permissions: [...sharedGrants, "review:legal"] }, 201);
    await identity.call("POST /api/v1/users", { ...peer, fullName: "Local standby", roles: ["standby"] }, 201);
    const switchTo = async account => {
      await logout();
      await login(account);
    };
    await switchTo(owner);
    const fresh = await resource.call("POST /api/v1/claims", seed, 201);
    const act = (body, code) => resource.call(route.id, body, code, { claimId: fresh.claimId });
    await act({ status: "submitted", version: 1 });
    await switchTo(applicant);
    await act(task("request", 2));
    await switchTo(coordinator);
    const assigned = await act(task("assign", 3));
    await switchTo(peer);
    await act(task("request", 4));
    await switchTo(applicant);
    await act(task("delegate", 5));
    await switchTo(coordinator);
    const confirmed = await act(task("approveDelegation", 6));
    assert.equal(confirmed.version, 7);
    await switchTo(peer);
    await identity.call("PATCH /api/v1/roles/{roleId}", { permissions: sharedGrants, version: role.version },
      200, { roleId: role.roleId });
    await act(vote(7), [401, 403]);
    await login(peer);
    assert.deepEqual(await scope(), [...expectedGrants].sort());
    await act(vote(7), 403);
    await switchTo(applicant);
    await act(vote(7), 403);
    const restored = await act(task("reclaim", 7));
    assert.deepEqual(restored.metadata.workflow.pending.claims.assignment,
      assigned.metadata.workflow.pending.claims.assignment);
    assert.equal(restored.metadata.workflow.pending.claims.delegation, undefined);
    const complete = await act(vote(8));
    assert.equal(complete.status, "approved");
    assert.equal(complete.version, 9);
  }
}

for (const runtime of ["node", "go"]) {
  const skip = process.env.KP_OPERATIONS_LIVE !== "1" || runtime === "go" && !process.env.KIMEPOP_GUI_TEST_GO;
  test(runtime + " links review assignments to a separate issuer on the other runtime",
    { skip: skip || !process.env.KIMEPOP_GUI_TEST_GO }, async t => iamReview(t, runtime));
  test(runtime + " embedded IAM rechecks a reviewer role at every decision",
    { skip }, async t => iamReview(t, runtime, true));
  test(runtime + " static JWTs cannot request or confirm a routed vote", { skip }, async t => {
    const { request, env } = await service(t, runtime, qualified);
    const created = await request("maker", "POST", "", seed);
    assert.equal(created.code, 201);
    const id = created.data.claimId;
    const route = "/" + id + "/status";
    const submitted = await request("maker", "PATCH", route, { status: "submitted", version: 1 }, general);
    assert.equal(submitted.code, 200, "standard workflow transitions remain available");
    for (const [actor, permissions, body] of [
      ["applicant", legal, task("request", 2)],
      ["officer", assign, task("assign", 2)],
      ["applicant", legal, vote(2)],
    ]) {
      const result = await request(actor, "PATCH", route, body, permissions);
      assert.equal(result.code, 403, "unverified role snapshots cannot authorize " + (body.reviewTask?.action || "a vote"));
      assert.ok(!result.data);
    }
    const current = await request("observer", "GET", "/" + id, undefined, ["claim:read"]);
    assert.equal(current.data.version, 2);
    assert.equal(audit(runtime, env, id).length, 2);
  });
  test(runtime + " reviewer grants require explicit roles, preserve seed accounts and respect standalone issuer boundaries", { skip }, async t => {
    const { root, workspace, run, design } = await generate(t, runtime, qualified);
    const { plan } = await import("../gui/web/design.mjs");
    const grantNames = ["workflow:human", "workflow:assign", "claims:approve", "review:legal", "review:audit"];
    const shared = { ...design, iam: "standalone" };
    assert.throws(() => plan(shared), /review.*permission.*role/i);
    assert.throws(() => workspace.issuer(workspace.read().revision), /review.*permission.*role/i);
    delete shared.modules[0].behavior.workflowPolicy.guards[1].role;
    plan(shared);
    const existing = workspace.read();
    const approved = structuredClone(existing.design);
    const policy = approved.modules[0].behavior.workflowPolicy;
    policy.version++;
    delete policy.guards[1].role;
    const changes = await workspace.review(existing.revision, approved);
    workspace.apply(changes.id);
    const transfer = workspace.issuer(workspace.read().revision);
    for (const grant of grantNames) assert.ok(transfer.permissions.has(grant), "missing issuer grant " + grant);
    assert.ok([...transfer.permissions].every(p => !p.includes("*") && !p.startsWith("role:")));
    run("add-iam");
    run("generate");
    const directory = require("../gui/admin").catalogue(fs.realpathSync(root), workspace.read({ recordAccess: true }).design, "/api/v1");
    assert.ok(directory.iam);
    const roles = path.join(root, runtime === "go" ? "internal" : "src", "modules", "roles");
    const registered = runtime === "go" ? JSON.parse(fs.readFileSync(path.join(roles, "permissions.json"))) :
      require(path.join(roles, "_generated/permissions.registry.js")).ALL_PERMISSIONS;
    const seed = JSON.parse(fs.readFileSync(path.join(roles, "seed/roles.json")));
    assert.ok(seed.some(r => r.name === "administrator" && r.permissions.includes("*")));
    for (const grant of grantNames) {
      assert.ok(registered.includes(grant), "missing embedded grant " + grant);
      assert.ok(directory.grants.includes(grant), "missing console grant " + grant);
      assert.ok(!seed.some(r => r.permissions.includes(grant)), "no implicit assignment");
    }
  });
  test(runtime + " reviewer claims require a reviewed runtime upgrade and preserve local policy", { skip }, async (t) => {
    const go = runtime === "go";
    const { root, workspace, run } = await generate(t, runtime, qualified);
    const specFile = path.join(root, go ? "internal/modules/claim/claim.spec.json" : "src/modules/claim/claim.spec.js");
    const source = fs.readFileSync(specFile, "utf8");
    const stale = source.replace(/(claimMinutes["']?\s*:\s*)30/, (_, before) => before + "31");
    assert.ok(stale !== source);
    const metadata = () => workspace.read({ recordAccess: true }).design.modules.find(m => m.name === "claim");
    assert.ok(metadata().reviewGrants?.includes("workflow:assign"));
    fs.writeFileSync(specFile, stale);
    assert.equal(metadata().staleReviewPolicy, true, "a stale deadline cannot authorize a writer with the same grants");
    assert.equal(metadata().reviewGrants, undefined);
    fs.writeFileSync(specFile, source);
    const sessionFile = path.join(root, go ? "internal/core/http.go" : "src/core/iam/sessionIssuer.js");
    const trusted = fs.readFileSync(sessionFile, "utf8");
    const downgraded = trusted.replace(go ? "req.LiveSession = caller.liveSession" :
      "function liveSession(req)", go ? "req.LiveSession = false" : "function oldSession(req)");
    assert.ok(downgraded !== trusted);
    fs.writeFileSync(sessionFile, downgraded);
    assert.equal(metadata().staleReviewPolicy, true);
    assert.throws(() => run("generate"), err => /upgrade.*review/i.test(String(err.stderr)));
    fs.writeFileSync(sessionFile, trusted);
    const hooks = path.join(root, go ? "internal/modules/claim/hooks.go" : "src/modules/claim/policies/claim.policy.js");
    fs.appendFileSync(hooks, "\n// preserve the local review policy\n");
    const custom = fs.readFileSync(hooks);
    const file = go ? "internal/application/reviewer_claims.go" : "src/core/utils/workflow-policy.mjs";
    const target = path.join(root, file);
    const current = fs.readFileSync(target, "utf8");
    const legacy = current.replace(go ? "func (s *policyHistory) routeClaim(" : "export function reviewClaim(", "/* outdated runtime */ ");
    assert.ok(current !== legacy);
    fs.writeFileSync(target, legacy);
    const before = workspace.read();
    await assert.rejects(workspace.review(before.revision, before.design), /upgrade.*review/i);
    assert.throws(() => run("generate"), err => /upgrade.*review/i.test(String(err.stderr)));
    assert.equal(workspace.read().revision, before.revision);
    const upgrade = await workspace.review(before.revision, before.design, "upgrade");
    assert.ok(upgrade.files.some(f => f.path === file));
    assert.equal(workspace.read().revision, before.revision);
    workspace.apply(upgrade.id);
    assert.ok(fs.readFileSync(target, "utf8") === current);
    assert.deepEqual(fs.readFileSync(hooks), custom);
    const after = workspace.read();
    assert.equal((await workspace.review(after.revision, after.design)).files.length, 0);
    run("generate");
    assert.deepEqual(fs.readFileSync(hooks), custom);
  });
  test(runtime + " qualified claim routing denies expanded authority, serializes votes and audits once", { skip }, async (t) => {
    const { reviewerIssuer } = require("./fixtures/reviewer-issuer.cjs");
    const { request, env, server, design } = await service(t, runtime, qualified, null, { reviewerIssuer });
    await checkStatusContract(server);
    const created = await request("maker", "POST", "", seed);
    assert.equal(created.code, 201);
    const id = created.data.claimId;
    const path = "/" + id;
    const read = async () => {
      const response = await request("observer", "GET", path, undefined, ["claim:read"]);
      assert.equal(response.code, 200);
      return response.data;
    };
    const status = (actor, grants, body, type) => request(actor, "PATCH", path + "/status", body, grants, type);
    const change = async (actor, grants, body, expected, type) => {
      const outcome = await status(actor, grants, body, type);
      assert.ok([expected].flat().includes(outcome.code),
        (body.reviewTask?.action || body.status) + " at revision " + body.version + " returned HTTP " + outcome.code);
      if (outcome.code >= 400) assert.ok(!outcome.data);
      return outcome.data;
    };
    const history = () => audit(runtime, env, id);
    const unchanged = async (before, actions) => {
      const entries = history();
      await actions();
      assert.ok(JSON.stringify(await read()) === JSON.stringify(before), "Rejected attempt changed the record");
      assert.deepEqual(history(), entries);
    };
    const submitted = await change("maker", general, { status: "submitted", version: 1 }, 200);
    assert.equal(submitted.version, 2);
    await unchanged(await read(), async () => {
      for (const grants of [
        general, finance, ["*"], [...general, "review:*"], [...legal, "workflow:assign"],
        ...["claim:read", "claim:changeStatus", "role:finance", "claims:approve", "workflow:human"]
          .map((missing) => legal.filter((p) => p !== missing)),
      ]) await change("applicant", grants, task("request", 2), 403);
      await change("service", legal, task("request", 2), 403, "service");
      await change("maker", legal, task("request", 2), 403);
      await change("applicant", legal, vote(2), 403);
      for (const body of [
        task("request"), task("request", 2, "  "), task("unknown", 2),
        { ...task("request", 2), status: "approved" },
        { ...task("request", 2), reviewTask: { action: "request", to: "approved", actor: "other" } },
        { ...task("request", 2), recipient: "other" },
        { ...task("request", 2), reviewTask: { action: "request", to: "returned" } },
      ]) await change("applicant", legal, body, [400, 409, 422]);
    });
    const race = await Promise.all(["alice", "bob"].map((person) => status(person, legal, task("request", 2))));
    assert.deepEqual(race.map((r) => r.code).sort(), [200, 409]);
    const winner = race[0].code === 200 ? "alice" : "bob";
    const next = winner === "alice" ? "bob" : "alice";
    const requested = await read();
    assert.equal(requested.version, 3);
    assert.equal(requested.status, "submitted");
    assert.equal(requested.metadata.workflow.pending.votes.length, 0);
    assert.ok(!JSON.stringify(requested.metadata.workflow).includes(winner));
    await unchanged(requested, async () => {
      await change(winner, legal, task("request", 3), 409);
      await change(winner, assign, task("assign", 3), 403);
      await change("maker", assign, task("assign", 3), 403);
      await change("runner", [...general, "*", "workflow:*"], task("assign", 3), 403);
      await change("runner", assign, task("assign", 3), 403, "service");
      await change(winner, legal, vote(3), 403);
      await change("router", assign, task("assign", 2), 409);
    });
    const assigned = await change("router", assign, task("assign", 3), 200);
    assert.equal(assigned.version, 4);
    await unchanged(await read(), async () => {
      await change("router", legal, task("request", 4), 403);
      await change("router", legal, vote(4), 403);
      await change(winner, general, vote(4), 403);
      await change(winner, legal, vote(4), 403, "service");
      await change(winner, legal, vote(), [400, 409, 422]);
      await change(next, legal, vote(4), 403);
      assert.equal((await request("admin", "DELETE", path, { reason: "removal" })).code, 409);
    });
    await change(next, legal, task("request", 4), 200);
    await change("router", assign, task("assign", 5), 409);
    await change("router", assign, task("reassign", 5), 200);
    await server.stop();
    await server.start(design, "test", new AbortController().signal, []);
    const transferred = await read();
    assert.equal(transferred.version, 6);
    assert.equal(transferred.metadata.workflow.enteredAt, requested.metadata.workflow.enteredAt);
    assert.equal(transferred.metadata.workflow.pending.editor, requested.metadata.workflow.pending.editor);
    await change(winner, legal, vote(6), 403);
    await change(next, legal, vote(5), 409);
    const partial = await change(next, legal, vote(6), 200);
    assert.equal(partial.status, "submitted");
    assert.equal(partial.metadata.workflow.pending.votes.length, 1);
    await change(next, finance, task("request", 7), 403);
    await change("router", finance, task("request", 7), 403);
    await change("auditor", finance, task("request", 7), 200);
    await change(next, assign, task("assign", 8), 403);
    await change("router", assign, task("decline", 8), 200);
    await change("auditor", finance, task("request", 9), 200);
    await change("router", assign, task("assign", 10), 200);
    await change("router", assign, task("release", 11), 200);
    await change("auditor", finance, vote(12), 403);
    await change("auditor", finance, task("request", 12), 200);
    await change("router", assign, task("assign", 13), 200);
    const competing = await Promise.all([0, 1].map(() => status("auditor", finance, vote(14))));
    assert.deepEqual(competing.map((r) => r.code).sort(), [200, 409]);
    const result = await read();
    assert.equal(result.version, 15);
    assert.equal(result.status, "approved");
    assert.ok(!result.metadata.workflow.pending);
    const expected = [
      ["CREATED", "maker"], ["STATUS_CHANGED", "maker"], ["REVIEW_REQUESTED", winner],
      ["REVIEW_ASSIGNED", "router"], ["REVIEW_REQUESTED", next], ["REVIEW_REASSIGNED", "router"],
      ["WORKFLOW_REVIEWED", next], ["REVIEW_REQUESTED", "auditor"], ["REVIEW_DECLINED", "router"],
      ["REVIEW_REQUESTED", "auditor"], ["REVIEW_ASSIGNED", "router"], ["REVIEW_RELEASED", "router"],
      ["REVIEW_REQUESTED", "auditor"], ["REVIEW_ASSIGNED", "router"], ["STATUS_CHANGED", "auditor"],
    ].map(([action, actor]) => "CLAIM_" + action + "@" + actor).sort();
    const events = history();
    assert.deepEqual(events.map((e) => e.action + "@" + e.actor).sort(), expected);
    for (const event of events.filter((e) => e.action.startsWith("CLAIM_REVIEW_")))
      assert.equal(event.reason, "Case.47");
  });
}
