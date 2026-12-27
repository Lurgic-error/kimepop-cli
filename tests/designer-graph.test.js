const test = require("node:test"),
  assert = require("node:assert/strict");
test("proposed contracts and scoped names survive generation and preserve provenance", async () => {
  const { scenario } = await import("../examples/designer/scenario.mjs");
  const { servicePlans, readDesign, plan } = await import("../gui/web/design.mjs");
  const { topology } = await import("../gui/web/project-model.mjs");
  const d = readDesign(JSON.stringify(scenario()));
  const groups = servicePlans(plan(d));
  assert.equal(groups.length, 13);
  assert.equal(groups[0].modules.length, 25);
  assert.equal(d.modules.length, 37);
  const a = d.architecture;
  const g = topology(a);
  const [A, B, C, D] = a.services.map((s) => s.id);
  assert.deepEqual(
    g.path(A, D).map((x) => x.contract),
    ["place", "order.sent"],
  );
  assert.equal(g.path(D, A), null);
  assert.deepEqual(new Set(g.walk(B, "in").map((x) => x.id)), new Set([A, C]));
  assert.equal(g.edges.filter((e) => e.from === A && e.to === B).length, 2);
  assert.ok(g.edges.some((e) => e.status === "Unresolved"));
  assert.equal(g.edges.filter((e) => e.status === "Proposed").length, 1);
  const broken = structuredClone(d);
  broken.architecture.relations[0].from = B;
  assert.throws(() => readDesign(JSON.stringify(broken)));
});

test("source reorder of modules and fields is not project drift", async () => {
  const { scenario } = await import("../examples/designer/scenario.mjs");
  const d = scenario(),
    services = require("../gui/web/project-model.mjs").ownersOf(d);
  const view = { services, revision: "test" };
  const sources = new Map(
    services.map((s) => [
      s.name,
      { snap: { design: { modules: d.modules.filter((m) => (m.service || d.name) === s.name).reverse() } } },
    ]),
  );
  const graph = require("../gui/workspace-architecture").projectView({
    view,
    sources,
    metadata: { architecture: d.architecture },
  });
  assert.equal(graph.drift, false);
});

test("workspace graph reads share the validated summary but retain field details", async () => {
  const fs = require("node:fs"),
    os = require("node:os"),
    path = require("node:path");
  const module = require("../gui/project");
  const service = require("../gui/service-workspace");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "test-map-"));
  const original = module.workspaceSummary;
  let reused = false;
  try {
    const dir = path.join(root, "services", "catalog");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(root, "services.json"),
      JSON.stringify({
        services: [
          {
            name: "catalog",
            owns: ["entry"],
            runtime: "go",
            database: "sqlite",
            port: 3400,
            identity: false,
          },
        ],
      }),
    );
    const design = {
      runtime: "go",
      database: "sqlite",
      name: "catalog",
      modules: [{ name: "entry", fields: [{ name: "label", type: "string" }] }],
    };
    module.workspaceSummary = (root, prior) => {
      if (prior) reused = true;
      return { revision: "example", design };
    };
    const ws = service(root);
    const { revision } = ws.read();
    assert.equal(ws.graph({ revision }).modules[0].fields[0].name, "label");
    assert.ok(reused);
  } finally {
    module.workspaceSummary = original;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
