const test = require("node:test");
const assert = require("node:assert/strict");

test("field routes identify exactly one property through object arrays, without guessing a sibling", async () => {
  const { resolveFieldPath } = await import("../gui/web/project-model.mjs");
  const zone = { name: "zone", type: "string" };
  const billing = { name: "billing", type: "object", properties: [zone] };
  const items = { name: "items", type: "object", array: true, properties: [zone, billing] };
  const m = { fields: [zone, items] };
  assert.deepEqual(resolveFieldPath(m, "zone"), [0]);
  assert.deepEqual(resolveFieldPath(m, "items.zone"), [1, 0]);
  assert.deepEqual(resolveFieldPath(m, "items.billing.zone"), [1, 1, 0]);
  for (const name of [
    "",
    "items.",
    "items..zone",
    "items[0].zone",
    "items.missing.zone",
    "items.billing.Zone",
    "items.zone.x",
    "constructor",
    "toString",
    undefined,
  ])
    assert.equal(resolveFieldPath(m, name), null);
  assert.equal(resolveFieldPath({}, "zone"), null);
  assert.equal(resolveFieldPath({ fields: [items, items] }, "items.billing"), null);
  assert.equal(resolveFieldPath({ fields: [{ ...items, type: "string" }] }, "items.zone"), null);
  billing.properties.push(zone);
  assert.equal(resolveFieldPath(m, "items.billing.zone"), null);
});

async function project() {
  const { scenario } = await import("../examples/designer/scenario.mjs");
  const { topology } = await import("../gui/web/project-model.mjs");
  const d = scenario();
  const a = d.architecture;
  const [A, B, C, D, E, F, G, H] = a.services.map((s) => s.id);
  const beta = a.resources.find((m) => m.service === "beta" && m.name === "entry");
  const link = (from, to, id, changes = {}) => {
    const relation = {
      ...a.relations[0],
      id: require("node:crypto").randomUUID(),
      contract: id,
      from,
      to,
      resource: "",
      field: "",
      ...changes,
    };
    a.relations.push(relation);
    return relation;
  };
  return { a, graph: () => topology(a), A, B, C, D, E, F, G, H, link, beta };
}

test("an unmapped contract limits the first hop to its own caller, including parallel routes and cycles", async () => {
  const { a, graph, A, B, C, D, E, F, link } = await project();
  const selected = link(D, B, "documents");
  link(F, B, "filing");
  link(E, D, "claims");
  link(E, D, "claims-audit");
  link(B, E, "documents-ack");
  const result = graph().trace(B, { edge: selected.id });
  assert.deepEqual(
    result.changes.map((x) => x.id),
    [D, E],
  );
  assert.deepEqual(
    result.changes.map((x) => x.depth),
    [1, 2],
  );
  assert.deepEqual(
    result.paths(E).items.map((steps) => steps.map((e) => e.contract)),
    [
      ["claims", "documents"],
      ["claims-audit", "documents"],
    ],
  );
  assert.deepEqual(
    result.links.map((e) => e.contract),
    ["documents", "claims", "claims-audit"],
  );
  assert.equal(result.boundary.length, 0);
  assert.equal(result.unmapped.length, 0);
  assert.deepEqual(
    graph()
      .trace(B, { edge: a.relations[0].id })
      .changes.map((x) => x.id),
    [A, C],
  );
  assert.deepEqual(graph().trace(B, { edge: "missing" }).changes, []);
});

test("field and module scope never borrow a field ID from another resource or turn missing mappings into consumers", async () => {
  const { a, graph, A, B, C, D, E, F, G, H, link, beta } = await project();
  const other = { ...beta, name: "other", id: require("node:crypto").randomUUID() };
  a.resources.push(other);
  const sameLeaf = link(D, B, "other-module", { resource: other.id, field: other.fields.rating });
  const bare = link(F, B, "unknown");
  const noField = link(G, B, "whole-record", { resource: beta.id });
  link(H, B, "label", { resource: beta.id, field: beta.fields.label });
  const result = graph().trace(B, { resource: beta.id, id: beta.fields.rating });
  assert.deepEqual(
    result.changes.map((x) => x.id),
    [A, C],
  );
  assert.deepEqual(
    result.unmapped.map((x) => x.id),
    [bare.id, noField.id],
  );
  assert.deepEqual(
    result.boundary.map((x) => x.from),
    [E],
  );
  const moduleResult = graph().trace(B, { resource: beta.id });
  assert.deepEqual(
    moduleResult.changes.map((x) => x.id),
    [A, G, H, C],
  );
  assert.deepEqual(
    moduleResult.unmapped.map((x) => x.id),
    [bare.id],
  );
  assert.ok(!moduleResult.unmapped.includes(sameLeaf));
  assert.deepEqual(
    graph()
      .trace(B, { resource: beta.id, id: beta.fields.label })
      .changes.map((x) => x.id),
    [H],
  );
});

