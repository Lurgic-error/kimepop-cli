const test = require("node:test");
const assert = require("node:assert/strict");

async function fixture() {
  const model = await import("../gui/web/design.mjs");
  const imports = await import("../gui/web/design-import.mjs");
  const { starter, projectModel, field, moduleSpec } = model;
  const first = starter();
  first.database = first.nodeDatabase = "sqlite";
  first.architecture = projectModel.architectureFor(first);
  const second = {
    ...first,
    name: "dispatch",
    runtime: "node",
    modules: [moduleSpec("shipment"), moduleSpec("shipment/line")],
    architecture: undefined,
  };
  second.modules[0].fields.push(field("code", "string", true));
  second.modules[0].statuses = ["pending", "sent"];
  second.modules[0].behavior = {
    permissions: { read: "dispatch:view" },
    initialStatus: "pending",
    transitions: { pending: ["sent"], sent: [] },
  };
  second.modules[1].fields.push(field("label"));
  second.architecture = projectModel.architectureFor(second);
  second.architecture.services[0].owner = "Logistics";
  second.architecture.services[0].domains = ["Deliveries"];
  second.architecture.services[0].unit = "West";
  second.architecture.resources[1].archived = true;
  second.architecture.requirements = [
    {
      id: "D1",
      service: second.name,
      module: "shipment",
      operation: "find",
      workflow: "pending",
      rule: "",
      test: "read",
      owner: "Logistics",
      criteria: "Find a shipment",
    },
  ];
  const stage = (d) => imports.stageImport(JSON.stringify(d));
  return { first, second, stage, ...model, ...imports };
}

test("100 independently owned designs round-trip without a vertical strip or a 12-file cutoff", async () => {
  const { starter, stage, plan, servicePlans, readDesign, combineDesigns } = await fixture();
  const entries = Array.from({ length: 100 }, (_, i) =>
    stage({
      ...starter(),
      name: "unit-" + i,
      runtime: i % 2 ? "node" : "go",
      database: "sqlite",
      nodeDatabase: "sqlite",
    }),
  );
  const imported = readDesign(JSON.stringify(combineDesigns(entries, { name: "Operations" }).design));
  assert.equal(servicePlans(plan(imported)).length, 100);
  assert.equal(imported.modules.length, 300);
  const { services, resources } = imported.architecture;
  assert.equal(new Set(services.map((s) => s.x + "," + s.y)).size, 100);
  assert.ok(new Set(services.map((s) => s.x)).size >= 3);
  assert.deepEqual(
    services.map((s) => s.id),
    entries.map((e) => e.services[0].id),
  );
  assert.deepEqual(
    resources.map((m) => m.id),
    entries.flatMap((e) => e.design.architecture.resources.map((m) => m.id)),
  );
  assert.throws(() => combineDesigns([...entries, entries.at(-1)]), /repeated project/);
});

test("review a portable workspace with mixed runtimes, service aliases, stable identities and lifecycle metadata", async () => {
  const { first, second, plan, readDesign, stage, combineDesigns } = await fixture();
  const a = stage(first),
    b = stage(second);
  const pair = [a, b],
    before = structuredClone(pair);
  const alias = "distribution";
  const review = combineDesigns(pair, {
    primary: a.design.architecture.project.id,
    name: "Operations",
    names: { [b.services[0].id]: alias },
  });
  const d = readDesign(JSON.stringify(review.design));
  const graph = d.architecture;
  assert.deepEqual(pair, before);
  assert.equal(graph.project.name, "Operations");
  assert.notEqual(graph.project.id, first.architecture.project.id);
  assert.equal(graph.project.profile, "distributed");
  assert.deepEqual(d.serviceProfiles, [{ name: alias, runtime: "node", database: "sqlite" }]);
  assert.deepEqual(graph.requirements, [{ ...second.architecture.requirements[0], service: alias }]);
  const owner = graph.services.find((s) => s.id === b.services[0].id);
  assert.equal(owner.name, alias);
  assert.equal(owner.owner, "Logistics");
  assert.deepEqual(owner.domains, ["Deliveries"]);
  assert.equal(owner.unit, "West");
  assert.notEqual(owner.y, graph.services[0].y);
  assert.deepEqual(
    graph.resources.slice(-2),
    second.architecture.resources.map((m) => ({ ...m, service: alias })),
  );
  assert.deepEqual(
    d.modules.slice(-2),
    second.modules.map((m) => ({ ...m, service: alias })),
  );
  assert.deepEqual(plan(d).architecture, graph);
  assert.deepEqual(
    review.services.map((s) => [s.name, s.port]),
    [
      [first.name, 3100],
      [alias, 3101],
    ],
  );
});

