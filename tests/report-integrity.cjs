const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const test = require("node:test");

async function sample() {
  const api = await import("../gui/web/project-report.mjs");
  const { scenario } = await import("../examples/designer/scenario.mjs");
  const { ownersOf } = await import("../gui/web/project-model.mjs");
  const model = scenario();
  const a = model.architecture;
  const service = "beta";
  const request = {
    id: "OPS-PRINT", service, module: "entry", operation: "GET /api/v1/entries", test: randomUUID(),
    owner: "Billing", workflow: "", rule: "", criteria: "Check that anonymous reads are refused.",
  };
  a.requirements = [request];
  const serviceTest = {
    id: request.test, module: request.module, route: request.operation, stale: false,
    result: {
      source: "a".repeat(64), runId: randomUUID(), at: new Date().toISOString(), status: 401, passed: true,
    },
  };
  const saved = new Map([[service, { revision: serviceTest.result.source, tests: [serviceTest] }]]);
  const ctx = {
    a, services: ownersOf(model), modules: model.modules,
    evidence: async (name) => saved.get(name),
  };
  return { api, model, ctx, request, saved, serviceTest };
}

test("both report scopes reconcile module identities even when the global count still matches", async () => {
  for (const alter of [
    ({ services }) => { services.find((s) => s.name === "beta").owns.push("entry"); },
    ({ modules }) => { modules.find((m) => m.service === "beta" && m.name === "entry").name = "different"; },
    ({ modules }) => { modules.find((m) => m.service === "beta" && m.name === "entry").service = "different"; },
  ]) {
    const { api, ctx, request, saved } = await sample();
    let calls = 0;
    ctx.evidence = async () => { calls++; };
    request.test = request.operation = "";
    alter(ctx);
    assert.throws(() => api.projectReport(ctx, saved), /module|owner|reconcile/i);
    await assert.rejects(api.evidenceReview(ctx, [request.id]), /module|owner|reconcile/i);
    assert.equal(calls, 0);
  }
});

test("equal field counts cannot hide duplicate or unregistered names in a report or evidence review", async () => {
  for (const alter of [
    (fields) => { fields[1].name = fields[0].name; },
    (fields) => { fields.push({ ...fields[0], name: "not registered" }); },
  ]) {
    const { api, ctx, request, saved } = await sample();
    let calls = 0;
    ctx.evidence = async () => { calls++; };
    alter(ctx.modules[0].fields);
    assert.throws(() => api.projectReport(ctx, saved), /field/i);
    await assert.rejects(api.evidenceReview(ctx, [request.id]), /field/i);
    assert.equal(calls, 0);
  }
});

test("a matching label cannot certify a write, untrusted route, stale flag or malformed timestamp", async () => {
  for (const change of [
    ({ request, serviceTest }) => { serviceTest.route = request.operation = "POST /api/v1/entries"; },
    ({ request, serviceTest }) => { serviceTest.route = request.operation = "GET /api/v1/entries?private=hidden"; },
    ({ request, serviceTest }) => { serviceTest.route = request.operation = "GET /api/../entries"; },
    ({ saved, serviceTest }) => { saved.get("beta").revision = serviceTest.result.source = "private-source-label"; },
    ({ serviceTest }) => { delete serviceTest.stale; },
    ({ serviceTest }) => { serviceTest.result.at = "0"; },
  ]) {
    const data = await sample();
    const { api, ctx, request, saved, serviceTest } = data;
    change(data);
    assert.throws(() => api.projectReport(ctx, saved), /endpoint|result|source revision/i);
    const review = await api.evidenceReview(ctx, [request.id]);
    assert.equal(review.rows[0].assertion, "Not verified");
    assert.equal(review.counts.gaps, 1);
    for (const type of ["csv", "json"]) {
      const text = api.serializeEvidence(review, "all", type);
      assert.ok(!text.includes(serviceTest.result.runId));
      assert.doesNotMatch(text, /hidden|\.\.\/entries|POST|private-source-label/);
    }
  }
});

