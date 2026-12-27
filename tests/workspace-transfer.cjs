const test = require("node:test");
const assert = require("node:assert/strict");
const execFile = require("node:util").promisify(require("node:child_process").execFile);
const fs = require("node:fs");
const path = require("node:path");
const setup = require("./workspace-fixture.cjs");
const project = require("../gui/project");

const transfer = { operation: "move-module", source: "catalog", target: "vendors", module: "product" };

test("Node ownership reviews accept matching static actor settings and reject dynamic or incompatible configurations", async (t) => {
  const { root, read, review } = await setup(t, "node");
  const config = (service) => path.join(root, "services", service, "kimepop.config.js");
  const target = config("vendors"),
    origin = config("catalog");
  fs.writeFileSync(target, "module.exports = Object.freeze({ actor: {} });\n");
  assert.match(await review(await read(), transfer, 422), /static.*config/i);
  fs.writeFileSync(target, "module.exports = { actor: null };\n");
  assert.match(await review(await read(), transfer, 422), /static.*config/i);
  fs.writeFileSync(target, 'module.exports = { actor: { zone: "string" } };\n');
  assert.match(await review(await read(), transfer, 422), /actor settings/i);
  // A static empty declaration is equivalent to the generated defaults.
  fs.writeFileSync(origin, '// custom setup\nmodule.exports = { "actor": {} };\n');
  fs.writeFileSync(target, "'use strict';\nmodule.exports={actor:{},};\n");
  const staged = await review(await read(), transfer);
  assert.ok(staged.files.length > 0);
  assert.ok(!staged.files.some((f) => f.path.endsWith("kimepop.config.js")));
});

test("workspace transfers reject authored folders differing only in case", async (t) => {
  const { root, read, review } = await setup(t, "node");
  const folder = path.join(root, "services/vendors/src/modules/Product");
  fs.mkdirSync(folder);
  const file = path.join(folder, "custom.js");
  fs.writeFileSync(file, "// Local extension\n");
  const start = await read();
  assert.match(await review(start, transfer, 422), /already contains files in product/i);
  assert.equal(fs.readFileSync(file, "utf8"), "// Local extension\n");
  assert.equal((await read()).revision, start.revision);
});

test("workspace transfers report authored shorthand references before changing source ownership", async (t) => {
  const { root, read, review, apply } = await setup(t, "node");
  const cwd = path.join(root, "services/catalog");
  const run = (...args) => execFile(process.execPath, [require.resolve("../bin/cli"), ...args], { cwd });
  await run("add-module", "invoice", "--fields", "productId:ref(product)");
  const file = path.join(cwd, "src/modules/invoice/invoice.spec.js");
  const input = require("../gui/source-inspector").staticNodeSpec(fs.readFileSync(file, "utf8"));
  const spec = JSON.parse(input.json);
  spec.fields.productId = "ref(product)";
  const original = "module.exports = " + JSON.stringify(spec, null, 2) + ";\n";
  fs.writeFileSync(file, original);
  await run("generate");
  await apply(await review(await read(), { operation: "sync" }));
  const start = await read();
  assert.match(await review(start, transfer, 422), /invoice.productId.*links to product/);
  assert.equal(fs.readFileSync(file, "utf8"), original);
  assert.equal((await read()).revision, start.revision);
});

