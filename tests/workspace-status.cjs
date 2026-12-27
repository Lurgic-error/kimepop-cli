const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const workspace = require("../gui/service-workspace");
const cli = path.resolve(__dirname, "../bin/cli.js");
const go = process.env.KIMEPOP_GO || process.env.KIMEPOP_GUI_TEST_GO;
const command = "workspace-status";

function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-workspace-status-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function environment(overrides = {}) {
  const env = { KIMEPOP_NODE_CLI: cli, GOPROXY: "off", GOMAXPROCS: "1", GOFLAGS: "-p=1", GOWORK: "off" };
  if (go) env.KIMEPOP_GO = go;
  for (const key of [
    "PATH",
    "HOME",
    "TMPDIR",
    "GOCACHE",
    "GOMODCACHE",
    "NODE_PATH",
    "SystemRoot",
    "TEMP",
    "TMP",
  ])
    if (process.env[key]) env[key] = process.env[key];
  return { ...env, ...overrides };
}

function call(cwd, runtime, args, ok = true, overrides = {}) {
  const result = spawnSync(runtime === "go" ? go : process.execPath, runtime === "go" ? args : [cli, ...args], {
    cwd,
    env: environment(overrides),
    encoding: "utf8",
    timeout: 120000,
  });
  assert.ok(!result.error && result.status !== null, "local CLI completed");
  assert.equal(result.status === 0, ok, runtime + " command exit status");
  const output = result.stdout + result.stderr;
  assert.ok(
    !output.includes(cwd) && !/private-fixture|\.spec\.|module\.exports|[a-f0-9]{64}/i.test(output),
    "CLI keeps private source and paths out of the report",
  );
  if (!ok) assert.equal(result.stdout, "");
  return ok ? result.stdout : result.stderr;
}