test("a full report captures names, requirements and service results at the start of each lookup", async () => {
  const { api, ctx, request, saved, serviceTest } = await sample();
  const other = { ...request, id: "OPS-SECOND", service: "alpha", test: randomUUID() };
  ctx.a.requirements.push(other);
  saved.set("alpha", { revision: serviceTest.result.source,
    tests: [{ ...structuredClone(serviceTest), id: other.test }] });
  const originalProject = ctx.a.project.name;
  const calls = [];
  ctx.evidence = async (name) => {
    calls.push(name);
    if (name === "beta") {
      ctx.a.project.name = "Edited after starting";
      ctx.a.requirements.splice(1);
      request.owner = "Late owner";
    } else {
      serviceTest.result.passed = false;
    }
    return saved.get(name);
  };
  const report = await api.prepareReport(ctx);
  assert.equal(report.project.name, originalProject);
  assert.deepEqual(calls, ["beta", "alpha"]);
  assert.deepEqual(report.rows.map((r) => [r.id, r.owner, r.assertion]),
    [["OPS-PRINT", "Billing", "Met"], ["OPS-SECOND", "Billing", "Met"]]);
  for (const format of ["html", "md", "csv", "json"]) {
    const text = api.serializeReport(report, format);
    assert.match(text, /OPS-SECOND/);
    assert.doesNotMatch(text, /Edited after starting|Late owner/);
  }
});

test("cancelled or denied full reports never reuse an older run or reveal a private error", async () => {
  const { api, ctx } = await sample();
  const marker = "private-runtime-diagnostic";
  const valid = await api.prepareReport(ctx);
  assert.equal(valid.counts.observations, 1);
  for (const status of [401, 403, 409, 422, 503]) {
    ctx.evidence = async () => { throw Object.assign(Error(marker), { httpStatus: status }); };
    await assert.rejects(api.prepareReport(ctx), (e) => !e.message.includes(marker) && /service|source|access/i.test(e.message));
  }
  const controller = new AbortController();
  ctx.signal = controller.signal;
  ctx.evidence = async () => { controller.abort(); return {}; };
  await assert.rejects(api.prepareReport(ctx), /closed|cancel/i);
});

test("all full formats identify project scope, effective identity modules and unique recorded checks", async () => {
  const { api, model, ctx, request, saved } = await sample();
  const { ownersOf, architectureFor } = await import("../gui/web/project-model.mjs");
  model.iam = "standalone";
  ctx.services = ownersOf(model);
  ctx.a = architectureFor(model, ctx.services);
  ctx.a.requirements.push({ ...request, id: "OPS-PRINT-ALSO" });
  const linked = api.projectReport(ctx, saved);
  assert.equal(linked.counts.requirements, 2);
  assert.equal(linked.counts.checks, 1);
  assert.equal(linked.counts.observations, 2);
  const identity = linked.sections.find((s) => s.title === "Service catalogue").body.find((r) => r[0] === "identity");
  assert.ok(identity.includes("users, roles, sessions"));
  for (const r of ctx.a.requirements) r.test = r.operation = "";
  const declared = api.projectReport(ctx);
  for (const format of ["html", "md", "csv", "json"]) {
    const output = api.serializeReport(linked, format);
    assert.ok(output.includes(linked.project.id));
    assert.match(output, /Design with saved API checks/);
    if (format === "csv") assert.match(output, /"Linked results","Distinct checks"/);
    if (format === "html" || format === "md") assert.match(output, /2 linked results · 1 distinct check\b/);
    assert.match(api.serializeReport(declared, format), /Design only/);
    assert.doesNotMatch(output, /release approved|deployment verified/i);
  }
});

test("design and source dictionaries agree on restricted fields and omit private reference details", async () => {
  const { api, ctx, saved } = await sample();
  const { publicField } = require("../gui/workspace-architecture");
  const fields = ctx.modules[0].fields;
  fields[0].type = "encrypted";
  fields[1].type = "secret";
  const ref = ctx.modules.find((m) => m.name === "item1").fields.find((f) => f.type === "ref");
  Object.assign(ref, { updatable: false, arg: "private-reference" });
  const draft = api.projectReport(ctx, saved);
  ctx.modules = ctx.modules.map((m) => ({ ...m, fields: m.fields.map(publicField) }));
  const source = api.projectReport(ctx, saved);
  const dictionary = (report) => report.sections.find((s) => s.title === "Database dictionary").body;
  assert.deepEqual(dictionary(draft).filter((row) => row[5] === "Restricted").map((r) => r[2]), ["label", "rating", "itemId"]);
  assert.deepEqual(dictionary(draft), dictionary(source));
  for (const type of ["json", "html", "md"]) assert.doesNotMatch(api.serializeReport(draft, type), /private-reference/);
});