test("service name collisions need an explicit decision and shared module names stay scoped", async () => {
  const { first, stage, combineDesigns, starter, plan } = await fixture();
  const a = stage(first),
    b = stage(starter());
  assert.throws(() => combineDesigns([a, b], {}), /service name.*inventory-api/i);
  const opts = { names: { [b.services[0].id]: "purchasing" } };
  const review = combineDesigns([a, b], opts);
  assert.equal(review.duplicates.length, 3);
  assert.equal(plan(review.design).modules.filter((m) => m.name === "product").length, 2);
  assert.throws(() => combineDesigns([a, a], opts), /repeated|same design|identity/i);
  assert.throws(() => combineDesigns([a, b], { ...opts, primary: "missing" }), /primary/i);
  assert.throws(() => combineDesigns([a, b], { names: { unknown: "other" } }), /unknown|owner/i);
  assert.throws(
    () => combineDesigns([a, b], { names: { [b.services[0].id]: "../folder" } }),
    /service name/i,
  );
  assert.throws(() => combineDesigns([a], {}), /at least two/i);
});

test("combining rejects malformed or privileged inputs and conflicting IDs before any rebinding", async () => {
  const { first, second, stage, stageImport, combineDesigns } = await fixture();
  const a = stage(first);
  const suspect = structuredClone(second);
  suspect.architecture.resources[0].id = first.architecture.resources[0].id;
  assert.throws(() => combineDesigns([a, stage(suspect)], {}), /identity|repeated/i);
  const invalid = structuredClone(second);
  invalid.modules[0].fields[0] = { name: "code", type: "ref", array: false, required: false, arg: "product" };
  assert.throws(() => stage(invalid), /related module|service/i);
  assert.throws(() => stage({ ...second, port: 3220 }), /port/i);
  assert.throws(() => stage({ ...second, session: "do-not-save" }), /portable|credentials|unsupported/i);
  assert.throws(
    () => stage({ ...first, env: { password: "do-not-save" } }),
    /portable|credentials|unsupported/i,
  );
  assert.throws(() => stageImport("not a JSON file"), /valid JSON/i);
  const raw = JSON.stringify(second).replace('"code","type"', '"code","credential":"do-not-save","type"');
  assert.throws(() => stageImport(raw), /credentials|portable|unsupported/i);
  const malformed = structuredClone(second);
  malformed.modules[0].fields[0].options = { default: "password=do-not-save" };
  assert.throws(() => stage(malformed), /credentials|sensitive/i);
});

test("identity, explicit permission and contract conflicts require resolution before commit", async () => {
  const { first, second, stage, combineDesigns, projectModel } = await fixture();
  const a = stage(first);
  second.iam = "embedded";
  const b = stage(second);
  assert.throws(() => combineDesigns([a, b], {}), /identity.*primary|primary.*identity/i);
  const combined = combineDesigns([a, b], { primary: b.design.architecture.project.id });
  assert.equal(combined.design.name, "dispatch");
  assert.equal(combined.design.iam, "embedded");
  assert.equal(combined.services.find((s) => s.identity).name, "dispatch");
  first.iam = "standalone";
  first.architecture = projectModel.architectureFor(first);
  assert.throws(() => combineDesigns([stage(first), b], {}), /one identity|multiple.*identity/i);
  delete first.iam;
  first.architecture = projectModel.architectureFor(first);
  first.modules[0].behavior = { permissions: { read: "dispatch:view" } };
  assert.throws(() => combineDesigns([b, stage(first)], {}), /permission.*dispatch:view/i);
  delete first.modules[0].behavior;
  first.architecture.requirements = [
    { ...second.architecture.requirements[0], service: first.name, module: "product" },
  ];
  assert.throws(() => combineDesigns([b, stage(first)], {}), /requirement.*D1/i);
});

test("service graph and complete versioned integration contracts survive import without changing delivery identity", async () => {
  const { second, stage, combineDesigns, projectModel, moduleSpec, field, blank } = await fixture();
  const d = {
    ...blank(),
    name: "orders",
    database: "sqlite",
    modules: [
      {
        ...moduleSpec("order"),
        fields: [field("code", "string", true), field("count", "integer"), field("sent", "boolean")],
      },
      {
        ...moduleSpec("invoice"),
        service: "invoicing",
        fields: [
          field("reference", "string", true),
          field("quantity", "integer"),
          field("delivered", "boolean"),
        ],
      },
    ],
  };
  d.architecture = projectModel.architectureFor(d);
  const [from, to] = d.architecture.services;
  const resource = d.architecture.resources[1];
  d.architecture.relations = [
    {
      id: crypto.randomUUID(),
      from: from.id,
      to: to.id,
      proposal: true,
      kind: "identifier",
      contract: "Invoices",
      version: "1",
      method: "GET",
      path: "/invoices",
      permission: "",
      description: "Review invoices",
      evidence: "",
      resource: resource.id,
      field: resource.fields.reference,
    },
  ];
  d.architecture.integrations = [structuredClone(require("./fixtures/service-links.json").integrations[0])];
  const a = stage(d),
    b = stage(second);
  const next = combineDesigns([b, a], {}).design;
  assert.deepEqual(next.architecture.integrations, d.architecture.integrations);
  assert.deepEqual(next.architecture.relations, d.architecture.relations);
  assert.throws(
    () => combineDesigns([b, a], { names: { [to.id]: "accounts" } }),
    /contract.*invoicing|invoicing.*contract/i,
  );
});