test("a proposal or disabled contract stops a trace and preserves evidence of a missing decision", async () => {
  const { a, graph, A, B, link, C, D } = await project();
  const pending = link(C, B, "design", { proposal: true });
  link(D, C, "further");
  const trace = graph().trace(B, { edge: pending.id });
  assert.deepEqual(trace.changes, []);
  assert.deepEqual(
    trace.boundary.map((x) => x.id),
    [pending.id],
  );
  a.integrations.push({
    id: "disabled",
    source: "alpha",
    target: "beta",
    targetModule: "entry",
    protocol: "api",
    enabled: false,
    mappings: [{ to: "rating" }],
  });
  const disabled = graph().trace(B, { edge: "disabled" });
  assert.deepEqual(disabled.changes, []);
  assert.equal(disabled.boundary[0].from, A);
  assert.equal(disabled.boundary[0].status, "Disabled");
});

test("fan-in counts a consumer once and keeps distinct shortest paths with an explicit display limit", async () => {
  const { graph, A, B, C, D, E, F, link } = await project();
  link(D, B, "four");
  link(F, A, "via-alpha");
  link(F, D, "via-delta");
  link(E, F, "branch");
  const impact = graph().trace(B);
  assert.equal(impact.changes.filter((x) => x.id === F).length, 1);
  assert.deepEqual(
    impact.paths(F).items.map((path) => path.map((e) => e.contract)),
    [
      ["via-alpha", "place"],
      ["via-alpha", "reserve"],
      ["via-delta", "four"],
    ],
  );
  assert.equal(impact.paths(F, 2).items.length, 2);
  assert.equal(impact.paths(F, 2).limited, true);
  assert.throws(() => impact.paths(F, -1), RangeError);
  assert.throws(() => impact.paths(F, Infinity), RangeError);
  assert.equal(impact.paths(E).items.length, 3);
  assert.equal(impact.paths(F).limited, false);
  assert.deepEqual(
    impact.paths(C).items.map((path) => path.length),
    [2, 2],
  );
  assert.deepEqual(impact.paths(B), { items: [], limited: false });
});

test("local index impact exposes declaration order only, with private, inherited and locked coverage omitted", async () => {
  const { impactIndexes } = await import("../gui/web/domain.mjs");
  const m = {
    name: "entry",
    fields: [
      { name: "rating", type: "integer", options: { index: true, default: 6 } },
      { name: "code", type: "string", options: { unique: true } },
      { name: "confined", type: "string", readPermission: "entry:inspect", options: { index: true } },
      { name: "subtotal", type: "integer", options: { index: true } },
      { name: "internalId", type: "string", options: { unique: true } },
      { name: "alias", type: "string", options: { index: true, sensitive: true } },
      { name: "hidden", type: "string", options: { index: true, inList: false } },
      { name: "accessToken", type: "string", options: { index: true } },
    ],
    lockedIndexes: ["subtotal"],
    lockedColumns: ["internalId"],
    behavior: {
      indexes: [
        { fields: { rating: -1, code: 1 }, options: { unique: true } },
        { fields: { code: 1, confined: 1 } },
        { fields: { accessToken: 1 } },
        { fields: { alias: 1 } },
        { fields: { hidden: -1 } },
        { fields: { subtotal: 1 } },
        { fields: { missing: 1 } },
        { fields: { internalId: -1 } },
      ],
    },
  };
  assert.deepEqual(impactIndexes(m), [
    { fields: { rating: 1 }, unique: false, origin: "field" },
    { fields: { code: 1 }, unique: true, origin: "field" },
    { fields: { rating: -1, code: 1 }, unique: true, origin: "index" },
  ]);
  for (const locks of [
    { domain: "iam" },
    { lockedViews: ["indexes"] },
    { accessRules: [{}] },
    { behavior: { contextPolicy: { version: 1 } } },
    { name: "users" },
    { iam: true },
  ]) {
    assert.deepEqual(impactIndexes({ ...m, ...locks }), []);
  }
});

for (const runtime of ["go", "node"])
  test(runtime + " source reopens with public index metadata at the correct owner", async (t) => {
    const { fixture } = require("./fixtures/database-review.cjs");
    const { root, cli } = fixture(t, runtime, "index-pair", "sqlite");
    const project = require("../gui/project");
    const workspace = project(root, cli);
    const { design, revision } = workspace.read();
    const survey = design.modules.find((m) => m.name === "crmSurvey");
    survey.fields.find((f) => f.name === "code").options = { index: true };
    survey.behavior = {
      ...survey.behavior,
      indexes: [{ fields: { rating: -1, code: 1 }, options: { unique: true } }],
    };
    workspace.apply((await workspace.review(revision, design)).id);
    const snap = project.workspaceSummary(root);
    const services = [
      { name: design.name, owns: design.modules.map((m) => m.name), runtime, database: "sqlite" },
    ];
    const graph = require("../gui/workspace-architecture").projectView({
      view: { services, revision: snap.revision },
      sources: new Map([[design.name, { snap }]]),
      metadata: {},
    });
    assert.deepEqual(graph.modules.find((m) => m.name === "crmSurvey").impactIndexes, [
      { fields: { code: 1 }, unique: false, origin: "field" },
      { fields: { rating: -1, code: 1 }, unique: true, origin: "index" },
    ]);
    assert.ok(!graph.modules.find((m) => m.name === "crmRecord").impactIndexes?.length);
    assert.equal(snap.revision, workspace.read().revision);
  });
