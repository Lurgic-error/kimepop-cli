const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { execFileSync } = require("node:child_process");

test("GUI plans, previews and both hosts can build modules whose singular and plural match", async () => {
  const { blank, moduleSpec, field, plan, commands, readDesign } = await import("../gui/web/design.mjs");
  const { UNCOUNTABLE } = require("../templates/core/utils/inflection");
  for (const runtime of ["go", "node"]) {
    const d = { ...blank(), name: "desk", runtime, nodeDatabase: "postgres" };
    const feedback = moduleSpec("crmFeedback");
    feedback.fields.push({ ...field("recordId", "ref", true), arg: "crmRecord" });
    d.modules = [feedback, moduleSpec("crmRecord"), moduleSpec("crmRecord/news"), moduleSpec("person")];
    const saved = JSON.stringify(d);
    const p = plan(readDesign(saved));
    assert.deepEqual(p.modules.map((m) => m.plural), [undefined, "crmFeedbackEntries", "newsEntries", undefined]);
    assert.deepEqual(commands(p).slice(1), [
      ["add-module", "crmRecord"],
      ["add-module", "crmFeedback", "--plural", "crmFeedbackEntries", "--fields", "recordId:ref(crmRecord)!"],
      ["add-sub-module", "crmRecord", "news", "--plural", "newsEntries"],
      ["add-module", "person"],
    ]);
    assert.equal(JSON.stringify(d), saved);
    for (const word of UNCOUNTABLE) {
      const name = "team" + word[0].toUpperCase() + word.slice(1);
      const raw = { ...p, modules: [{ name, fields: "", domain: "", statuses: "" }] };
      assert.deepEqual(commands(raw)[1], ["add-module", name, "--plural", name + "Entries"]);
    }
    feedback.plural = "clientResponses";
    const custom = plan(readDesign(JSON.stringify(d)));
    assert.equal(custom.modules[1].plural, "clientResponses");
    assert.equal(commands(custom)[2].filter((a) => a === "--plural").length, 1);
    assert.ok(commands(custom)[2].includes("clientResponses"));
    delete feedback.plural;
    feedback.name = "crmSurvey";
    assert.ok(!commands(plan(d))[2].includes("--plural"));
  }
});

test("invalid plural overrides fail before generation and cannot replace IAM or sibling routes", async () => {
  const { starter, plan, commands, readDesign } = await import("../gui/web/design.mjs");
  const d = starter();
  const [item] = d.modules;
  for (const plural of [null, 3, true, {}, ["items"], "", "X".repeat(71), "a/b", "--help", "hi\n", "product", "Product"]) {
    item.plural = plural;
    assert.throws(() => plan(readDesign(JSON.stringify(d))), /plural/i);
    assert.throws(() => commands(d), /plural/i);
  }
  item.plural = "categories";
  assert.throws(() => plan(d), /categories.*category|category.*categories/i);
  item.plural = "catalogItems";
  assert.doesNotThrow(() => plan(d));
  for (const iam of ["standalone", "embedded"]) {
    for (const plural of ["users", "Roles", "sessions", "auth", "Admin"]) {
      item.plural = plural;
      assert.throws(() => plan({ ...d, iam }), /IAM/);
    }
  }
});

test("draft validation isolates unfinished rows but enforces field and service contracts before generation", async () => {
  const { starter, field, plan, checkDraftField } = await import("../gui/web/design.mjs");
  for (const runtime of ["go", "node"]) {
    const d = starter();
    d.runtime = runtime;
    const [product, category, supplier] = d.modules;
    supplier.fields.push(field(), field());
    category.fields.push(field("details", "object"));
    const proposed = { ...field("catalog", "ref"), arg: "category" };
    const check = (f) => checkDraftField(d, supplier, [f, ...supplier.fields], f);
    assert.doesNotThrow(() => check(proposed));
    assert.throws(() => check({ ...proposed, name: "email" }), /Duplicate/);
    assert.throws(() => check({ ...proposed, name: "!" }), /Start with a letter/);
    assert.throws(() => check({ ...proposed, name: "id" }), /reserved/);
    assert.throws(() => check({ ...proposed, arg: "unknown" }), /related module/);
    assert.throws(
      () => check({ ...field("details", "object"), properties: [field()] }),
      /Enter a property name/,
    );
    category.fields.push({ ...field("item", "ref"), arg: "product" });
    product.fields.push({ ...field("vendor", "ref"), arg: "supplier" });
    assert.throws(() => check(proposed), /Circular/);
    product.fields.pop();
    category.service = "catalog-api";
    assert.throws(() => check(proposed), /service boundaries/);
    delete category.service;
    assert.equal(supplier.fields.length, 6);
    assert.throws(() => plan(d), /Add a property/);
    category.fields.splice(4, 1);
    assert.throws(() => plan(d), /supplier · Field 5 · Enter a field name/);
    supplier.fields.splice(4, 2, proposed);
    assert.match(plan(d).modules.find((m) => m.name === "supplier").fields, /catalog:ref\(category\)/);
  }
});

