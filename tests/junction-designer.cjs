const test = require("node:test");
const assert = require("node:assert/strict");

test("Node related status choices exclude write-time links and retain ordinary references", async () => {
  const { workflowRuleFields } = await import("../gui/web/domain.mjs");
  const { design, entry, plan } = await setup("node");
  entry.fields.push({ name: "prior", type: "ref", arg: "product", required: false, array: false });
  const rule = (key) => ({
    id: "activeProduct",
    condition: { field: "@related." + key + ".status", op: "eq", value: "active" },
  });
  entry.behavior.workflowPolicy = { version: 1, rules: [rule("prior")] };
  plan(design);
  const available = (runtime) =>
    workflowRuleFields(entry, runtime + ":sqlite", design).map((item) => item.name);
  assert.ok(available("go").includes("@related.product.status"));
  assert.ok(available("node").includes("@related.prior.status"));
  assert.ok(!available("node").includes("@related.product.status"));
  entry.behavior.workflowPolicy.rules = [rule("product")];
  assert.throws(() => plan(design), /For related status, choose an ordinary reference/);
});

async function setup(runtime) {
  const { starter, moduleSpec, field, plan, readDesign } = await import("../gui/web/design.mjs");
  const design = { ...starter(), runtime, database: "sqlite", nodeDatabase: "sqlite" };
  const entry = moduleSpec("stockCategory");
  const names = ["product", "category"];
  entry.fields = names.map((name) => ({
    ...field(name, "ref", true),
    arg: name,
    options: { authorizeLink: true, updatable: false, onDelete: "restrict", onArchive: "restrict" },
  }));
  entry.behavior = { indexes: [{ fields: { product: 1, category: 1 }, options: { unique: true } }] };
  design.modules.push(entry);
  return { design, entry, plan, readDesign };
}

for (const runtime of ["go", "node"]) {
  test(
    runtime + " paired references, write restrictions and composite key survive a design round trip",
    async () => {
      const { design, entry, plan, readDesign } = await setup(runtime);
      const reopened = readDesign(JSON.stringify(design));
      const module = plan(reopened).modules.find((m) => m.name === entry.name);
      assert.equal(module.fields, "product:ref(product)!,category:ref(category)!");
      assert.deepEqual(module.behavior, entry.behavior);
      for (const f of entry.fields) assert.deepEqual(module.options[f.name], f.options);
      assert.deepEqual(plan(design), plan(reopened));
    },
  );

  test(
    runtime + " incomplete link modules cannot be generated or silently changed into ordinary references",
    async () => {
      const { design, plan } = await setup(runtime);
      for (const change of [
        (m) => delete m.fields[0].options.authorizeLink,
        (m) => delete m.fields[1].options.updatable,
        (m) => (m.fields[0].options.onArchive = "allow"),
        (m) => (m.fields[0].options.onDelete = "allow"),
        (m) => (m.fields[0].options.authorizeLink = "true"),
        (m) => (m.fields[0].required = false),
        (m) => (m.fields[1].array = true),
        (m) => (m.fields[1].arg = "product"),
        (m) => (m.fields[1].arg = m.name),
        (m) => (m.fields[0].options.unique = true),
        (m) => (m.behavior.indexes[0].options.unique = false),
        (m) => delete m.behavior,
        (_, d) => (d.modules[0].behavior = { actions: ["list"] }),
        (_, d) => (d.modules[0].domain = "iam"),
      ]) {
        const next = structuredClone(design);
        change(next.modules.at(-1), next);
        assert.throws(
          () => plan(next),
          /link module|linked pair|link field|identity|IAM|reference access/i,
          change.toString(),
        );
      }
      const other = structuredClone(design);
      other.modules[0].service = "catalogue";
      assert.throws(() => plan(other), /same service|ownership|contract|service boundar/i);
      // Existing unprotected references do not silently become privileged links.
      const ordinary = structuredClone(design);
      delete ordinary.modules.at(-1).behavior;
      for (const f of ordinary.modules.at(-1).fields) delete f.options;
      assert.equal(plan(ordinary).modules.at(-1).options, undefined);
    },
  );
}
