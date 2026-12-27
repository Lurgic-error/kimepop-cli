// The managed record policy must precede projections, totals and mutations.
// All identities, records and signing material belong to disposable fixtures.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { normalizeSpec, specFileBody } = require("../utils/spec");
const { service, generate } = require("./fixtures/workflow-service.cjs");

const basic = { name: "claim", fields: { quantity: { type: "integer", required: true } } };
const flow = {
  statuses: ["draft", "submitted"],
  transitions: { draft: ["submitted"], submitted: [] },
  workflowPolicy: { version: 1, guards: [{ from: "draft", to: "submitted", permission: "claims:submit" }] },
};
const options = kind => ({ recordScope: kind, ...(kind === "assigned" ? flow : {}) });

test("node spec and module options preserve creator and assigned record scope", async () => {
  const { applyBehavior } = await import("../gui/web/domain.mjs");
  for (const kind of ["creator", "assigned"]) {
    const { statuses, ...behavior } = options(kind);
    const raw = { ...structuredClone(basic), statuses };
    applyBehavior(raw, JSON.stringify(behavior), "sqlite");
    assert.equal(raw.recordScope, kind);
    const spec = normalizeSpec(raw);
    assert.equal(spec.recordScope, kind);
    assert.equal(specFileBody(spec).recordScope, kind);
  }
  assert.equal(Object.hasOwn(specFileBody(normalizeSpec(basic)), "recordScope"), false);
});

test("node raw specs fail closed for unsupported or incompatible record scopes", () => {
  for (const rules of [
    { recordScope: "register" }, { recordScope: "team" }, { recordScope: null },
    { recordScope: "creator", domain: "iam" }, { recordScope: "creator", ...flow },
    { recordScope: "assigned" }, { recordScope: "creator", auditTrail: true },
    { ...options("assigned"), customActions: { queue: { target: "collection", method: "GET" } } },
  ]) assert.throws(() => normalizeSpec({ ...basic, ...rules }), /record|scope|assigned|creator/i);
  assert.throws(() => normalizeSpec({ ...basic, ...options("creator") }, { modulePath: "office/claim" }), /top-level/);
});

test("node design checks protect scoped parents and require checked, restrictive links", async () => {
  const { plan, moduleSpec, field, blank } = await import("../gui/web/design.mjs");
  const target = moduleSpec("claim");
  target.fields = [field("title", "string")];
  target.behavior = { recordScope: "creator" };
  const child = moduleSpec("claim/note");
  child.fields = [field("text", "string")];
  const design = { ...blank(), name: "private", runtime: "node", nodeDatabase: "sqlite", modules: [target, child] };
  assert.throws(() => plan(design), /record access|scoped parent/i);
  child.name = "appeal";
  child.fields = [{ ...field("claimRef", "ref"), arg: "claim" }];
  assert.doesNotThrow(() => plan(design));
  child.fields[0].options = { onDelete: "allow" };
  assert.throws(() => plan(design), /record access|scoped reference/i);
});

const input = { quantity: 1, cost: "10.01", verified: true, evidence: "sample", signedRef: "sample" };
const grants = ["claim:*", "workflow:human"];
const engine = process.env.KP_PRIVATE_SCOPE_DB || "sqlite";
assert.ok(["sqlite", "postgres", "mysql", "mongodb"].includes(engine), "Choose a private fixture driver.");
function limit(scope) {
  return m => {
    if (scope === "creator") {
      m.statuses = [];
      m.behavior = {};
    }
    m.behavior.recordScope = scope;
  };
}

// Never accept a URL or pre-existing database. Finish the application
// process before closing the disposable database it owns.
async function scopedService(t, kind) {
  const cleanups = [];
  t.after(async () => {
    let failed;
    for (const close of cleanups.reverse()) {
      try { await close(); } catch (error) { failed ??= error; }
    }
    if (failed) throw failed;
  });
  const owned = { after: close => cleanups.push(close), diagnostic: value => t.diagnostic(value) };
  let db;
  if (engine === "postgres") {
    db = await require("./fixtures/private-postgres.cjs")(owned);
    await db.sql("CREATE DATABASE kp_workflow");
    t.diagnostic(db.version);
  } else if (engine !== "sqlite") {
    db = await require("./fixtures/workflow-database.cjs")(owned, engine, "node");
  }
  return service(owned, "node", limit(kind), db);
}