test("field rules are typed, bounded and carried in the plan", async () => {
  const { starter, plan, readDesign } = await import("../gui/web/design.mjs");
  const d = starter();
  const f = d.modules[0].fields[3];
  f.options = { min: 0, max: 10 };
  assert.deepEqual(plan(d).modules[0].options.stock, f.options);
  for (const options of [
    { min: 4, max: 0 },
    { min: "0" },
    { minLength: 1 },
    { type: "secret" },
    { default: 0.4 },
    { min: 1, default: 0 },
  ]) {
    f.options = options;
    assert.throws(() => plan(readDesign(JSON.stringify(d))));
  }
});

for (const runtime of process.env.KIMEPOP_GUI_TEST_GO ? ["node", "go"] : ["node"]) {
  test(runtime + " generates and edits rules and references without losing authored hooks", async (t) => {
    const { blank, moduleSpec, field, plan, commands } = await import("../gui/web/design.mjs");
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "schema-"));
    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
    const go = runtime === "go";
    const cli = go
      ? [process.env.KIMEPOP_GUI_TEST_GO]
      : [process.execPath, path.resolve(__dirname, "../bin/cli.js")];
    const run = (dir, args) => execFileSync(cli[0], [...cli.slice(1), ...args], { cwd: dir, stdio: "pipe" });
    const product = moduleSpec("product");
    product.fields = [
      {
        ...field("sku", "string", true),
        options: { minLength: 2, maxLength: 12, unique: true, updatable: false },
      },
      { ...field("stock", "integer"), options: { min: 0, max: 100, default: 0 } },
      { ...field("enabled", "boolean"), options: { default: false } },
      { ...field("details", "object"), properties: [{ ...field("score", "number"), options: { min: 0 } }] },
      { ...field("category", "ref"), arg: "category" },
    ];
    const d = {
      ...blank(),
      name: "catalog",
      runtime,
      database: "sqlite",
      nodeDatabase: "sqlite",
      modules: [product, { ...moduleSpec("category"), fields: [field("name")] }],
    };
    const dir = path.join(cwd, d.name);
    for (const [i, args] of commands(plan(d)).entries()) run(i ? dir : cwd, args);
    const project = require("../gui/project")(dir, cli);
    const hook = path.join(
      dir,
      go ? "internal/modules/product/hooks.go" : "src/modules/product/policies/product.policy.js",
    );
    fs.appendFileSync(hook, "\n// keep me\n");
    const original = project.read();
    const fields = (state) => state.design.modules.find((m) => m.name === "product").fields;
    const find = (state, name) => fields(state).find((f) => f.name === name);
    for (const f of product.fields) assert.deepEqual(find(original, f.name), f);
    find(original, "stock").options = { min: 1, default: 1 };
    find(original, "sku").options.maxLength = 5;
    find(original, "enabled").options = { default: true };
    find(original, "details").properties[0].options.max = 10;
    const review = await project.review(original.revision, original.design);
    assert.equal(find(project.read(), "stock").options.default, 0);
    project.apply(review.id);
    run(dir, ["generate"]);
    const after = project.read();
    assert.deepEqual(fields(after), fields(original));
    if (!go) {
      const file = path.join(dir, "src/modules/product/product.spec.js");
      const { normalizeSpec } = require("../utils/spec");
      const sample = normalizeSpec(require(file)).fields.find((f) => f.name === "sku").example;
      assert.ok(sample.length <= 5, "the generated fixture must respect updated length limits");
    }
    assert.match(fs.readFileSync(hook, "utf8"), /keep me/);
    assert.throws(() =>
      run(dir, ["m", "bad", "-f", "x:string", "--field-options", '{"x":{"internal":true}}']),
    );
  });
}

test("custom fiscal numbering, text validators and relationship policies round-trip",async()=>{
 const {starter,field,plan,readDesign}=await import("../gui/web/design.mjs");
 const d=starter();
 d.modules[0].fields.push({...field("invoice","sequence"),options:{format:"INV-{fiscalYear}-{number}",width:6,start:9,fiscalMonth:7}},
 {...field("category","ref"),arg:"category",options:{onDelete:"restrict",onArchive:"restrict"}},
 {...field("code"),options:{pattern:"^[A-Z0-9_-]+$"}});
 assert.deepEqual(plan(readDesign(JSON.stringify(d))).modules.at(-1).options?.invoice||plan(d).modules.find(m=>m.name==="product").options.invoice,d.modules[0].fields.at(-3).options);
 for(const bad of [{format:"bad"},{width:25},{fiscalMonth:13},{format:"{number}{number}"}]){
 d.modules[0].fields.at(-3).options=bad;
 assert.throws(()=>plan(d));
 }
});