function put(root, name, value) {
  const file = path.join(root, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
}

function snapshot(root) {
  const hash = createHash("sha256");
  for (const file of fs.readdirSync(root, { recursive: true }).sort()) {
    const target = path.join(root, file);
    const st = fs.lstatSync(target);
    hash.update(JSON.stringify([file, st.mode]));
    if (st.isFile()) hash.update(fs.readFileSync(target));
    else if (st.isSymbolicLink()) hash.update(fs.readlinkSync(target));
  }
  return hash.digest("hex");
}

function sample(t) {
  const root = folder(t);
  const services = [
    { name: "ledger", runtime: "go", port: 3010, database: "sqlite", owns: ["invoice"], identity: false },
    { name: "stock", runtime: "node", port: 3011, database: "mongodb", owns: ["product"], identity: false },
  ];
  put(root, "services.json", { services });
  for (const s of services) {
    const dir = path.join(root, "services", s.name);
    put(dir, ".kimepop/state.json", {});
    put(dir, ".env", "EXAMPLE=private-fixture");
    const mod = s.owns[0];
    const spec = { name: mod, fields: { privateMemo: { type: "string", default: "private-fixture" } } };
    if (s.runtime === "go") {
      put(dir, "kimepop.json", { name: s.name, database: s.database });
      put(dir, "internal/modules/invoice/invoice.spec.json", spec);
    } else {
      put(dir, "package.json", { name: s.name, kimepop: { database: s.database } });
      put(dir, "src/modules/product/product.spec.js", "module.exports = " + JSON.stringify(spec) + ";");
      put(dir, "kimepop.config.js", 'require("node:fs").writeFileSync("unexpected", "private-fixture")');
    }
  }
  return { root, services };
}

function read(root, runtime) {
  const before = snapshot(root);
  const report = JSON.parse(call(root, runtime, [command, "--json"]));
  const actual = workspace(root).read();
  assert.equal(report.drift, actual.drift);
  assert.deepEqual(
    report.services.map(({ changes, ...entry }) => entry),
    actual.services,
  );
  assert.ok(!/privateMemo|revision|managed|contract|require\(|"fields"/.test(JSON.stringify(report)));
  assert.equal(snapshot(root), before);
  return report;
}

for (const runtime of ["node", "go"]) {
  test(
    runtime + " workspace-status requires the exact services.json root without writing",
    {
      skip: runtime === "go" && !go,
    },
    (t) => {
      const root = folder(t);
      const response = call(root, runtime, [command, "--json"], false);
      assert.ok(/services\.json/.test(response), "name services.json and point to the workspace root");
      assert.deepEqual(fs.readdirSync(root), []);
    },
  );

  test(
    runtime + " workspace-status reports only the GUI inventory and exact ownership changes",
    {
      skip: runtime === "go" && !go,
    },
    (t) => {
      const { root, services } = sample(t);
      put(root, "services/unlisted/kimepop.json", "{private-fixture");
      const initial = read(root, runtime);
      const unchanged = { added: [], removed: [], identityChanged: false };
      assert.deepEqual(initial, {
        version: 1,
        drift: false,
        architecture: "not-saved",
        services: services.map((s) => ({ ...s, changes: unchanged })),
      });
      const manifest = structuredClone(services);
      manifest[0].owns.push("retired");
      put(root, "services.json", { services: manifest });
      put(
        root,
        "services/stock/src/modules/product/line/line.spec.js",
        'module.exports = {"name":"line","fields":{}};',
      );
      for (const name of ["users", "roles", "sessions"])
        put(
          root,
          "services/stock/src/modules/" + name + "/" + name + ".spec.js",
          "module.exports = " + JSON.stringify({ name, domain: "iam", fields: {} }) + ";",
        );
      const changed = read(root, runtime);
      assert.equal(changed.drift, true);
      assert.deepEqual(changed.services[0].changes, { ...unchanged, removed: ["retired"] });
      assert.deepEqual(changed.services[1].changes, {
        ...unchanged,
        added: ["product/line"],
        identityChanged: true,
      });
      assert.equal(changed.services[1].identity, true);
      const before = snapshot(root);
      const human = call(root, runtime, [command]);
      for (const text of [
        "stock",
        "3011",
        "Node.js",
        "MongoDB",
        "ledger",
        "SQLite",
        "IAM",
        "retired",
        "product/line",
        "Review ownership",
      ])
        assert.ok(human.includes(text), text);
      assert.equal(snapshot(root), before);
    },
  );

  test(
    runtime + " workspace-status refuses siblings, unlisted paths, incomplete IAM and executable specs",
    {
      skip: runtime === "go" && !go,
    },
    (t) => {
      const { root, services } = sample(t);
      const refuse = (cwd = root, args = [command, "--json"]) => {
        const before = snapshot(root);
        call(cwd, runtime, args, false);
        assert.equal(snapshot(root), before);
      };
      refuse(path.join(root, "services/ledger"));
      refuse(root, [command, "stock"]);
      refuse(root, [command, "--json", "--json"]);
      for (const changed of [
        { name: "../stock" },
        { port: 3010 },
        { name: "LEDGER" },
        { runtime: "go" },
        { database: "mysql" },
        { identity: true },
        { owns: ["/invalid"] },
        { path: "private-fixture" },
      ]) {
        put(root, "services.json", { services: [services[0], { ...services[1], ...changed }] });
        refuse();
      }
      put(root, "services.json", { services });
      const outside = folder(t);
      const dir = path.join(root, "services/stock");
      if (process.platform !== "win32") {
        const copy = path.join(outside, "stock");
        fs.renameSync(dir, copy);
        fs.symlinkSync(copy, dir);
        refuse();
        fs.unlinkSync(dir);
        fs.renameSync(copy, dir);
        const file = path.join(root, "services.json");
        fs.renameSync(file, file + ".saved");
        fs.symlinkSync(file + ".saved", file);
        refuse();
        fs.unlinkSync(file);
        fs.renameSync(file + ".saved", file);
      }
      put(
        dir,
        "src/modules/product/product.spec.js",
        'module.exports = require("node:fs").writeFileSync("unexpected", "private-fixture");',
      );
      refuse();
      put(root, "services.json", "{private-fixture");
      refuse();
    },
  );

  test(
    runtime + " workspace-status separates saved architecture changes from manifest drift",
    {
      skip: runtime === "go" && !go,
    },
    (t) => {
      const { architectureFor } = require("../gui/web/project-model.mjs");
      const { root, services } = sample(t);
      const modules = services.map((s) => ({
        name: s.owns[0],
        service: s.name,
        fields: [{ name: "code", type: "string" }],
        statuses: [],
      }));
      const graph = architectureFor({ name: "ledger", modules }, services);
      graph.project.description = "private-fixture";
      put(root, "project.kimepop.json", graph);
      assert.equal(read(root, runtime).architecture, "current");
      services[1].owns.push("warehouse");
      put(root, "services.json", { services });
      put(
        root,
        "services/stock/src/modules/warehouse/warehouse.spec.js",
        'module.exports = {"name":"warehouse","fields":{}};',
      );
      const report = read(root, runtime);
      assert.equal(report.drift, false);
      assert.equal(report.architecture, "review-required");
      assert.match(call(root, runtime, [command]), /Open Architecture/);
      put(root, "project.kimepop.json", "{private-fixture");
      const before = snapshot(root);
      call(root, runtime, [command], false);
      assert.equal(snapshot(root), before);
    },
  );
}

test("Go workspace-status refuses relative and stale companions", { skip: !go }, (t) => {
  const { root } = sample(t);
  const stale = folder(t);
  put(stale, "bin/cli.js", 'require("node:fs").writeFileSync("unexpected", "private-fixture");');
  put(stale, "package.json", { name: "kimepop", bin: { kimepop: "bin/cli.js" } });
  put(stale, "gui/web/design.mjs", "// different design format");
  put(stale, "gui/server.js", "");
  const before = snapshot(root);
  for (const companion of ["bin/cli.js", path.join(stale, "bin/cli.js")])
    assert.match(call(root, "go", [command], false, { KIMEPOP_NODE_CLI: companion }), /matching Node\.js/);
  assert.equal(snapshot(root), before);
});

test(
  "fresh mixed workspace, upgraded services and a reviewed ownership change agree in both CLIs",
  {
    skip: !go || process.env.KP_OPERATIONS_LIVE !== "1",
    timeout: 360000,
  },
  async (t) => {
    const dir = folder(t);
    if (!process.env.KIMEPOP_GO) {
      process.env.KIMEPOP_GO = go;
      t.after(() => delete process.env.KIMEPOP_GO);
    }
    function run(cwd, runtime, args) {
      const result = spawnSync(
        runtime === "go" ? go : process.execPath,
        runtime === "go" ? args : [cli, ...args],
        {
          cwd,
          env: environment(),
          encoding: "utf8",
          timeout: 150000,
        },
      );
      assert.ok(!result.error && result.status === 0, runtime + " " + args[0] + " completed");
    }
    const input = path.resolve(__dirname, "../docs/designs/mixed-services.kimepop.json");
    run(dir, "node", ["build-design", input, "--output", "local.zip"]);
    const archive = require("fflate").unzipSync(fs.readFileSync(path.join(dir, "local.zip")));
    for (const [name, contents] of Object.entries(archive)) {
      const target = path.resolve(dir, name);
      assert.ok(target.startsWith(dir + path.sep));
      if (name.endsWith("/")) continue;
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, contents);
    }
    const root = path.join(dir, "stock-api");
    function paired() {
      const actual = read(root, "node");
      assert.deepEqual(read(root, "go"), actual);
      return actual;
    }
    const initial = paired();
    assert.equal(initial.drift, false);
    assert.equal(initial.services.length, 3);
    assert.equal(initial.services.find((s) => s.identity).name, "identity");
    const authored = new Map();
    const vendor = path.join(root, "services/vendors");
    for (const [name, runtime, localFile] of [
      ["stock-api", "go", "internal/modules/product/hooks.go"],
      ["vendors", "node", "src/modules/supplier/policies/supplier.policy.js"],
    ]) {
      const project = path.join(root, "services", name);
      const hook = path.join(project, localFile);
      assert.ok(fs.existsSync(hook), runtime + " authored hook");
      fs.appendFileSync(hook, "\n// private-fixture\n");
      authored.set(hook, fs.readFileSync(hook));
      // Distinguish a managed core refresh from an upgrade that skips all work.
      const core = path.join(
        project,
        runtime === "go" ? "internal/application/fields.go" : "src/core/db/fieldPersistence.js",
      );
      const current = fs.readFileSync(core);
      fs.appendFileSync(core, "\n// previous managed revision\n");
      run(project, runtime, ["upgrade", "--allow-dirty"]);
      assert.ok(current.equals(fs.readFileSync(core)), runtime + " restored the managed core");
    }
    assert.deepEqual(paired(), initial);
    run(vendor, "node", ["add-module", "warehouse", "--fields", "code:string!"]);
    const drift = paired();
    assert.equal(drift.drift, true);
    assert.deepEqual(drift.services.find((s) => s.name === "vendors").changes, {
      added: ["warehouse"],
      removed: [],
      identityChanged: false,
    });
    const host = workspace(root);
    const receipt = await host.review(host.read().revision, { operation: "sync" }, "workspace");
    assert.deepEqual(
      receipt.services,
      drift.services.map(({ changes, ...s }) => s),
    );
    assert.ok(receipt.files.some((f) => f.path === "services.json" && f.action === "Update"));
    assert.deepEqual(paired(), drift, "inspection and review did not apply the proposal");
    for (const [hook, bytes] of authored)
      assert.ok(bytes.equals(fs.readFileSync(hook)), "preserved authored hook");
  },
);

for (const runtime of ["node", "go"]) {
  test(runtime + " workspace-status checks both contract copies and separates proposals from delivery", {
    skip: runtime === "go" && !go,
  }, (t) => {
    const { root, services } = sample(t);
    const inspect = [command, "--contracts", "--json"];
    const refuse = () => {
      const before = snapshot(root);
      assert.match(call(root, runtime, inspect, false), /Architecture/);
      assert.equal(snapshot(root), before);
    };
    refuse();
    const { architectureFor } = require("../gui/web/project-model.mjs");
    const { architectureFiles } = require("../gui/architecture");
    const modules = services.map(s => ({
      name: s.owns[0], service: s.name, fields: [{ name: "code", type: "string" }], statuses: [],
    }));
    for (const [index, name] of [
      "services/ledger/internal/modules/invoice/invoice.spec.json",
      "services/stock/src/modules/product/product.spec.js",
    ].entries()) {
      const value = JSON.stringify({ name: modules[index].name, fields: { code: { type: "string" } } });
      put(root, name, index ? "module.exports = " + value + ";" : value);
    }
    const a = architectureFor({ name: "ledger", modules }, services);
    a.relations = [{
      id: require("node:crypto").randomUUID(), from: a.services[1].id, to: a.services[0].id,
      kind: "http", contract: "private-fixture", proposal: true, resource: a.resources[0].id,
      field: "", method: "GET", path: "", version: "v2", permission: "", description: "", evidence: "",
    }];
    a.integrations = [{
      ...require("./fixtures/service-links.json").integrations[0],
      source: "ledger", sourceModule: "invoice", target: "stock", targetModule: "product",
      permission: "product:create", path: "/api/v1/products", version: 3, tenant: "private-fixture",
      mappings: [{ from: "code", to: "code", type: "string", required: false, transform: "copy" }],
    }];
    function generate() {
      for (const [name, bytes] of Object.entries(architectureFiles(services, a)))
        put(root, name, bytes.toString());
    }
    generate();
    const before = snapshot(root);
    const { contracts } = JSON.parse(call(root, runtime, inspect));
    assert.deepEqual(contracts, [
      { id: a.relations[0].id, source: "stock", target: "ledger", targetModule: "invoice",
        kind: "http", status: "Proposed" },
      { id: "record-invoice", source: "ledger", sourceModule: "invoice", target: "stock",
        targetModule: "product", kind: "event", status: "Source definition", version: 3 },
    ]);
    assert.match(call(root, runtime, [command, "--contracts"]), /ledger\/invoice → stock\/product.*record-invoice v3/);
    assert.equal(snapshot(root), before);
    for (const { name } of services) {
      put(root, "services/" + name + "/integrations/contracts.json", "{private-fixture");
      refuse();
      generate();
    }
    a.integrations[0].enabled = false;
    generate();
    assert.equal(JSON.parse(call(root, runtime, inspect)).contracts[1].status, "Disabled");
    put(root, "services.json", { services: [{ ...services[0], owns: [] }, services[1]] });
    refuse();
    put(root, "services.json", { services });
    put(root, "services/ledger/internal/modules/invoice/invoice.spec.json",
      { name: "invoice", fields: { code: { type: "integer" } } });
    refuse();
  });
}
