const test = require("node:test");
const assert = require("node:assert/strict");

async function tools() {
  const editor = await import("../gui/web/design.mjs");
  const files = await import("../gui/web/design-import.mjs");
  const design = () => ({
    ...editor.starter(),
    name: "orders",
    database: "sqlite",
    nodeDatabase: "sqlite",
  });
  return { ...editor, ...files, design };
}

function portableSetup(runtime = "go") {
  return {
    version: 1,
    generator: runtime === "node" ? "kimepop" : "kimepop-go",
    database: "sqlite",
    environments: [
      { name: "development", settings: ["API_PREFIX", "DATABASE_URL"], checks: ["tests", "integration"] },
      { name: "testing", settings: ["LOG_LEVEL"], checks: ["integration"] },
      { name: "staging", settings: ["AUTH_MODE"], checks: [] },
      { name: "production", settings: ["PORT"], checks: [] },
    ],
  };
}

test("portable service settings keep the reviewed generator, environments and test tasks under aliases", async () => {
  const { design, projectModel, plan, combineDesigns, stageImport, readDesign, moduleSpec, field } =
    await tools();
  const a = design(),
    b = {
      ...design(),
      runtime: "node",
      name: "dispatch",
      modules: [
        {
          ...moduleSpec("shipment"),
          fields: [field("label")],
        },
      ],
    };
  const staged = [a, b].map((d) => {
    d.architecture = projectModel.architectureFor(d);
    d.architecture.services[0].setup = portableSetup(d.runtime);
    return stageImport(JSON.stringify(d));
  });
  const saved = structuredClone(staged);
  const reviewed = combineDesigns(staged, { names: { [staged[1].services[0].id]: "warehouse" } });
  const merged = readDesign(JSON.stringify(reviewed.design));
  const a2 = merged.architecture;
  assert.deepEqual(projectModel.architectureFor(merged), a2);
  assert.deepEqual(plan(merged).architecture, a2);
  assert.deepEqual(
    a2.services.map((s) => [s.name, s.setup]),
    [
      ["orders", portableSetup()],
      ["warehouse", portableSetup("node")],
    ],
  );
  assert.deepEqual(staged, saved);
  const files = require("../gui/architecture").architectureFiles(projectModel.ownersOf(merged), a2);
  assert.deepEqual(JSON.parse(files["project.kimepop.json"]), a2);
});

test("portable setup rejects arbitrary values, mismatched targets, duplicate keys and executable release checks", async () => {
  const { design, projectModel, readDesign, stageImport } = await tools();
  const d = design();
  d.architecture = projectModel.architectureFor(d);
  const owner = d.architecture.services[0];
  for (const bad of [
    undefined,
    {},
    null,
    { ...portableSetup(), version: 2 },
    { ...portableSetup(), generator: "kimepop" },
    { ...portableSetup(), database: "postgres" },
    { ...portableSetup(), secret: "sample-value" },
    { ...portableSetup(), environments: [] },
    ...[
      (p) => p.environments.push(p.environments[0]),
      (p) => p.environments[0].settings.push("API_PREFIX"),
      (p) => p.environments[0].settings.push("JWT_SECRET"),
      (p) => p.environments[0].settings.push("MONGO_URI"),
      (p) => p.environments[0].settings.push({ name: "PORT", value: "sample-value" }),
      (p) => (p.environments[0].values = { API_PREFIX: "sample-value" }),
      (p) => p.environments[0].checks.push("tests"),
      (p) => p.environments[0].checks.push("deploy"),
      (p) => p.environments[0].checks.push(["tests"]),
      (p) => (p.environments[0].name = "qa"),
      (p) => p.environments[2].checks.push("tests"),
      (p) => p.environments[3].checks.push("integration"),
    ].map((edit) => {
      const p = portableSetup();
      edit(p);
      return p;
    }),
  ]) {
    if (bad === undefined) {
      delete owner.setup;
      assert.equal(stageImport(JSON.stringify(d)).services.length, 1);
      continue;
    }
    owner.setup = bad;
    const file = JSON.stringify(d);
    for (const load of [readDesign, stageImport])
      assert.throws(
        () => load(file),
        (e) =>
          !e.message.includes("sample-value") &&
          /setup|service|profile|test|generator|database|setting|environment/i.test(e.message),
      );
    assert.throws(() =>
      require("../gui/architecture").architectureFiles(projectModel.ownersOf(d), d.architecture),
    );
  }
});

test("renaming an owner cannot split a shared deployment group named for that service", async () => {
  const { design, projectModel, combineDesigns, stageImport, field, moduleSpec } = await tools();
  const a = design();
  a.modules.push({ ...moduleSpec("dispatch"), fields: [field("code")], service: "pack" });
  a.architecture = projectModel.architectureFor(a);
  a.architecture.services[1].unit = "orders";
  const b = { ...design(), name: "warehouse" };
  const [first, second] = [a, b].map((x) => stageImport(JSON.stringify(x)));
  const result = combineDesigns([first, second], { names: { [first.services[0].id]: "purchase" } });
  assert.deepEqual(
    result.design.architecture.services.slice(0, 2).map((s) => s.unit),
    ["orders", "orders"],
  );
});

