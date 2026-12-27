// Round-trip the same design through each entry point and a second workspace
// directory. The only runtime connections here are to a private GUI listener.
const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { setTimeout: delay } = require("node:timers/promises");
const { unzipSync } = require("fflate");
const server = require("../gui/server");
const go = process.env.KIMEPOP_GUI_TEST_GO || process.env.KIMEPOP_GO;
const node = require.resolve("../bin/cli");
const enabled = { skip: process.env.KP_OPERATIONS_LIVE !== "1" || !go, timeout: 300000 };

async function definition() {
  const { blank, moduleSpec, field, projectModel, readDesign } = await import("../gui/web/design.mjs");
  const { combineDesigns, stageImport } = await import("../gui/web/design-import.mjs");
  const services = [
    ["orders", "go", "order", "code", "count"],
    ["invoicing", "node", "invoice", "reference", "quantity"],
  ];
  const designs = services.map(([name, runtime, module, key, value]) => {
    const d = { ...blank(), name, runtime, database: "sqlite", nodeDatabase: "sqlite" };
    const declaration = {
      ...moduleSpec(module),
      fields: [field(key, "string", true), field(value, "integer")],
      statuses: ["draft", "approved"],
      behavior: {
        initialStatus: "draft",
        transitions: { draft: ["approved"], approved: [] },
        permissions: { read: module + ":inspect" },
        workflowPolicy: {
          version: 1,
          rules: [{ id: "positive", condition: { field: value, op: "gt", value: "0" } }],
        },
        scenarios: [
          {
            id: "acceptOne",
            rule: "positive",
            at: "2026-12-24T00:00:00Z",
            facts: { [value]: 1 },
            expected: "allow",
          },
          { id: "requireCount", rule: "positive", at: "2026-12-24T00:00:00Z", facts: {}, expected: "deny" },
        ],
      },
    };
    d.modules = [declaration];
    if (runtime === "go") {
      d.modules.push({ ...moduleSpec("category"), fields: [field("title")] });
      declaration.fields.push({ ...field("categoryId", "ref"), arg: "category" });
    }
    d.modules.push({ ...moduleSpec(module + "/line"), fields: [field("label")] });
    d.architecture = projectModel.architectureFor(d);
    const [s] = d.architecture.services;
    s.domains = [runtime === "go" ? "Sales" : "Accounting"];
    s.unit = "Commerce";
    s.setup = projectModel.serviceSetup(projectModel.ownersOf(d)[0], [
      { name: "development", settings: ["API_PREFIX", "DATABASE_URL"], checks: ["tests", "integration"] },
      { name: "staging", settings: ["AUTH_MODE"], checks: [] },
    ]);
    return stageImport(JSON.stringify(d));
  });
  const { design } = combineDesigns(designs, { name: "Commerce" });
  design.architecture.integrations = structuredClone(require("./fixtures/service-links.json").integrations);
  design.architecture.requirements = [
    ["orders","order","internal/modules/order/hooks.go"],
    ["invoicing","invoice","src/modules/invoice/policies/invoice.policy.js"],
  ].map(([service,module,file])=>({
    id:"Commerce."+module, service, module, operation:"", workflow:"", rule:"", test:"",
    owner:"Finance", criteria:"Review the file before delivery.",
    implementation:{kind:"integration",dependency:"integration:record-invoice@1",
      files:[{path:file,sha256:require("node:crypto").createHash("sha256").update("original business code").digest("hex")}]},
  }));
  return readDesign(JSON.stringify(design));
}

function extract(dir, archive) {
  const records = unzipSync(new Uint8Array(archive));
  for (const [name, data] of Object.entries(records)) {
    const target = path.resolve(dir, name);
    assert.ok(target.startsWith(path.join(dir, "orders") + path.sep));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data, { flag: "wx" });
  }
  return records;
}

