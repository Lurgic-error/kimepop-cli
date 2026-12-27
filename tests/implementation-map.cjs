const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const setup = require("./workspace-fixture.cjs");
const go = process.env.KIMEPOP_GUI_TEST_GO || process.env.KIMEPOP_GO;
const policy = {
  node: "src/modules/product/policies/product.policy.js",
  go: "internal/modules/product/hooks.go",
};
const requirement = {
  id: "Returns.1", service: "catalog", module: "product", operation: "", workflow: "",
  rule: "", test: "", owner: "Inventory", criteria: "Only a reviewer can approve a return.",
};
const hash = file => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const readMap = (client, view) => client.request("/architecture", { revision: view.revision, implementations: true });
const change = architecture => ({ operation: "architecture", architecture });
const run = (exe, cwd, ...args) => execFileSync(exe[0], [...exe.slice(1), ...args], { cwd, stdio: "pipe" }).toString();
const node = [process.execPath, require.resolve("../bin/cli")];

for (const runtime of ["node", ...(go ? ["go"] : [])]) {
  test(runtime + " source links pin real workspace files, preserve code and flag drift on both CLIs", async t => {
    const c = await setup(t, runtime);
    const owner = path.join(c.root, "services/catalog");
    const rel = policy[runtime];
    const file = path.join(owner, rel);
    const custom = runtime === "node" ? "src/modules/product/handlers/review.js" : "internal/application/product/review.go";
    const extra = path.join(owner, custom);
    fs.mkdirSync(path.dirname(extra), { recursive: true });
    fs.writeFileSync(extra, runtime === "node" ? "module.exports = () => false;\n" : "package usecase\n");
    fs.appendFileSync(file, "\n// Private source must stay on the host.\n");
    const view = await c.read();
    const { architecture } = await c.request("/architecture", { revision: view.revision });
    const report = await readMap(c, view);
    assert.equal(report.revision, view.revision);
    assert.equal(JSON.stringify(report).includes("Private source"), false);
    assert.equal(JSON.stringify(report).includes(c.root), false);
    const source = report.files.find(f => f.service === "catalog" && f.path === rel);
    assert.deepEqual(source, { service: "catalog", module: "product", path: rel, sha256: hash(file), origin: "edited" });
    const entry = report.files.find(f => f.service === "catalog" && f.path === custom);
    assert.equal(entry.origin, "local");
    assert.ok(!report.files.some(f => f.path.endsWith(".json") || f.path.includes("_generated/") || /_gen\.go$/.test(f.path)));
    const files = [source, entry].map(({path, sha256}) => ({ path, sha256 }));
    const binding = { kind: "policy", dependency: "", files };
    architecture.requirements = [{ ...requirement, implementation: binding }];
    const plan = await c.review(view, change(architecture));
    assert.deepEqual(plan.files.map(f => f.path), ["project.kimepop.json"]);
    const updated = await c.apply(plan);
    assert.deepEqual((await c.read()).architecture.requirements, architecture.requirements);
    assert.equal(hash(file), files[0].sha256);
    assert.equal(hash(extra), files[1].sha256);
    const status = exe => JSON.parse(run(exe, c.root, "workspace-status", "--json", "--implementations"));
    const check = state => {
      const actual = status(node);
      assert.equal(actual.implementations.length, 1);
      assert.equal(actual.implementations[0].status, state);
      assert.equal(actual.implementations[0].id, requirement.id);
      assert.ok(!JSON.stringify(actual).includes("Private source"));
      assert.ok(!JSON.stringify(actual).includes(requirement.criteria));
      if (go) assert.deepEqual(status([go]), actual);
    };
    check("matched");
    const cli = runtime === "node" ? node : [go];
    for (let i = 0; i < 2; i++) run(cli, owner, "generate");
    assert.equal(hash(file), files[0].sha256);
    assert.equal(hash(extra), files[1].sha256);
    check("matched");
    fs.appendFileSync(file, "\n// policy change\n");
    check("changed");
    await c.request("/architecture", { revision: updated.revision, implementations: true }, 422);
    const onDisk = await c.read();
    const revised = structuredClone(onDisk.architecture);
    revised.requirements[0].implementation.files[0].sha256 = hash(file);
    const prepared = await c.review(onDisk, change(revised));
    fs.appendFileSync(file, "\n// racing write\n");
    await c.apply(prepared, 422);
    assert.deepEqual((await c.read()).architecture.requirements, architecture.requirements);
    fs.unlinkSync(extra);
    check("missing");
    const missing = await c.read();
    await c.review(missing, change(revised), 422);
    delete revised.requirements[0].implementation;
    await c.apply(await c.review(missing, change(revised)));
    assert.equal(status(node).implementations.length, 0);
    assert.match(fs.readFileSync(file, "utf8"), /racing write/);
  });

  test(runtime + " source review rejects invented files, foreign modules, stale hashes and unavailable grants", async t => {
    const c = await setup(t, runtime);
    const view = await c.read();
    const { architecture } = await c.request("/architecture", { revision: view.revision });
    const body = { revision: view.revision, implementations: true };
    assert.ok([403,422].includes((await c.post("/architecture", body)).status));
    await c.request("/architecture", { ...body, root: c.root }, 422);
    const entry = { path: policy[runtime], sha256: hash(path.join(c.root, "services/catalog", policy[runtime])) };
    const binding = { kind: "policy", dependency: "", files: [entry] };
    for (const invalid of [
      { ...binding, files: [] }, { ...binding, files: [entry,entry] },
      { ...binding, files: [{ ...entry, sha256: "a".repeat(64) }] },
      { ...binding, kind: "exec" }, { ...binding, command: "unsupported" },
      { ...binding, dependency: "unknown" },
      ...["../missing", "src/../outside.js", "/tmp/file.js", "settings.json", "internal/modules/supplier/hooks.go",
          "src/modules/supplier/policies/supplier.policy.js", "src/modules/product/absent.js"].map(path =>
        ({ ...binding, files: [{ ...entry, path }] })),
    ]) {
      architecture.requirements = [{ ...requirement, implementation: invalid }];
      await c.review(view, change(architecture), 422);
    }
    architecture.requirements = [{ ...requirement, implementation: binding, service: "vendors", module: "supplier" }];
    await c.review(view, change(architecture), 422);
    assert.equal((await c.read()).revision, view.revision);
  });
}