test("a reviewed portable setup shows the affected environment, setting and every local task", async () => {
  const { design, projectModel } = await tools();
  const a = projectModel.architectureFor(design());
  const b = structuredClone(a);
  b.services[0].setup = portableSetup();
  const additions = projectModel.catalogueChanges(a, b).join(" ");
  assert.match(
    additions,
    /orders.*kimepop-go.*Development.*API_PREFIX.*DATABASE_URL.*Run tests.*Run integration tests/s,
  );
  assert.match(additions, /Production.*PORT/s);
  const c = structuredClone(b);
  c.services[0].setup.environments.splice(2, 1);
  assert.match(projectModel.catalogueChanges(b, c).join(" "), /Staging.*AUTH_MODE.*→.*Production/s);
  assert.deepEqual(projectModel.catalogueChanges(c, structuredClone(c)), []);
});

test("incompatible enterprise profiles, duplicate contracts and overlapping normalized grants keep the originals intact", async () => {
  const { design, projectModel, combineDesigns, stageImport, field, moduleSpec } = await tools();
  const stage = (entry) => stageImport(JSON.stringify(entry));
  const first = stage(design());
  const duplicate = design();
  duplicate.modules.push({ ...moduleSpec("product"), fields: [field("code")] });
  assert.throws(() => stage(duplicate), /module name is already in use/);
  const other = stage({ ...design(), name: "contacts", enterprise: true });
  assert.throws(() => combineDesigns([first, other]), /compatible enterprise/);
  const contract = (source, target) => {
    const input = {
      ...design(),
      name: source,
      modules: [
        { ...moduleSpec("order"), fields: [field("code", "string", true), field("count", "integer")] },
        {
          ...moduleSpec("invoice"),
          service: target,
          fields: [field("reference", "string", true), field("quantity", "integer")],
        },
      ],
    };
    input.architecture = projectModel.architectureFor(input);
    input.architecture.integrations.push({
      ...require("./fixtures/service-links.json").integrations[0],
      source,
      target,
    });
    return stage(input);
  };
  const orders = contract("orders", "invoicing");
  const tasks = contract("tasks", "billing");
  const saved = JSON.stringify([orders, tasks]);
  assert.throws(() => combineDesigns([orders, tasks]), /Contract record-invoice is repeated/);
  assert.equal(JSON.stringify([orders, tasks]), saved);
  const implicit = stage({
    ...design(),
    name: "billing",
    runtime: "node",
    modules: [{ ...moduleSpec("invoices"), fields: [field("label")] }],
  });
  const explicit = stage({
    ...design(),
    iam: "embedded",
    modules: [
      {
        ...moduleSpec("receipt"),
        fields: [field("label")],
        behavior: { permissions: { read: "invoice:read" } },
      },
    ],
  });
  assert.throws(() => combineDesigns([explicit, implicit]), /Permission invoice:read overlaps/);
  const corrected = structuredClone(explicit.design);
  corrected.modules[0].behavior.permissions.read = "receipt:read";
  assert.equal(combineDesigns([stage(corrected), implicit]).services.length, 2);
  assert.equal(explicit.design.modules[0].behavior.permissions.read, "invoice:read");
});

test("a saved setup cannot refer to a different database from its known source service", async (t) => {
  const { design, projectModel } = await tools();
  const d = design(),
    a = projectModel.architectureFor(d);
  const fs = require("node:fs"),
    path = require("node:path");
  const root = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "kp-portable-mismatch-"));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  a.services[0].setup = portableSetup();
  const file = path.join(root, "project.kimepop.json");
  const original = JSON.stringify(a);
  fs.writeFileSync(file, original);
  const read = (members) =>
    require("../gui/workspace-architecture").record(
      root,
      members,
      require("node:crypto").createHash("sha256"),
    );
  const [owner] = projectModel.ownersOf(d);
  assert.equal(read([owner]).drift, false);
  assert.equal(read([]).drift, true);
  assert.throws(() => read([{ ...owner, database: "mysql" }]), /project record/);
  assert.equal(fs.readFileSync(file, "utf8"), original);
});

test("a setup cannot silently switch generator or disappear when the identity owner or its database changes", async () => {
  const { design, projectModel, checkProject, checkModuleGroup, plan } = await tools();
  const d = { ...design(), iam: "standalone" };
  d.architecture = projectModel.architectureFor(d);
  const identity = d.architecture.services.find((s) => s.name === "identity");
  identity.setup = portableSetup();
  checkProject(d);
  const snapshot = structuredClone(d);
  for (const patch of [
    { iamDatabase: "mysql" },
    { iamRuntime: "node" },
    { iam: "embedded" },
    { database: "postgres" },
  ]) {
    const edited = { ...d, ...patch };
    assert.throws(() => checkProject(edited), /identity.+Project catalogue/);
    assert.throws(() => checkModuleGroup(edited), /identity.+Project catalogue/);
  }
  assert.deepEqual(d, snapshot);
  delete identity.setup;
  checkProject({ ...d, iam: "embedded" });
  checkProject({ ...d, iamDatabase: "mysql" });
  assert.equal(plan({ ...d, iamDatabase: "mysql" }).iamDatabase, "mysql");
});