test("the guide distinguishes each service's runtime, storage review, IAM placement and recovery boundaries", async () => {
  const { api, model, ctx, saved } = await sample();
  const { ownersOf, architectureFor } = await import("../gui/web/project-model.mjs");
  model.iam = "standalone";
  model.iamRuntime = "node";
  model.iamDatabase = "sqlite";
  model.serviceProfiles = [
    { name: "beta", runtime: "node", database: "mongodb" },
    { name: "charlie", runtime: "go", database: "mongodb" },
  ];
  ctx.services = ownersOf(model);
  ctx.a = architectureFor(model, ctx.services);
  const report = api.projectReport(ctx, saved);
  const rows = report.sections.find((s) => s.title === "Service checks")?.body;
  assert.equal(rows?.length, ctx.services.length);
  const service = (name) => rows.find((r) => r[0] === name).join(" ");
  assert.match(service("alpha"), /postgres.*kimepop-go doctor.*kimepop-go test.*kimepop-go migrate diff.*SQL/);
  assert.match(service("beta"), /mongodb.*kimepop doctor.*npm test.*kimepop migrate diff.*document/i);
  assert.match(service("charlie"), /mongodb.*kimepop-go doctor.*kimepop-go test.*kimepop-go migrate diff.*document/i);
  assert.doesNotMatch(service("beta") + service("charlie"), /SQL statements|Review the SQL|apply SQL/i);
  assert.match(service("identity"), /sqlite.*Users & authentication.*Set up administrator/);
  assert.doesNotMatch(service("alpha") + service("beta"), /Set up administrator/);
  const guide = report.sections.find((s) => s.title === "Project guide").body.flat().join(" ");
  assert.match(guide, /Database connections/);
  assert.match(guide, /Migrations & backfills.*Review schema/);
  assert.match(guide, /Check source status/);
  assert.match(guide, /Backups & restore.*Restore copy/);
  for (const type of ["json", "html", "md"]) assert.match(api.serializeReport(report, type), /Service checks/);
});

test("a report distinguishes same-name modules and archived declarations by stable owner and module IDs", async () => {
  const { api, ctx, saved } = await sample();
  const owner = ctx.a.services.find((s) => s.name === "alpha");
  const module = ctx.a.resources.find((m) => m.service === owner.name && m.name === "entry");
  module.archived = true;
  const report = api.projectReport(ctx, saved);
  const catalogue = report.sections.find((s) => s.title === "Module catalogue");
  assert.equal(catalogue?.body.length, report.counts.modules);
  assert.ok(catalogue.body.some((r) => r.includes(owner.id) && r.includes(module.id) && r.includes("Archived")));
  assert.ok(catalogue.body.some((r) => r.includes("entry") && r.includes("beta") && r.includes("Active")));
  for (const type of ["json", "html", "md"]) {
    const output = api.serializeReport(report, type);
    assert.ok(output.includes(module.id) && output.includes(owner.id));
  }
});

test("declared architecture, integrations, workflows and permissions remain separate from runtime assertions", async () => {
  const { api, ctx, saved } = await sample();
  const { connection, checkedProject } = await import("../gui/web/project-links.mjs");
  const beta = ctx.modules.find((m) => m.service === "beta" && m.name === "entry");
  beta.statuses = ["draft", "published"];
  beta.behavior = {
    transitions: { draft: ["published"], published: [] },
    workflowPolicy: { rules: [{ id: "approval", when: { eq: "private-rule" } }] },
    customActions: { post: { permission: "entry:post", assign: { label: "private-value" } } },
    permissions: { create: "billing:create" },
  };
  const link = { ...connection(ctx, "alpha", "beta"), enabled: true,
    mappings: [{ from: "label", to: "label", type: "string", required: false, transform: "copy" }] };
  ctx.a = checkedProject(ctx, link);
  const report = api.projectReport(ctx, saved);
  const table = (title) => report.sections.find((s) => s.title === title).body;
  const states = new Set(table("System architecture").map((r) => r.at(-1)));
  assert.deepEqual(states, new Set(["Declared", "Proposed", "Unresolved"]));
  assert.deepEqual(table("Integration catalogue"), [
    [link.id, "alpha / entry", "beta / entry", "rest", link.trigger, link.path, "billing:create", 1, "Enabled"],
  ]);
  assert.deepEqual(table("Workflow definitions"), [["beta / entry", "draft, published", "draft → published", "approval"]]);
  assert.ok(table("API operations").some(([m, segment, ops]) => m === "beta / entry" && segment === "entries" && ops.includes("post")));
  assert.ok(table("Operation permissions").some(([m, op, grant]) => m === "beta / entry" && op === "post" && grant === "entry:post"));
  assert.equal(table("Test results").length, 1);
  for (const type of ["json", "html", "md"]) assert.doesNotMatch(api.serializeReport(report, type), /private-rule|private-value/);
});
