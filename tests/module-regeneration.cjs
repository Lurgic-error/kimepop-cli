const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { fixture } = require("./fixtures/module-regeneration.cjs");
const { sourceFiles } = require("../gui/project");
const task = "regenerate-module";
for (const go of [false, true]) {
  const runtime = go ? "Go" : "Node";
  test(runtime + " saves exactly the reviewed generated outputs for one module and its child", async (t) => {
    const { root, change, authored, filename, output, launch, run } = fixture(t, go);
    change("product");
    change("product/note");
    const before = sourceFiles(root);
    const { request, open } = await launch();
    const { revision } = await request("/project");
    const payload = { task, revision, module: "product" };
    await request("/review", payload, 403, "");
    if (go) {
      const local = require("../gui/project")(root, [path.join(root, "kimepop.json")]);
      await assert.rejects(local.reviewModule(revision, "product"), /trusted Go CLI outside/);
    }
    const plan = await request("/review", payload);
    const rels = plan.files.map((f) => f.path).sort();
    assert.equal(plan.regeneration.module, "product");
    assert.deepEqual(plan.regeneration.modules, ["product", "product/note"]);
    assert.deepEqual(sourceFiles(root), before);
    assert.ok(rels.includes(output("product")) && rels.includes(output("product/note")));
    assert.ok(!rels.some((r) => r.includes("supplier") || r.includes(".spec.")));
    assert.deepEqual(
      plan.regeneration.shared,
      rels.filter((r) => !r.includes("product/")),
    );
    assert.equal(plan.files.filter((f) => f.action === "Remove").length, 0);
    const saved = await request("/apply", { id: plan.id });
    assert.equal(saved.state, "saved");
    assert.ok(saved.backup);
    assert.deepEqual(
      JSON.parse(fs.readFileSync(path.join(root, saved.backup, "added.json"))),
      plan.files.filter((file) => file.action === "Add").map((file) => file.path),
    );
    assert.equal((await request("/apply/status", { id: plan.id })).state, "saved");
    assert.equal((await request("/apply", { id: plan.id })).state, "saved");
    const after = sourceFiles(root);
    assert.deepEqual(
      [...after]
        .filter(([r, d]) => !d.data.equals(before.get(r)?.data || Buffer.alloc(0)))
        .map(([rel]) => rel)
        .sort(),
      rels,
    );
    for (const rel of rels) {
      if (before.has(rel))
        assert.ok(
          fs.readFileSync(path.join(root, ".kimepop/.gui-backups", plan.id, rel)).equals(before.get(rel).data),
        );
    }
    assert.ok(after.get(output("product")).data.includes("memo"));
    assert.ok(after.get(output("product/note")).data.includes("memo"));
    for (const rel of [authored, output("supplier"), filename("product"), filename("product/note")])
      assert.deepEqual(after.get(rel), before.get(rel));
    const history = await request("/source/history");
    assert.equal(history.items.length, 1);
    assert.equal(history.items[0].kind, task);
    await open();
    const reopened = await request("/project");
    assert.equal(reopened.revision, saved.revision);
    assert.equal((await request("/review", { ...payload, revision: reopened.revision })).files.length, 0);
    run("generate", "product");
    assert.deepEqual(sourceFiles(root), after);
  });
}

for (const go of [false, true]) {
  const runtime = go ? "Go" : "Node";
  test(
    runtime + " rejects wider, stale or ambiguous regeneration requests and preserves the saved sources",
    async (t) => {
      const { root, change, output, authored, launch } = fixture(t, go);
      change("product/note");
      const { request, session, origin } = await launch();
      const { revision, design } = await request("/project");
      const payload = { task, revision, module: "product/note" };
      const before = sourceFiles(root);
      for (const bad of [
        { module: "" },
        { module: "product/../supplier" },
        { module: ["product"] },
        { module: "product/" },
        { module: "note" },
        { module: "product.note" },
        { module: "unknown" },
        { module: "Product/note" },
        { module: "--force" },
        { module: null },
        { design },
        { task: "generate", design },
        { inspect: {} },
        { force: true },
        { revision: "stale" },
      ])
        await request("/review", { ...payload, ...bad }, 422);
      const body = JSON.stringify(payload).replace('"module":', '"mod\\u0075le":"supplier","module":');
      const duplicate = await fetch(origin + "/review", {
        method: "POST",
        body,
        headers: {
          origin,
          "x-kimepop-session": session,
          "content-type": "application/json",
          connection: "close",
        },
      });
      assert.equal(duplicate.status, 400);
      await duplicate.text();
      const review = await request("/review", payload);
      assert.deepEqual(review.regeneration.modules, ["product/note"]);
      assert.ok(review.files.some((f) => f.path === output("product/note")));
      assert.ok(!review.files.some((f) => f.path === output("product")));
      assert.deepEqual(sourceFiles(root), before);
      fs.appendFileSync(path.join(root, authored), "\n// More local work");
      const changed = sourceFiles(root);
      await request("/apply", { id: review.id }, 422);
      assert.equal((await request("/apply/status", { id: review.id })).state, "rejected");
      assert.deepEqual(sourceFiles(root), changed);
      const { revision: revision2 } = await request("/project");
      if (go) change("supplier", "stateText");
      else
        fs.writeFileSync(
          path.join(root, "kimepop.config.js"),
          'require("fs").writeFileSync(' +
            JSON.stringify(path.join(root, "ran")) +
            ', "unexpected");module.exports={actor:{}};',
        );
      const beforeRefusal = sourceFiles(root);
      await request("/review", { ...payload, revision: revision2 }, 422);
      const { revision: latest } = await request("/project");
      await request("/review", { ...payload, revision: latest }, 422);
      assert.deepEqual(sourceFiles(root), beforeRefusal);
      assert.ok(!fs.existsSync(path.join(root, "ran")));
    },
  );
}

