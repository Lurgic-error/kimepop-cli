const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { fixture } = require("./fixtures/source-graph.cjs");
const { sourceFiles } = require("../gui/project");
const route = "/source/graph";
for (const go of [false, true]) {
  const runtime = go ? "Go" : "Node";
  test(
    runtime + " validates saved declarations, exports the public CLI graph and refuses stale selections",
    { timeout: 180000 },
    async (t) => {
      const f = fixture(t, go);
      const { request, session, origin } = await f.open();
      const current = async () => ({ revision: (await request("/project")).revision });
      const empty = await current();
      assert.deepEqual(await request(route, empty), {
        ...empty,
        valid: true,
        modules: 0,
        relationships: 0,
        omitted: false,
        dot: null,
      });
      f.modules();
      await request(route, empty, 422);
      const payload = await current();
      await request(route, payload, 403, "");
      for (const extra of [
        { root: "." },
        { module: "product" },
        { args: ["generate"] },
        { includePrivate: true },
        { revision: [] },
      ])
        await request(route, { ...payload, ...extra }, 422);
      const endpoint = (body) =>
        fetch(origin + route, {
          method: "POST",
          headers: {
            origin,
            connection: "close",
            "x-kimepop-session": session,
            "content-type": "application/json",
          },
          body,
        });
      const duplicate = await endpoint(
        JSON.stringify(payload).replace('"revision":', '"revisi\\u006fn":"x","revision":'),
      );
      assert.equal(duplicate.status, 400);
      await duplicate.text();
      const before = sourceFiles(f.root);
      const checked = JSON.parse(f.run("validate", "--json"));
      const flat = JSON.parse(f.run("graph"));
      assert.ok(checked.valid);
      assert.deepEqual(checked.modules, ["category", "product"]);
      assert.deepEqual(flat.nodes, checked.modules);
      assert.equal(flat.edges.length, 1);
      const dot = f.run("graph", "--dot");
      const result = await request(route, payload);
      assert.deepEqual(result, { ...payload, valid: true, modules: 2, relationships: 1, omitted: false, dot });
      assert.deepEqual(sourceFiles(f.root), before);
      f.redact();
      const changed = await current();
      const slice = await request(route, changed);
      assert.deepEqual(slice, { ...changed, valid: true, modules: 2, relationships: 1, omitted: true, dot });
      assert.ok(!JSON.stringify(slice).includes(f.marker));
      assert.match(f.run("graph", "--dot"), /accessToken/);
      if (!go) {
        const marker = path.join(f.home, "executed");
        const dynamic = 'require("fs").writeFileSync(' + JSON.stringify(marker) + ',"executed");';
        fs.writeFileSync(path.join(f.root, "kimepop.config.js"), dynamic);
        assert.equal((await request(route, await current())).dot, dot);
        const last = await current();
        fs.appendFileSync(f.spec("product"), dynamic);
        await request(route, last, 422);
        assert.equal(fs.existsSync(marker), false);
        fs.writeFileSync(f.spec("product"), fs.readFileSync(f.spec("product"), "utf8").replace(dynamic, ""));
      }
      const invalid = f.read("product");
      invalid.fields.categoryId.to = "missing" + f.marker;
      f.write("product", invalid);
      const bad = await current();
      const denied = await endpoint(JSON.stringify(bad));
      assert.equal(denied.status, 422);
      const failure = await denied.text();
      assert.ok(!failure.includes(f.marker) && !failure.includes(f.root) && !failure.includes("digraph"));
    },
  );
}

test(
  "a service graph never grants cross-service reads, including large declaration sets",
  { timeout: 180000 },
  async (t) => {
    const { request, root, read } = await require("./workspace-fixture.cjs")(t, "node");
    const folder = path.join(root, "services", "catalog", "src/modules");
    for (let i = 1; i <= 249; i++) {
      const module = "resource" + i;
      const dir = path.join(folder, module);
      fs.mkdirSync(dir);
      const spec = { name: module, fields: { productId: { type: "ref", to: "product" } } };
      fs.writeFileSync(path.join(dir, module + ".spec.js"), "module.exports = " + JSON.stringify(spec) + ";");
    }
    const { revision } = await read();
    const { session } = await request("/service", { name: "catalog", revision });
    const view = await request("/project", {}, 200, session);
    await request(route, { revision }, 403);
    const report = await request(route, { revision: view.revision }, 200, session);
    assert.equal(report.modules, 250);
    assert.equal(report.relationships, 249);
    assert.equal(report.dot.match(/ -> /g).length, 249);
    assert.equal(report.dot.includes("supplier"), false);
  },
);

for (const go of [false, true]) {
  const runtime = go ? "Go" : "Node";
  test(
    runtime + " omits IAM membership, managed parents and restricted relationship paths",
    { timeout: 180000 },
    async (t) => {
      const f = fixture(t, go);
      f.run("add-iam");
      f.modules();
      f.run("add-sub-module", "product", "line", "-f", "details:string!");
      const spec = f.read("product");
      spec.fields.categoryId.inList = false;
      spec.fields.reviewMessage = {
        type: "string",
        classification: "restricted",
        readPermission: "product:inspect",
        writePermission: "product:assign",
        mask: "redact",
      };
      f.write("product", spec);
      const { request } = await f.open();
      const { revision } = await request("/project");
      const source = JSON.parse(f.run("graph"));
      assert.ok(source.nodes.length > 3);
      assert.ok(source.edges.some((e) => e.field === "categoryId"));
      const report = await request(route, { revision });
      assert.equal(report.omitted, true);
      assert.equal(report.modules, 3);
      assert.equal(report.relationships, 0);
      assert.deepEqual(report.dot.match(/"(.*?)"/g), ['"category"', '"product"', '"product/line"']);
    },
  );
}