for (const runtime of process.env.KIMEPOP_GUI_TEST_GO ? ["go", "node"] : ["node"]) {
  test(
    runtime + " workspace moves reviewed module sources atomically and keeps rollback evidence",
    async (t) => {
      const go = runtime === "go";
      const { root, request, read, review, apply, pick } = await setup(t, runtime);
      const old = path.join(root, "services/catalog");
      const dest = path.join(root, "services/vendors");
      const cli = go ? [process.env.KIMEPOP_GO] : [process.execPath, require.resolve("../bin/cli")];
      const run = (cwd, ...args) => execFile(cli[0], [...cli.slice(1), ...args], { cwd });
      await run(old, "add-module", "policy", "--fields", "name:string!");
      await run(old, "add-sub-module", "product", "line", "--fields", "title:string!");
      const sync = await review(await read(), { operation: "sync" });
      await apply(sync);
      const graph = await request("/architecture", { revision: (await read()).revision });
      const saved = await review(await read(), {
        operation: "architecture",
        architecture: graph.architecture,
      });
      if (saved.files.length) await apply(saved);
      const resource = graph.architecture.resources.find(
        (m) => m.service === transfer.source && m.name === transfer.module,
      );
      async function operationKeys(owner) {
        const { revision } = await read();
        const { session } = await request("/service", { name: owner, revision });
        const directory = await request("/service", { action: "endpoints", name: owner, member: session });
        const keys = directory.services.find(s => s.name === owner).endpoints
          .filter(r => r.module === "product" || r.module === "product/line")
          .map(r => r.operationKey).sort();
        assert.ok(keys.length > 1 && keys.includes(resource.id + "/GET"));
        assert.equal(new Set(keys).size, keys.length);
        return keys;
      }
      const originalKeys = await operationKeys(transfer.source);
      const specPath = go
        ? "internal/modules/product/product.spec.json"
        : "src/modules/product/product.spec.js";
      const original = fs.readFileSync(path.join(old, specPath));
      const local = go ? "internal/modules/policy/hooks.go" : "src/modules/policy/policies/policy.policy.js";
      fs.appendFileSync(path.join(old, local), "\n// Independent policy must stay put\n");
      const before = fs.readFileSync(path.join(old, local));
      const untouched = go
        ? "internal/modules/supplier/hooks.go"
        : "src/modules/supplier/use-cases/createSupplier.js";
      fs.appendFileSync(path.join(dest, untouched), "\n// Independent destination edits\n");
      const destination = fs.readFileSync(path.join(dest, untouched));
      const start = await read(),
        plan = await review(start, transfer);
      assert.deepEqual(plan.transfer.names, ["product", "product/line"]);
      assert.ok(plan.files.find((x) => x.path === "services/catalog/" + specPath && x.action === "Remove"));
      assert.ok(plan.files.find((x) => x.path === "services/vendors/" + specPath && x.action === "Add"));
      assert.ok(!plan.files.some((f) => f.path === local || f.path === untouched));
      assert.equal((await read()).revision, start.revision);
      const after = await apply(plan);
      assert.equal(after.state, "saved");
      assert.equal((await apply(plan)).state, "saved");
      assert.deepEqual(
        fs.readFileSync(path.join(root, after.backup, "services/catalog", specPath)),
        original,
      );
      assert.equal(fs.existsSync(path.join(old, specPath)), false);
      assert.deepEqual(fs.readFileSync(path.join(dest, specPath)), original);
      assert.deepEqual(fs.readFileSync(path.join(old, local)), before);
      assert.deepEqual(fs.readFileSync(path.join(dest, untouched)), destination);
      const complete = await read();
      assert.equal(complete.drift, false);
      assert.equal(complete.architectureDrift, false);
      const owners = Object.fromEntries(complete.services.map((s) => [s.name, s.owns.sort()]));
      assert.deepEqual(owners.catalog, ["policy"]);
      assert.deepEqual(owners.vendors, ["product", "product/line", "supplier"]);
      const moved = complete.architecture.resources.find((m) => m.id === resource.id);
      assert.deepEqual(moved, { ...resource, service: "vendors" });
      assert.deepEqual(await operationKeys(transfer.target), originalKeys);
      for (const cwd of [old, dest]) {
        const source = project(cwd, cli),
          snap = source.read();
        await run(cwd, "generate");
        assert.equal(
          source.read().revision,
          snap.revision,
          "Rebuilding a transferred project must be stable",
        );
        if (go) await execFile("go", ["test", "-run", "^$", "./internal/modules/..."], { cwd });
        else {
          const result = await source.review(snap.revision, snap.design);
          assert.equal(result.files.length, 0);
          for (const m of snap.design.modules)
            require(path.join(cwd, "src/modules", m.name, "_generated/schema.js"));
        }
      }
      const undo = { operation: "rollback-module", receipt: plan.id };
      assert.equal((await read()).transferUndo.receipt, plan.id);
      assert.equal((await request("/project", {}, 200, await pick())).transferUndo, undefined);
      await review(complete, { ...undo, receipt: "invalid" }, 422);
      const newer = path.join(dest, untouched);
      fs.appendFileSync(newer, "// newer edit\n");
      const drift = await read();
      assert.equal(drift.transferUndo, undefined);
      await review(drift, undo, 422);
      fs.writeFileSync(newer, destination);
      const backed = path.join(root, after.backup, "services/catalog", specPath);
      const blocked = await review(complete, undo);
      fs.appendFileSync(backed, " ");
      await apply(blocked, 422);
      assert.match(await review(complete, undo, 422), /backup/i);
      fs.writeFileSync(backed, original);
      const reverse = await review(complete, undo);
      assert.deepEqual(reverse.transfer.names, ["product", "product/line"]);
      assert.equal(reverse.transfer.destination.name, "catalog");
      const restored = await apply(reverse);
      assert.equal(restored.state, "saved");
      assert.equal(restored.revision, start.revision);
      assert.deepEqual(await operationKeys(transfer.source), originalKeys);
      assert.equal(restored.transferUndo, undefined);
      assert.deepEqual(fs.readFileSync(path.join(old, specPath)), original);
      assert.equal(fs.existsSync(path.join(dest, specPath)), false);
      assert.deepEqual(fs.readFileSync(newer), destination);
      await review(restored, undo, 422);
    },
  );
  test(
    runtime + " workspace rejects unsupported, stale or locally authored transfers before applying",
    async (t) => {
      const go = runtime === "go";
      const { root, read, review, apply } = await setup(t, runtime);
      const start = await read();
      for (const patch of [
        { source: "../catalog" },
        { target: "catalog" },
        { module: "product/child" },
        { module: "unknown" },
        { service: "catalog" },
      ])
        await review(start, { ...transfer, ...patch }, 422);
      const stale = await review(start, transfer);
      const author = path.join(
        root,
        "services/catalog",
        go ? "internal/modules/product/hooks.go" : "src/modules/product/policies/product.policy.js",
      );
      fs.appendFileSync(author, "\n// Custom authorization rule\n");
      const saved = fs.readFileSync(author);
      await apply(stale, 422);
      const current = await read();
      assert.match(await review(current, transfer, 422), /authored|local edits/i);
      assert.deepEqual(fs.readFileSync(author), saved);
      assert.equal((await read()).revision, current.revision);
    },
  );
}