// Reuse the console aggregator and exporter. This adapter only provides
// local transport and test credentials. It must never filter rows itself.
function reports({ root, server, env }) {
  const handler = require("../gui/reports");
  const ctx = {
    mod: { name: "claim", domain: "claims", base: "/api/v1/claims", idField: "claimId", fields: [], statuses: [] },
    route: { path: "/api/v1/claims", method: "GET", permission: "claim:read", module: "claim" },
    stateDir: path.dirname(root), owner: "peer", scope: "sample",
    check: () => assert.ok(server.origin()),
  };
  return (permissions, operation, args) => handler({
    ...ctx,
    async fetch(route, params) {
      const token = require("jsonwebtoken").sign({ userId: "peer", permissions }, env.JWT_SECRET, { expiresIn: "1m" });
      const result = await fetch(server.origin() + route.path + "?" + new URLSearchParams(params), {
        redirect: "error", headers: { authorization: "Bearer " + token },
      });
      return { status: result.status, body: await result.json() };
    },
  }, { operation, ...args });
}

async function http({ server, env }, userId, permissions, method, endpoint, body) {
  const token = require("jsonwebtoken").sign({ userId, permissions }, env.JWT_SECRET, { expiresIn: "1m" });
  const response = await fetch(server.origin() + "/api/v1/" + endpoint, {
    method, redirect: "error", headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: body && JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

test("node assigned access distinguishes an outbound sender from a service actor", {
  skip: process.env.KP_OPERATIONS_LIVE !== "1",
}, async t => {
  const { root, request, server, design } = await service(t, "node", limit("assigned"));
  await server.stop();
  const sample = require("./fixtures/service-links.json");
  const source = { ...sample.services[0], name: design.name, runtime: "node", owns: ["claim"] };
  const link = { ...sample.integrations[0], source: source.name, sourceModule: "claim", trigger: "update", tenant: "",
    mappings: [{ from: "quantity", to: "quantity", type: "integer", required: true, transform: "copy" }] };
  const files = require("../gui/integrations").integrationFiles([source, sample.services[1]], [link], source.name);
  fs.mkdirSync(path.join(root, "integrations"));
  for (const [file, contents] of Object.entries(files)) fs.writeFileSync(path.join(root, file), contents);
  // Mount a real producer without any destination credentials. A create at
  // this route still has an exchange, although only updates would enqueue.
  await server.start(design, "test", new AbortController().signal, []);
  const created = await request("maker", "POST", "", input, grants);
  assert.equal(created.code, 201, "Authorized people can use a module with outgoing links.");
  const permissions = [...grants, "claim:assigned:" + created.data.claimId];
  const item = "/" + created.data.claimId;
  assert.equal((await request("peer", "GET", item, undefined, permissions)).code, 200);
  assert.equal((await request("service:" + source.name + ":" + link.id, "POST", "", input, grants)).code, 403);
  assert.equal((await request("processor", "POST", "", input, grants, "service")).code, 403);
});

test("node scoped bulk actions reject an ineligible ID before changing an earlier row", {
  skip: process.env.KP_OPERATIONS_LIVE !== "1",
}, async t => {
  const fixture = await scopedService(t, "creator");
  const { request } = fixture;
  const create = async user => (await request(user, "POST", "", input, grants)).data.claimId;
  const a = await create("maker"), b = await create("peer"), c = await create("maker");
  const update = ids => ({ items: ids.map(claimId => ({ claimId, quantity: 5 })) });
  const inspect = (user, id) => request(user, "GET", "/" + id, undefined, grants);
  for (const [verb, suffix, body] of [
    ["PATCH", "/bulk", update([a, b])],
    ["PATCH", "/bulk/archive", { ids: [a, b], reason: "sample" }],
    ["DELETE", "/bulk", { ids: [a, b], reason: "sample" }],
  ]) {
    assert.equal((await request("maker", verb, suffix, body, grants)).code, 403);
    assert.equal((await inspect("maker", a)).data?.version, 1, verb + " " + suffix);
    assert.equal((await inspect("peer", b)).data?.version, 1);
  }
  assert.equal((await request("maker", "PATCH", "/bulk", update([a, a]), grants)).code, 400);
  const history = await http(fixture, "maker", [...grants, "console:audit"], "GET", "claims/" + a + "/audit");
  assert.equal(history.status, 200);
  assert.equal(history.body.meta.total, 1);
  assert.equal((await request("maker", "PATCH", "/bulk", update([a, c]), grants)).code, 200);
  assert.equal((await inspect("maker", a)).data.quantity, 5);
  assert.equal((await inspect("maker", c)).data.quantity, 5);
  assert.equal((await inspect("peer", b)).data.version, 1);
});

test("node assigned scope denies records without scalar creation provenance", {
  skip: process.env.KP_OPERATIONS_LIVE !== "1",
}, async t => {
  const fixture = await service(t, "node", limit("assigned"));
  const { request, env } = fixture;
  const id = (await request("maker", "POST", "", input, grants)).data.claimId;
  const selected = [...grants, "claim:assigned:" + id];
  const db = require("better-sqlite3")(env.DATABASE_URL, { fileMustExist: true });
  t.after(() => db.close());
  const source = db.prepare("SELECT record, payload FROM kp_documents WHERE collection = 'claim'").get();
  const row = JSON.parse(source.payload);
  assert.equal(row.claimId, id);
  const save = db.prepare("UPDATE kp_documents SET payload = ? WHERE record = ? AND collection = 'claim'");
  for (const createdBy of [undefined, {}, null, { userId: ["maker"] }, { userId: " " }, { userId: 73 }]) {
    save.run(JSON.stringify({ ...row, createdBy }), source.record);
    for (const actor of ["maker", "peer"]) {
      const detail = await request(actor, "GET", "/" + id, undefined, selected);
      assert.equal(detail.code, 403);
      const list = await http(fixture, actor, selected, "GET", "claims");
      assert.equal(list.status, 200);
      assert.equal(list.body.meta.total, 0);
      assert.deepEqual(list.body.data, []);
    }
  }
  save.run(source.payload, source.record);
  assert.equal((await request("peer", "GET", "/" + id, undefined, selected)).code, 200);
});

test("node generated projects refuse stale parent mounts, unchecked links and denormalized private copies", {
  skip: process.env.KP_OPERATIONS_LIVE !== "1",
}, async t => {
  const { root, run } = await generate(t, "node", limit("creator"));
  assert.throws(() => run("add-sub-module", "claim", "note", "--fields", "title:string!"),
    e => /scoped parent|record access/i.test(String(e.stderr)));
  assert.equal(fs.existsSync(path.join(root, "src/modules/claim/note")), false);
  run("add-module", "appeal", "--fields", "claimRef:ref(claim)!");
  const file = path.join(root, "src/modules/appeal/appeal.spec.js");
  const source = require(file);
  for (const option of [{ check: false }, { onDelete: "allow" }, { copy: { detail: "evidence" } }]) {
    const change = structuredClone(source);
    Object.assign(change.fields.claimRef, option);
    fs.writeFileSync(file, "module.exports = " + JSON.stringify(change) + ";\n");
    assert.throws(() => run("generate", "claim"), e => /scoped reference|record access/i.test(String(e.stderr)));
  }
});

test("node service transfer retains creator scope in the destination model", {
  skip: process.env.KP_OPERATIONS_LIVE !== "1",
}, async t => {
  const { root, read, review, apply } = await require("./workspace-fixture.cjs")(t, "node");
  const from = path.join(root, "services/catalog");
  const to = path.join(root, "services/vendors");
  const relative = "src/modules/product/product.spec.js";
  const file = path.join(from, relative);
  const spec = require(file);
  fs.writeFileSync(file, "module.exports = " + JSON.stringify({ ...spec, recordScope: "creator" }) + ";\n");
  execFileSync(process.execPath, [require.resolve("../bin/cli"), "generate"], {
    cwd: from, stdio: "pipe", env: require("../scripts/verify-gui.cjs").testEnvironment(process.env, from),
  });
  const before = fs.readFileSync(file);
  const plan = await review(await read(), {
    operation: "move-module", source: "catalog", target: "vendors", module: "product",
  });
  assert.equal(plan.transfer.counts.modules, 1);
  assert.equal(fs.existsSync(path.join(to, relative)), false);
  assert.deepEqual(fs.readFileSync(file), before);
  await apply(plan);
  assert.equal(fs.existsSync(file), false);
  assert.deepEqual(fs.readFileSync(path.join(to, relative)), before);
  const project = require("../gui/project")(to, [process.execPath, require.resolve("../bin/cli")]);
  t.after(() => project.console.close());
  const saved = project.read();
  assert.equal(saved.design.modules.find(m => m.name === "product").behavior.recordScope, "creator");
  assert.equal(saved.staleRecordScopes, undefined);
});

test("node links to scoped records need ownership, target read permission and an authored approval", {
  skip: process.env.KP_OPERATIONS_LIVE !== "1",
}, async t => {
  const fixture = await service(t, "node", limit("creator"));
  const { request, root, server, run, workspace } = fixture;
  const first = await request("maker", "POST", "", input, grants);
  const second = await request("maker", "POST", "", { ...input, quantity: 2 }, grants);
  await server.stop();
  const hook = path.join(root, "src/modules/claim/policies/claim.policy.js");
  const source = fs.readFileSync(hook, "utf8");
  const authored = source.replace(/return true; \/\/ kimepop:policy-stub.*/, "return claim.quantity !== 2;");
  assert.notEqual(source, authored);
  fs.writeFileSync(hook, authored);
  run("add-module", "appeal", "--fields", "claimRef:ref(claim)!");
  run("generate");
  await server.start(workspace.read().design, "test", new AbortController().signal, []);
  const read = ["appeal:create", "claim:read"];
  const link = async (actor, permissions, claimRef) =>
    (await http(fixture, actor, permissions, "POST", "appeals", { claimRef })).status;
  assert.equal(await link("maker", ["appeal:create"], first.data.claimId), 422, "read permission required");
  assert.equal(await link("peer", read, first.data.claimId), 422, "ownership required");
  assert.equal(await link("maker", read, second.data.claimId), 422, "authored denial still applies");
  assert.equal(await link("maker", read, first.data.claimId), 201);
  assert.equal((await request("maker", "DELETE", "/" + first.data.claimId, { reason: "sample" })).code, 422);
});

test("node scoped referrers protect related records without exposing their counts", {
  skip: process.env.KP_OPERATIONS_LIVE !== "1",
}, async t => {
  const fixture = await service(t, "node");
  const { request, server, run, workspace } = fixture;
  const claim = await request("maker", "POST", "", input, grants);
  const clear = await request("maker", "POST", "", input, grants);
  await server.stop();
  run("add-module", "appeal", "--fields", "claimRef:ref(claim)!", "--module-options", '{"recordScope":"creator"}');
  await server.start(workspace.read().design, "test", new AbortController().signal, []);
  for (let i=0; i < 2; i++) {
    const create = await http(fixture, "peer", ["appeal:*", "claim:read"], "POST", "appeals",
      { claimRef: claim.data.claimId });
    assert.equal(create.status, 201);
  }
  const remove = record => http(fixture, "maker", grants, "DELETE", "claims/" + record.data.claimId,
    { reason: "sample", version: 1 });
  const denied = await remove(claim);
  assert.equal(denied.status, 422, "a hidden referring row must still block deletion");
  assert.doesNotMatch(JSON.stringify(denied.body), /appeal|\b2\b/i);
  assert.equal((await request("maker", "GET", "/" + claim.data.claimId)).code, 200);
  assert.equal((await remove(clear)).status, 200);
});

test("node older unscoped projects start and upgrade without acquiring a row policy", {
  skip: process.env.KP_OPERATIONS_LIVE !== "1",
}, async t => {
  const { root, workspace, request, server, run } = await service(t, "node");
  const created = await request("maker", "POST", "", input, grants);
  assert.equal(created.code, 201);
  await server.stop();
  const file = path.join(root, "src/core/db/recordScope.js");
  fs.unlinkSync(file);
  run("generate");
  const state = workspace.read();
  assert.equal(state.design.modules[0].behavior.recordScope, undefined);
  await server.start(state.design, "test", new AbortController().signal, []);
  assert.equal((await request("peer", "GET", "/" + created.data.claimId)).code, 200);
  await server.stop();
  const before = workspace.read();
  const restricted = structuredClone(before.design);
  restricted.modules[0].behavior.recordScope = "assigned";
  await assert.rejects(workspace.review(before.revision, restricted), /upgrade.*record access/i);
  const plan = await workspace.review(before.revision, before.design, "upgrade");
  workspace.apply(plan.id);
  assert.ok(fs.existsSync(file));
  const after = workspace.read();
  assert.equal(after.design.modules[0].behavior.recordScope, undefined);
  await server.start(after.design, "test", new AbortController().signal, []);
  assert.equal((await request("peer", "GET", "/" + created.data.claimId)).code, 200);
});

test("node managed startup refuses a source-only or mismatched generated row policy", {
  skip: process.env.KP_OPERATIONS_LIVE !== "1",
}, async t => {
  const { root, workspace, server, request, run } = await service(t, "node");
  const created = await request("maker", "POST", "", input, grants);
  const read = () => request("peer", "GET", "/" + created.data.claimId);
  assert.equal((await read()).code, 200);
  await server.stop();
  const folder = path.join(root, "src/modules/claim");
  const file = path.join(folder, "claim.spec.js");
  const spec = require(file);
  fs.writeFileSync(file, "module.exports = " + JSON.stringify({ ...spec, recordScope: "assigned" }) + ";\n");
  assert.deepEqual(workspace.read().staleRecordScopes, ["claim"]);
  assert.deepEqual(workspace.read().staleRecordScopes, ["claim"], "A cached source must keep the stale warning.");
  assert.equal(workspace.read().design.staleRecordScopes, undefined);
  assert.equal(workspace.read({ recordAccess: true, inspectionAccess: true }).design.modules[0].inspectReferences,
    undefined, "Operator-only reference diagnostics must exclude scoped ownership.");
  const start = () => server.start(workspace.read().design, "test", new AbortController().signal, []);
  await assert.rejects(start(), /regenerate.*record access/i);
  run("generate");
  const schema = path.join(folder, "_generated/schema.js");
  const original = fs.readFileSync(schema, "utf8");
  const wrong = original.replace('mode: "assigned"', 'mode: "creator"');
  assert.notEqual(original, wrong);
  fs.writeFileSync(schema, wrong);
  await assert.rejects(start(), /regenerate.*record access/i);
  fs.writeFileSync(schema, original);
  assert.equal(workspace.read().staleRecordScopes, undefined);
  await start();
  assert.equal((await read()).code, 403);
});

test("node assigned scope upgrades fail closed and retain authored policy across reports and exports", {
  skip: process.env.KP_OPERATIONS_LIVE !== "1",
}, async t => {
  const instance = await service(t, "node", limit("assigned"));
  const { root, workspace, server, request, run } = instance;
  const first = await request("maker", "POST", "", input, grants);
  const other = await request("maker", "POST", "", { ...input, quantity: 2 }, grants);
  const own = await request("peer", "POST", "", { ...input, quantity: 3 }, grants);
  assert.equal(first.code, 201);
  assert.equal(other.code, 201);
  assert.equal(own.code, 201);
  const selected = [...grants, "claim:assigned:" + first.data.claimId, "claim:assigned:" + other.data.claimId];
  assert.equal((await request("peer", "GET", "", undefined, selected)).data.length, 3);
  await server.stop();
  const hook = path.join(root, "src/modules/claim/policies/claim.policy.js");
  const previous = fs.readFileSync(hook, "utf8");
  const authored = previous.replace(/return true; \/\/ kimepop:policy-stub.*/, "return claim.quantity !== 2;");
  assert.notEqual(previous, authored);
  fs.writeFileSync(hook, authored);
  const relative = "src/core/db/recordScope.js";
  const support = path.join(root, relative);
  const expected = fs.readFileSync(support);
  fs.unlinkSync(support);
  const state = workspace.read();
  await assert.rejects(workspace.review(state.revision, state.design), /upgrade.*record access/i);
  assert.throws(() => run("generate"), e => /upgrade.*record access/i.test(String(e.stderr)));
  assert.equal(workspace.read().revision, state.revision);
  const upgrade = await workspace.review(state.revision, state.design, "upgrade");
  assert.ok(upgrade.files.some(file => file.path === relative));
  assert.equal(fs.existsSync(support), false);
  workspace.apply(upgrade.id);
  assert.deepEqual(fs.readFileSync(support), expected);
  run("generate");
  assert.equal(fs.readFileSync(hook, "utf8"), authored);
  const current = workspace.read();
  assert.equal(current.design.modules[0].behavior.recordScope, "assigned");
  const wider = structuredClone(current.design);
  delete wider.modules[0].behavior.recordScope;
  await assert.rejects(workspace.review(current.revision, wider), /widening record access/);
  assert.equal(workspace.read().revision, current.revision);
  await server.start(current.design, "test", new AbortController().signal, []);
  const peer = (method, id, body) => request("peer", method, "/" + id, body, selected);
  assert.equal((await peer("GET", first.data.claimId)).code, 200);
  assert.equal((await peer("GET", other.data.claimId)).code, 403);
  assert.equal((await peer("PATCH", other.data.claimId, { quantity: 5, version: 1 })).code, 403);
  assert.deepEqual((await peer("GET", "?sort=quantity&page=2&limit=1")).data.map(row => row.quantity), [3]);
  const report = reports(instance);
  const list = await report(selected, "list");
  assert.equal(list.active, 2);
  assert.equal(list.archived, 0);
  const { reportId } = await report(selected, "save", {
    id: randomUUID(), version: list.version,
    definition: { name: "Decision count", group: "month", scope: "all", status: "", from: "", to: "" },
  });
  const result = await report(selected, "run", { reportId });
  assert.equal(result.matched, 2);
  assert.equal(result.inspected, 2);
  assert.equal(result.groups.reduce((n, group) => n + group.count, 0), 2);
  const { csv } = await report(selected, "export", { reportId, snapshot: result.snapshot });
  const rows = csv.trim().split("\r\n").slice(1);
  assert.equal(rows.reduce((sum, row) => sum + Number(row.split(",").at(-1)), 0), 2);
  assert.equal(csv.includes(other.data.claimId), false);
  await assert.rejects(report(grants, "export", { reportId, snapshot: result.snapshot }), /scope changed/);
  assert.equal((await report(grants, "list")).active, 1);
  assert.equal((await report(grants, "run", { reportId })).matched, 1);
  await assert.rejects(report(["workflow:human"], "list"), /list access/);
});

for (const kind of ["creator", "assigned"]) {
  test("node " + kind + " scope protects real lists, ownership, changes, audit and removal", {
    skip: process.env.KP_OPERATIONS_LIVE !== "1",
  }, async t => {
    const instance = await scopedService(t, kind);
    const { request, workspace } = instance;
    assert.equal(workspace.read().design.modules[0].behavior.recordScope, kind);
    const owner = (method, path, body) => request("maker", method, path, body, grants);
    const a = await owner("POST", "", input);
    const b = await owner("POST", "", { ...input, quantity: 2 });
    const c = await request("peer", "POST", "", { ...input, quantity: 3 }, grants);
    assert.equal(a.code, 201);
    assert.equal(b.code, 201);
    assert.equal(c.code, 201);
    const id = a.data.claimId, path = "/" + id;
    assert.equal(a.data.createdBy.userId, "maker");
    const assigned = [...grants, "claim:assigned:" + id];
    const allowed = kind === "assigned";
    const peer = (method, suffix, body, access = grants) => request("peer", method, suffix, body, access);
    const ids = async permissions => {
      const response = await peer("GET", "?sort=quantity", undefined, permissions);
      assert.equal(response.code, 200);
      return response.data.map(r => r.claimId);
    };
    assert.deepEqual(await ids(grants), [c.data.claimId]);
    assert.deepEqual(await ids(assigned), allowed ? [id, c.data.claimId] : [c.data.claimId]);
    assert.deepEqual(await ids([...grants, "claim:assigned:*"]), [c.data.claimId]);
    const firstPage = await http(instance, "peer", assigned, "GET", "claims?page=1&limit=1&sort=quantity");
    assert.equal(firstPage.status, 200);
    assert.equal(firstPage.body.meta.total, allowed ? 2 : 1);
    assert.equal(firstPage.body.meta.hasNext, allowed);
    assert.equal(firstPage.body.data.length, 1);
    assert.equal(firstPage.body.data[0].claimId, allowed ? id : c.data.claimId);
    assert.equal((await reports(instance)(assigned, "list")).active, allowed ? 2 : 1);
    for (const [method, suffix, body] of [
      ["GET", path], ["PATCH", path, { quantity: 8, version: 1 }],
      ["PATCH", path + "/archive", { reason: "sample", version: 1 }],
      ["DELETE", path, { reason: "sample", version: 1 }],
      ["GET", path + "/audit"], ["GET", path + "/audit/export"],
    ]) {
      const denied = await peer(method, suffix, body, [...grants, "console:audit", "console:auditExport"]);
      assert.equal(denied.code, 403, method + " " + suffix.slice(path.length));
      assert.equal(denied.data, undefined);
    }
    assert.equal((await peer("GET", path, undefined, assigned)).code, allowed ? 200 : 403);
    assert.equal((await peer("GET", "/" + b.data.claimId, undefined, assigned)).code, 403);
    assert.equal((await peer("GET", path, undefined, assigned.slice(1))).code, 403, "route grants still apply");
    assert.equal((await owner("GET", path)).data.version, 1);
    if (allowed) {
      const missing = ["claim:*", "claim:assigned:" + id];
      assert.equal((await peer("GET", path, undefined, missing)).code, 403);
      assert.equal((await request("maker", "POST", "", input, missing)).code, 403);
      assert.equal((await request("peer", "GET", path, undefined, assigned, "human")).code, 200);
      for (const type of ["service", "agent", "workload", null]) {
        assert.equal((await request("peer", "GET", path, undefined, assigned, type)).code, 403);
        assert.equal((await request("maker", "GET", path, undefined, grants, type)).code, 403);
      }
      for (const subject of ["service:orders:record-invoice", "service:automation"]) {
        assert.equal((await request(subject, "GET", path, undefined, assigned, "human")).code, 403);
        assert.equal((await request(subject, "POST", "", input, grants, "human")).code, 403);
      }
      assert.equal((await request("maker", "GET", path, undefined, ["*"])).code, 403);
      for (const other of ["other:assigned:" + id, "claim:assigned:*", "claim:assigned:" + id.toUpperCase()]) {
        if (other === "claim:assigned:" + id) continue;
        assert.equal((await peer("GET", path, undefined, [...grants, other])).code, 403);
      }
      const update = await peer("PATCH", path, { quantity: 4, version: 1 }, assigned);
      assert.equal(update.code, 200);
      assert.equal(update.data.createdBy.userId, "maker");
      assert.equal(update.data.lastModifiedBy.userId, "peer");
      assert.equal((await peer("GET", path)).code, 403, "the next request no longer carries the assignment");
      assert.equal((await peer("PATCH", path + "/status", { status: "submitted", version: 2 })).code, 403);
      assert.equal((await peer("PATCH", path + "/status", { status: "submitted", version: 2 }, assigned)).code, 200);
      assert.equal((await owner("GET", path)).data.version, 3);
    }
    const second = "/" + b.data.claimId;
    for (const change of [{ createdBy: { userId: "peer" } }, { assignedTo: "peer" }]) {
      const res = await owner("PATCH", second, { quantity: 9, version: 1, ...change });
      assert.equal(res.code, 403, "provenance and assignment are never writable input");
    }
    assert.equal((await owner("GET", second)).data.version, 1);
    assert.equal((await owner("PATCH", second, { quantity: 5, version: 1 })).code, 200);
    assert.equal((await owner("PATCH", second + "/archive", { version: 2, reason: "archived" })).code, 200);
    assert.equal((await peer("PATCH", second + "/restore", { version: 3 })).code, 403);
    assert.equal((await owner("PATCH", second + "/restore", { version: 3 })).code, 200);
    assert.equal((await owner("DELETE", second, { version: 4, reason: "sample" })).code, 200);
    assert.deepEqual((await owner("GET", "")).data.map(row => row.claimId), [id]);
  });
}