test("standalone identity metadata agrees with the generated service for each default and override", async () => {
  const { design, servicePlans, plan, projectModel, stageImport } = await tools();
  for (const runtime of ["node", "go"])
    for (const issuer of ["node", "go"])
      for (const db of ["sqlite", "postgres", "mysql", "mongodb"])
        for (const explicit of [undefined, "mysql"]) {
          const input = {
            ...design(),
            runtime,
            iam: "standalone",
            nodeDatabase: db,
            database: db,
            ...(runtime !== issuer && { iamRuntime: issuer }),
            ...(explicit && { iamDatabase: explicit }),
          };
          const expected =
            explicit || (issuer === "node" ? "mongodb" : db === "sqlite" ? "sqlite" : "postgres");
          const staged = stageImport(JSON.stringify(input));
          const views = [
            projectModel.ownersOf(staged.design),
            servicePlans(plan(staged.design)),
            staged.services,
          ];
          for (const view of views) {
            const [owner] = view.filter((s) => s.name === "identity");
            assert.equal(owner.runtime, issuer);
            assert.equal(owner.database, expected, runtime + " owner and " + issuer + " issuer on " + db);
          }
        }
});

test("legacy database omissions are distinguishable from explicit malformed settings", async () => {
  const { design, stageImport, readDesign } = await tools();
  const d = { ...design(), runtime: "node" };
  const explicit = stageImport(JSON.stringify(d));
  assert.deepEqual(explicit.defaults, []);
  delete d.nodeDatabase;
  const legacy = stageImport(JSON.stringify(d));
  assert.equal(legacy.services[0].database, "mongodb");
  assert.deepEqual(legacy.defaults, ["Node.js database · MongoDB"]);
  const preset = { ...d, iam: "standalone", nodeDatabase: "mysql" };
  const issuer = stageImport(JSON.stringify(preset));
  assert.deepEqual(issuer.defaults, ["Identity database · MongoDB"]);
  for (const invalid of [null, "", true, "unknown"]) {
    const file = JSON.stringify({ ...d, nodeDatabase: invalid });
    assert.throws(() => readDesign(file), /database|design/);
    assert.throws(() => stageImport(file), /database|design/);
  }
});

test("IAM password-change policy survives review without exempting private defaults", async () => {
  const { checkPortableValues, field, readDesign, design } = await tools();
  const flag = { ...field("mustChangePassword", "boolean"), options: { default: false } };
  const users = { domain: "iam", name: "users", statuses: [], fields: [flag] };
  const check = (input) => checkPortableValues({ modules: [input] });
  for (const runtime of ["go", "node"]) {
    const input = { ...design(), runtime, modules: [users] };
    assert.equal(readDesign(JSON.stringify(input)).modules[0].fields[0].options.default, false);
  }
  for (const changed of [
    { ...users, domain: "" },
    { ...users, name: "accounts" },
    { ...users, fields: [{ ...flag, name: "apiToken" }] },
    { ...users, fields: [{ ...flag, array: true }] },
    { ...users, fields: [{ ...flag, options: { default: "false" } }] },
    { ...users, fields: [{ ...flag, options: { default: false, sensitive: true } }] },
    { ...users, fields: [{ ...flag, type: "secret" }] },
    { ...users, fields: [{ ...flag, type: "string", options: { default: "sample-value" } }] },
    { ...users, fields: [{ ...field("policy", "object"), properties: [flag] }] },
  ]) assert.throws(() => check(changed), /sensitive defaults/);
});

test("credential-shaped field defaults and environment settings cannot enter ordinary or combined designs", async () => {
  const { design, stageImport, readDesign } = await tools();
  const d = design();
  for (const material of [
    { ...d, env: { SERVICE_PORT: "unused" } },
    { ...d, credentials: { display: "unused" } },
    {
      ...d,
      modules: [
        {
          ...d.modules[0],
          fields: [{ ...d.modules[0].fields[0], name: "clientSecret", options: { default: "sample-value" } }],
        },
      ],
    },
    {
      ...d,
      modules: [
        {
          ...d.modules[0],
          fields: [{ ...d.modules[0].fields[0], options: { default: "authorization: sample-value" } }],
        },
      ],
    },
  ])
    for (const load of [readDesign, stageImport]) {
      assert.throws(
        () => load(JSON.stringify(material)),
        (error) =>
          /private|sensitive|credentials|portable/i.test(error.message) &&
          !/sample-value|unused/.test(error.message),
      );
    }
  // Names can describe legitimate protected fields. Only a fixed value is unsafe.
  const safe = design();
  safe.modules[0].fields[0].name = "clientSecret";
  assert.equal(stageImport(JSON.stringify(safe)).design.modules[0].fields[0].name, "clientSecret");
});