test(
  "a mixed design survives both build-design CLIs, ZIP export and a separate workspace with authored files",
  enabled,
  async (t) => {
    const design = await definition();
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-portable-")));
    const old = process.env;
    const env = Object.fromEntries(
      Object.entries(old).filter(([key]) =>
        /^(HOME|PATH|USER|TMPDIR|NODE_PATH|GOMAXPROCS|GOMODCACHE|GOCACHE|GOPROXY|GOFLAGS|GOTOOLCHAIN)$/.test(
          key,
        ),
      ),
    );
    process.env = {
      ...env,
      KIMEPOP_GUI_HOME: path.join(dir, "private"),
      KIMEPOP_GO: go,
      KIMEPOP_NODE_CLI: node,
    };
    t.after(() => {
      process.env = old;
      fs.rmSync(dir, { recursive: true, force: true });
    });
    const input = JSON.stringify(design);
    const source = path.join(dir, "commerce.kimepop.json");
    fs.writeFileSync(source, input, { flag: "wx" });
    let root;
    const host = await server({ port: 0, chooseFolder: async () => root });
    t.after(() => new Promise((done) => host.close(done)));
    const origin = "http://127.0.0.1:" + host.address().port;
    let session = "";
    const post = async (route, body = {}, raw = false) => {
      const result = await fetch(origin + route, {
        method: "POST",
        headers: {
          Origin: origin,
          "Content-Type": "application/json",
          "X-Kimepop-Session": session,
          Connection: "close",
        },
        body: JSON.stringify(body),
      });
      assert.equal(result.status, 200, route + " · " + result.status);
      return raw ? new Uint8Array(await result.arrayBuffer()) : result.json();
    };
    const goVersion = spawnSync(go, ["--version"], { encoding: "utf8", stdio: "pipe" });
    assert.equal(goVersion.status, 0);
    const versions = { orders: goVersion.stdout.trim(), invoicing: require("../package.json").version };
    const verify = async () => {
      session = "";
      session = (await post("/choose")).session;
      const view = await post("/project");
      assert.equal(view.drift, false);
      assert.equal(view.architectureDrift, false);
      assert.deepEqual(view.architecture, design.architecture);
      const graph = await post("/architecture", { revision: view.revision });
      assert.deepEqual(graph.architecture, design.architecture);
      const { files }=await post("/architecture",{revision:view.revision,implementations:true});
      const { compareImplementation, fileIndex }=require("../gui/web/implementation-map.mjs");
      for (const item of design.architecture.requirements) {
        assert.equal(compareImplementation(item,fileIndex(files)).status,"changed",
          "A regenerated template must not be treated as the separately reviewed code");
      }
      for (const [service, name] of [
        ["orders", "order"],
        ["invoicing", "invoice"],
      ]) {
        const state = JSON.parse(
          fs.readFileSync(path.join(root, "services", service, ".kimepop/state.json")),
        );
        assert.equal(state.kimepopVersion, versions[service], "Executable version in " + service);
        assert.ok(
          Object.keys(state.authored).length,
          "Authored-file ownership metadata must travel with " + service,
        );
        const mod = graph.modules.find((m) => m.service === service && m.name === name);
        assert.ok(graph.modules.some((m) => m.service === service && m.name === name + "/line"));
        assert.deepEqual(mod.behavior.transitions.draft, ["approved"]);
        assert.equal(mod.behavior.permissions.read, name + ":inspect");
        assert.equal(mod.behavior.workflowPolicy.rules[0].id, "positive");
        const testPath =
          service === "orders"
            ? "internal/modules/order/scenarios_gen_test.go"
            : "src/modules/invoice/tests/_generated/actions.test.js";
        const generated = fs.readFileSync(path.join(root, "services", service, testPath), "utf8");
        assert.ok(
          generated.includes("acceptOne") && generated.includes("requireCount"),
          "Both generated scenario checks",
        );
      }
      const order = graph.modules.find((m) => m.name === "order");
      assert.equal(order.fields.find((f) => f.name === "categoryId").arg, "category");
      return view;
    };
    let first;
    for (const [engine, exe, args] of [
      ["go", go, []],
      ["node", process.execPath, [node]],
    ]) {
      const file = path.join(dir, engine + ".zip");
      const run = (input, output) =>
        spawnSync(exe, [...args, "build-design", input, "-o", output], {
          cwd: dir,
          timeout: 120000,
          stdio: "pipe",
        });
      const result = run(source, file);
      assert.equal(result.status, 0, engine + " build-design");
      assert.equal(fs.readFileSync(source, "utf8"), input);
      const archive = extract(path.join(dir, engine), fs.readFileSync(file));
      if (first) {
        const keys = new Set([...Object.keys(archive), ...Object.keys(first)]);
        const differences = [...keys].filter(
          (key) => !first[key] || !archive[key] || !Buffer.from(first[key]).equals(archive[key]),
        );
        assert.deepEqual(differences, [], "Both entry points should write every file byte for byte");
      }
      first = archive;
      root = path.join(dir, engine, "orders");
      await verify();
      const malformed = structuredClone(design);
      malformed.architecture.services[0].setup.environments[0].settings.push("JWT_SECRET");
      const invalid = path.join(dir, engine + ".invalid.json"),
        disallowed = path.join(dir, engine + ".invalid.zip");
      fs.writeFileSync(invalid, JSON.stringify(malformed));
      const denied = run(invalid, disallowed);
      assert.ok(denied.status > 0, "Malformed inputs should fail with an ordinary CLI error");
      assert.equal(fs.existsSync(disallowed), false);
      for(const path of ["../hooks.go","internal/modules/category/hooks.go","src/orders.js","internal/modules/order/_generated/routes.go"]) {
        const wrong=structuredClone(design);
        wrong.architecture.requirements[0].implementation.files[0].path=path;
        fs.writeFileSync(invalid,JSON.stringify(wrong));
        assert.ok(run(invalid,disallowed).status>0,"Reject a foreign or invalid source location");
        assert.equal(fs.existsSync(disallowed),false);
      }
    }
    const authored = [
      "services/orders/internal/modules/order/hooks.go",
      "services/invoicing/src/modules/invoice/policies/invoice.policy.js",
    ];
    for (const name of authored) fs.appendFileSync(path.join(root, name), "\n// Keep this local policy.\n");
    const marker = "portable-private-example";
    fs.writeFileSync(path.join(root, "services/invoicing/.env"), "JWT_SECRET=" + marker + "\n");
    const view = await verify();
    const call = (verb, body = {}, raw = false) =>
      post("/service", { action: "operations", verb, ...body }, raw);
    const selection = view.services.map((s) => s.name);
    const review = await call("plan", {
      task: "export",
      selection,
      environment: "development",
      revision: view.revision,
    });
    const { id } = await call("commit", {
      id: review.id,
      revision: view.revision,
      selection,
      confirmed: true,
    });
    let state;
    for (let i = 0; i < 600; i++) {
      state = (await call("status", { id })).state;
      if (state !== "Running") break;
      await delay(50);
    }
    assert.equal(state, "Passed");
    const archive = extract(path.join(dir, "copy"), await call("download", { id }, true));
    assert.ok(!Object.values(archive).some((data) => Buffer.from(data).includes(marker)));
    assert.equal(Object.hasOwn(archive, "orders/services/invoicing/.env"), false);
    for (const name of authored)
      assert.deepEqual(Buffer.from(archive["orders/" + name]), fs.readFileSync(path.join(root, name)));
    root = path.join(dir, "copy", "orders");
    await verify();
    t.diagnostic(
      Object.keys(first).length +
        " matching generated files · " +
        Object.keys(archive).length +
        " files reopened · two retained policies",
    );
  },
);