for (const runtime of ["node", "go"]) {
  test(
    runtime + " binds a module review to its actual service and refuses changed ownership before publication",
    { timeout: 180000 },
    async (t) => {
      const { request, root, read } = await require("./workspace-fixture.cjs")(t, runtime);
      const dir = path.join(root, "services", "catalog");
      const other = path.join(root, "services", "vendors");
      const manifest = path.join(root, "services.json");
      const input = path.join(
        dir,
        runtime === "node"
          ? "src/modules/product/product.spec.js"
          : "internal/modules/product/product.spec.json",
      );
      fs.writeFileSync(
        input,
        fs.readFileSync(input, "utf8").replace('"fields": {', '"fields": {\n    "tagline": {"type":"string"},'),
      );
      const others = sourceFiles(other);
      const originals = sourceFiles(dir);
      const parent = await read();
      const { session } = await request("/service", { name: "catalog", revision: parent.revision });
      const { revision } = await request("/project", {}, 200, session);
      const payload = { task, revision, module: "product" };
      await request("/review", { ...payload, revision: parent.revision }, 422);
      await request("/review", { ...payload, module: "supplier" }, 422, session);
      const plan = await request("/review", payload, 200, session);
      assert.ok(plan.files.length > 0);
      const saved = fs.readFileSync(manifest);
      fs.appendFileSync(manifest, "\n");
      await request("/apply", { id: plan.id }, 422, session);
      assert.equal((await request("/apply/status", { id: plan.id }, 200, session)).state, "rejected");
      assert.deepEqual(sourceFiles(dir), originals);
      const unowned = JSON.parse(saved);
      unowned.services.find((s) => s.name === "catalog").owns = [];
      fs.writeFileSync(manifest, JSON.stringify(unowned));
      await request("/review", payload, 422, session);
      fs.writeFileSync(manifest, saved);
      const replacement = await request("/review", payload, 200, session);
      const result = await request("/apply", { id: replacement.id }, 200, session);
      assert.equal(result.state, "saved");
      assert.ok(saved.equals(fs.readFileSync(manifest)));
      assert.deepEqual(others, sourceFiles(other));
    },
  );
}
test(
  "a mid-publication I/O failure rolls every generated file back to its reviewed bytes",
  { timeout: 120000 },
  async (t) => {
    const { root, change, launch } = fixture(t, false);
    change("product");
    const before = sourceFiles(root);
    const { request } = await launch();
    const { revision } = await request("/project");
    const review = await request("/review", { task, revision, module: "product" });
    assert.ok(review.files.length > 1);
    const actual = fs.linkSync;
    let steps = 0;
    try {
      fs.linkSync = (from, to) => {
        if (to.startsWith(root + path.sep + "src" + path.sep) && ++steps === 2)
          throw Object.assign(new Error("synthetic failure"), { code: "EIO" });
        return actual(from, to);
      };
      await request("/apply", { id: review.id }, 422);
    } finally {
      fs.linkSync = actual;
    }
    assert.equal(steps, 2);
    assert.deepEqual(sourceFiles(root), before);
    assert.equal((await request("/apply/status", { id: review.id })).state, "rejected");
    assert.ok(fs.existsSync(path.join(root, ".kimepop/.gui-backups", review.id, "added.json")));
  },
);

test("scope refuses mixed-case aliases, protected shapes and indirect Go declarations before calling the generator", () => {
  const scope = require("../gui/module-regeneration");
  const files = new Map([[".kimepop/state.json", { data: Buffer.from('{"authored":{}}') }]]);
  const one = (spec = {}, rel = "internal/modules/article/article.spec.json") => [
    "article",
    { spec: { name: "article", fields: {}, ...spec }, rel },
  ];
  const invalid = (...items) =>
    assert.throws(
      () => scope("article", { name: "store" }, new Map(items), files, true),
      /saved business module|static module declarations/,
    );
  invalid(one({ domain: "iam" }));
  invalid(one({ iam: true }));
  invalid(one(), ["Article", one()[1]]);
  invalid(one({ imports: ["mixins/example.json"] }));
  invalid(one({ overrides: [{ unknown: true }] }));
  invalid(one({}, "internal/modules/article/different.spec.json"));
  const plan = scope("article", { name: "store" }, new Map([one()]), files, true);
  const handwritten = { data: Buffer.from("handwritten") };
  assert.throws(
    () => plan.verify([{ rel: "internal/modules/article/hooks.go", next: handwritten }]),
    /Review all modules/,
  );
  assert.throws(
    () => plan.verify([{ rel: "internal/modules/article/module_gen.go", old: handwritten }]),
    /Review all modules/,
  );
  assert.throws(
    () =>
      plan.verify([
        {
          rel: "docs/API.md",
          old: handwritten,
          next: { data: Buffer.from("# store API\n\nGenerated by kimepop-go.") },
        },
      ]),
    /Review all modules/,
  );
});
