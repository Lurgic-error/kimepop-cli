const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { fixture } = require("./fixtures/database-review.cjs");
const project = require("../gui/project");
const { fileReview } = require("../gui/change-review");

for (const runtime of process.env.KIMEPOP_GO ? ["node", "go"] : ["node"]) {
  test(runtime + " named field permissions hold in the inspector, review and workspace regeneration", async (t) => {
    const { root, cli, run } = fixture(t, runtime, "index-pair");
    const go = runtime === "go";
    const module = "crmSurvey";
    const files = (name) => path.join(root, go ? "internal/modules" : "src/modules", name);
    const schema = path.join(files(module), go ? "module_gen.go" : "_generated/schema.js");
    function update(name, change) {
      const file = path.join(files(name), name + ".spec." + (go ? "json" : "js"));
      const raw = fs.readFileSync(file, "utf8");
      const declaration = go ? { json: raw, prefix: "" } : require("../gui/source-inspector").staticNodeSpec(raw);
      const spec = JSON.parse(declaration.json);
      change(spec);
      fs.writeFileSync(file, declaration.prefix + JSON.stringify(spec, null, 2) + (go ? "\n" : ";\n"));
    }
    const old = fs.readFileSync(schema, "utf8");
    update(module, (spec) => Object.assign(spec.fields.code, {
      classification: "restricted", readPermission: "crmSurvey:inspect",
      writePermission: "crmSurvey:updateCode", mask: "redact",
    }));
    run(["generate"]);
    const instance = project(root, cli);
    const { revision, design } = instance.read();
    const direct = await instance.inspect(revision, design, { module, field: "code" });
    assert.equal(direct.generated.saved, undefined);
    assert.equal(direct.generated.proposed, undefined);
    assert.equal(direct.indexPlan, undefined);
    assert.equal(direct.logical, undefined);
    assert.ok(!JSON.stringify(direct.delta || {}).includes("crmSurvey.code"));
    const full = await instance.inspect(revision, design, { module });
    assert.doesNotMatch(full.generated.proposed || "", /\bcode\b/);
    // Simulate a generated file from a different source revision.
    const stale = go ? old : old.replace("code: { type: String,", "code: { type: String, index: true,");
    assert.notEqual(stale, fs.readFileSync(schema, "utf8"));
    fs.writeFileSync(schema, stale);
    update("crmRecord", (spec) => { spec.fields.remarks = { type: "string" }; });
    const snap = instance.read();
    const single = await instance.review(snap.revision, snap.design);
    const workspace = await require("../gui/workspace-source").regenerate(
      new Map([[snap.design.name, { dir: root, snap }]]), [snap.design.name],
    );
    for (const plan of [single, workspace]) {
      assert.ok(plan.files.some((f) => f.diff?.includes("remarks")));
      const withheld = plan.files.filter((f) => f.path.includes("/crmSurvey/"));
      assert.ok(withheld.some((f) => f.path.endsWith(go ? "module_gen.go" : "_generated/schema.js")));
      assert.ok(withheld.every((f) => !f.diff && !f.identicalPath));
      assert.doesNotMatch(JSON.stringify(plan.files), /crmSurvey:(inspect|updateCode)/);
    }
    assert.equal(instance.read().revision, snap.revision);
    assert.equal(fs.readFileSync(schema, "utf8"), stale);
  });

  test(runtime + " review separates requested sources, generated effects and the verified guide", async (t) => {
    const { root, cli } = fixture(t, runtime, "index-pair");
    const go = runtime === "go";
    const guide = "docs/_generated/" + (go ? "GUI" : "KIMEPOP") + ".md";
    const filename = path.join(root, guide);
    const installed = fs.readFileSync(filename);
    fs.unlinkSync(filename);
    const service = project(root, cli);
    const { revision, design } = service.read();
    const survey = design.modules.find((m) => m.name === "crmSurvey");
    survey.fields = survey.fields.filter((f) => f.name !== "recordId");
    const plan = await service.review(revision, design);
    const byPath = new Map(plan.files.map((f) => [f.path, f]));
    const spec = byPath.get(go
      ? "internal/modules/crmSurvey/crmSurvey.spec.json"
      : "src/modules/crmSurvey/crmSurvey.spec.js");
    assert.equal(spec.effect, "requested");
    assert.equal(spec.origin, "definition");
    assert.equal(spec.module, "crmSurvey");
    assert.match(spec.diff, /recordId/);
    const generated = byPath.get(go
      ? "internal/modules/crmSurvey/module_gen.go"
      : "src/modules/crmSurvey/_generated/schema.js");
    assert.equal(generated.effect, "generated");
    assert.equal(generated.module, "crmSurvey");
    assert.equal(generated.origin, "generated");
    if (!go) {
      for (const rel of ["_generated/referencedBy.js", "use-cases/deleteCrmRecord.js"]) {
        const dependent = byPath.get("src/modules/crmRecord/" + rel);
        assert.equal(dependent.effect, "dependency");
        assert.equal(dependent.module, "crmRecord");
        assert.equal(dependent.related, "crmSurvey");
        assert.equal(dependent.origin, rel.startsWith("use-cases/") ? "tracked" : "generated");
        assert.equal(dependent.diff, undefined);
      }
    }
    const docs = byPath.get(guide);
    assert.equal(docs.action, "Add");
    assert.equal(docs.origin, "guide");
    assert.equal(docs.effect, "refresh");
    assert.match(docs.outline, go ? /^# Kimepop project builder/ : /^# kimepop spec reference/);
    assert.ok(docs.outline.includes("\n## "));
    assert.ok(docs.outline.length <= 1500);
    assert.ok(docs.outline.split("\n").every((line) => installed.includes(line)));
    assert.equal(docs.diff, undefined);
    assert.equal(service.read().revision, revision);
    assert.equal(fs.existsSync(filename), false);
  });
}

for (const [runtime, database] of [
  ["node", "postgres"], ["node", "mysql"], ["node", "mongodb"], ["node", "sqlite"],
  ["go", "postgres"], ["go", "mysql"], ["go", "mongodb"], ["go", "sqlite"],
]) {
  test(runtime + " " + database + " inspects real field and ordered index sources, separate from logical changes", {
    skip: runtime === "go" && !process.env.KIMEPOP_GO,
    timeout: 90000,
  }, async (t) => {
    const { root, run, cli } = fixture(t, runtime, "index-pair", database);
    const service = project(root, cli);
    const module = "crmSurvey";
    const selection = { module, field: "rating" };
    const { revision, design } = service.read();
    const survey = design.modules.find((m) => m.name === module);
    survey.fields.find((f) => f.name === "rating").options.index = true;
    survey.behavior = { ...survey.behavior, indexes: [
      { fields: { rating: -1, code: 1 }, options: { unique: true } },
    ] };
    const result = await service.inspect(revision, design, selection);
    assert.equal(result.indexPlan?.sourceOnly, true);
    assert.equal(result.indexPlan.driver, database);
    assert.deepEqual(result.indexPlan.saved, []);
    const planned = result.indexPlan.proposed;
    assert.deepEqual(planned.map((row) => [row.fields, row.unique]),
      [[{ rating: 1 }, false], [{ rating: -1, code: 1 }, true]]);
    if (runtime === "node" || ["mongodb", "mysql"].includes(database)) {
      assert.equal(result.delta, undefined);
      assert.deepEqual(result.logical?.saved, [{ operation: "Add field", module, field: "rating" }]);
      assert.deepEqual(result.logical?.proposed, result.logical.saved);
      assert.ok(!JSON.stringify(result.logical).includes("sql"));
    }
    if (database === "mongodb") {
      assert.ok(planned.every((row) => !row.sql));
    } else if (runtime === "go" && database !== "mysql") {
      for (const row of planned) assert.ok(result.delta.added.includes(row.sql));
    } else {
      for (const row of planned) {
        const { bucket, declaration } = require("../commands/indexes").indexIdentity(runtime, design.name, module, module);
        const sql = require("../utils/documentIndexSQL").statement(
          { driver: database, bucket, go: runtime === "go" },
          declaration(row.fields, row.unique),
        );
        assert.equal(row.sql, sql);
      }
      assert.match(planned[1].sql, /rating.*DESC.*code.*ASC/);
    }
    assert.equal(service.read().revision, revision);
    const saved = service.apply((await service.review(revision, design)).id);
    const stored = saved.design.modules.find((m) => m.name === module);
    delete stored.fields.find((f) => f.name === "rating").options.index;
    delete stored.behavior.indexes;
    const reverse = await service.inspect(saved.revision, saved.design, selection);
    assert.deepEqual(reverse.indexPlan.saved, planned);
    assert.deepEqual(reverse.indexPlan.proposed, []);
    assert.equal(service.read().revision, saved.revision);
    if (runtime === "go" && ["postgres", "sqlite"].includes(database)) {
      const operations = JSON.parse(run(["migrate", "diff", "--json"])).operations;
      for (const row of planned) assert.ok(operations.some((op) => op.sql === row.sql));
    }
    assert.equal(fs.existsSync(path.join(root, "migrations")), false);
  });
}

test("Node inspector attributes one local reference and skips implicit execution of an authored model", async (t) => {
  const { root, cli } = fixture(t, "node", "index-pair");
  const instance = project(root, cli);
  const inspect = () => {
    const { revision, design } = instance.read();
    return instance.inspect(revision, design, { module: "crmSurvey", field: "recordId" });
  };
  const first = await inspect();
  assert.deepEqual(first.logical?.saved, [{
    operation: "Add field", module: "crmSurvey", field: "recordId", dependsOn: ["crmRecord"],
  }]);
  const model = path.join(root, "src/modules/crmSurvey/models/crmSurveyModel.js");
  const marker = path.join(path.dirname(root), "custom-model-ran");
  fs.appendFileSync(model, "\nrequire('node:fs').writeFileSync(" + JSON.stringify(marker) + ", 'unexpected');\n");
  const edited = await inspect();
  assert.equal(edited.logical, undefined);
  assert.equal(fs.existsSync(marker), false);
});

test("implicit Node migration inspection never loads authored model dependencies", async (t) => {
  const { root, cli } = fixture(t, "node", "index-pair", "postgres");
  const instance = project(root, cli);
  const marker = path.join(path.dirname(root), "untracked-dependency-ran");
  const sentinel = "\nrequire('node:fs').writeFileSync(" + JSON.stringify(marker) + ", 'unexpected');\n";
  const inspect = async () => {
    const { revision, design } = instance.read();
    return instance.inspect(revision, design, { module: "crmSurvey", field: "rating" });
  };
  for (const relative of [
    "src/core/schemas/baseFields.js", "src/modules/crmSurvey/_generated/schema.js",
    "src/modules/crmSurvey/_generated/fieldRules.js",
  ]) {
    const filename = path.join(root, relative);
    const original = fs.readFileSync(filename, "utf8");
    try {
      fs.writeFileSync(filename, original.replace("\n\n", "\n" + sentinel + "\n"));
      const result = await inspect();
      assert.equal(fs.existsSync(marker), false, relative);
      assert.equal(result.logical, undefined);
    } finally {
      fs.writeFileSync(filename, original);
    }
  }
  const local = path.join(root, "node_modules", "mongoose");
  fs.mkdirSync(local, { recursive: true });
  fs.writeFileSync(path.join(local, "index.js"), sentinel + "throw Error('unexpected local model');\n");
  const clean = await inspect();
  assert.equal(fs.existsSync(marker), false);
  assert.deepEqual(clean.logical.saved, [{ operation: "Add field", module: "crmSurvey", field: "rating" }]);
});

test("source migration totals and field labels exclude restricted storage and generated secrets", () => {
  const { projection } = require("../gui/inspection-plan");
  const fields = {
    rating: { type: "integer" }, privateNote: { type: "encrypted" }, key: { type: "secret" },
    protectedNote: { type: "string", sensitive: true }, apiToken: { type: "string" },
    code: { type: "string", readPermission: "survey:readPrivate" },
  };
  const source = side(["item"]);
  const item = source.sources.get("item");
  item.spec.fields = fields;
  item.mod.fields = Object.entries(fields).map(([name, { type }]) => ({ name, type }));
  item.mod.lockedIndexes = ["code"];
  source.operations = Object.keys(fields).map((name) => ({
    operation: "Add field", module: "item", fields: [{ name }], origin: "declared", sql: "add item." + name,
  }));
  for (const runtime of ["node", "go"]) {
    const design = { name: "catalog", runtime, database: "postgres", nodeDatabase: "postgres" };
    const project = (field) => projection(design, { module: "item", field }, source, source);
    const all = project();
    if (runtime === "go") assert.equal(all.delta.baseline, 1);
    else assert.deepEqual(all.logical.saved.map((row) => row.field), ["rating"]);
    for (const hidden of Object.keys(fields).slice(1)) assert.deepEqual(project(hidden), {});
  }
});

test("missing, truncated, legacy and mismatched compiler output never becomes a clean source report", async () => {
  const { report } = require("../gui/inspection-plan");
  const snapshot = side([]);
  for (const runtime of ["go", "node"]) {
    const design = { name: "catalog", runtime, database: "postgres", nodeDatabase: "postgres" };
    const read = (expression) => report([process.execPath, "-e", expression], __dirname, design, snapshot);
    const good = { service: "catalog", driver: "postgres", sourceOnly: true, operations: [] };
    assert.deepEqual(await read("process.stdout.write(" + JSON.stringify(JSON.stringify(good)) + ")"), []);
    for (const text of [
      "", "{", "add privateFixture", JSON.stringify({ ...good, service: "other" }),
      JSON.stringify({ ...good, sourceOnly: false }),
      JSON.stringify({ ...good, operations: [{ privateFixture: true }] }),
    ]) assert.equal(await read("process.stdout.write(" + JSON.stringify(text) + ")"), undefined);
    assert.equal(await read("console.error(\"error: unknown option '--json'\"); process.exit(1)"), undefined);
  }
});

test("generated files in a moved child get reciprocal byte matches without merging writes", async (t) => {
  const { root, cli, run } = fixture(t, "node", "index-pair");
  run(["add-sub-module", "crmRecord", "item", "--fields", "amount:number"]);
  const service = project(root, cli);
  const { revision, design } = service.read();
  design.modules.find((m) => m.name === "crmRecord/item").name = "crmSurvey/item";
  const plan = await service.review(revision, design);
  const from = "src/modules/crmRecord/item/_generated/events.js";
  const to = "src/modules/crmSurvey/item/_generated/events.js";
  const lookup = (name) => plan.files.find((file) => file.path === name);
  assert.equal(lookup(from).action, "Remove");
  assert.equal(lookup(to).action, "Add");
  assert.equal(lookup(from).identicalPath, to);
  assert.equal(lookup(to).identicalPath, from);
  assert.ok(!plan.files.some((file) => file.identicalPath && file.origin !== "generated"));
  assert.equal(service.read().revision, revision);
  const bytes = fs.readFileSync(path.join(root, from));
  const out = service.apply(plan.id);
  assert.equal(fs.existsSync(path.join(root, from)), false);
  assert.deepEqual(fs.readFileSync(path.join(root, to)), bytes);
  assert.deepEqual(fs.readFileSync(path.join(root, out.backup, from)), bytes);
});

function file(text) {
  return { data: Buffer.from(text), mode: 0o644 };
}
function side(names, options = {}) {
  const files = new Map([[".kimepop/state.json", file('{"authored":{}}')]]);
  const sources = new Map();
  for (const name of names) {
    const rel = "src/modules/" + name + "/item.spec.js";
    const spec = { name: "item", fields: { value: { type: "string", ...options } } };
    files.set(rel, file("module.exports = " + JSON.stringify(spec)));
    sources.set(name, { rel, spec, mod: { name, fields: [] } });
  }
  return { files, sources };
}
const event = require("../utils/fs").generatedBanner("js", "item.spec.js") + "module.exports = {};\n";
const modulePath = (name) => "src/modules/" + name + "/_generated/events.js";
function match({ old = event, next = event, names = ["b/item"], props, unknown, beforeUnknown } = {}) {
  const before = side(beforeUnknown ? [] : ["a/item"]);
  const after = side(unknown ? [] : names, props);
  const changes = [
    { rel: modulePath("a/item"), old: file(old) },
    ...names.map((name) => ({ rel: modulePath(name), next: file(next) })),
  ];
  for (const change of changes) {
    (change.old ? before : after).files.set(change.rel, change.old || change.next);
  }
  return fileReview(changes, { before, after, go: false, requested: new Set(["a/item", ...names]) });
}

test("unknown, protected, binary, oversized, custom and ambiguous files stay independent", () => {
  assert.equal(match()[0].identicalPath, modulePath("b/item"));
  for (const options of [
    { unknown: true },
    { beforeUnknown: true },
    { names: ["b/item", "c/item"] },
    { next: event + "// new contents" },
    { props: { readPermission: "restricted" } },
    { props: { inputOnly: true } },
    ...["// hand written", "/* kimepop:generated */\nmodule.exports = {};", event.replace("item.spec", "private.spec"),
      event + "\0", event + "password", event + "a".repeat(270000)]
      .map((text) => ({ old: text, next: text })),
  ]) {
    const entries = match(options);
    assert.ok(entries.every((f) => !f.identicalPath && !f.diff));
  }
});

test("a generated schema cannot reintroduce a protected declaration in a diff", () => {
  const name = "a/item";
  const rel = "src/modules/" + name + "/_generated/schema.js";
  const contents = (index) => file(require("../utils/fs").generatedBanner("js", "item.spec.js") +
    "  /* ---------- domain fields ---------- */\n" +
    "  value: { type: String" + (index ? ", index: true" : "") + " },\n};\n");
  const change = { rel, old: contents(false), next: contents(true) };
  for (const sensitiveSide of ["before", "after", "none"]) {
    const context = { go: false, requested: new Set([name]) };
    for (const state of ["before", "after"]) {
      context[state] = side([name], sensitiveSide === state ? { readPermission: "restricted" } : {});
      context[state].files.set(rel, state === "before" ? change.old : change.next);
    }
    const [row] = fileReview([change], context);
    if (sensitiveSide === "none") assert.match(row.diff, /index: true/);
    else assert.equal(row.diff, undefined);
  }
});

test("guide ownership never follows an untrusted path, suffix or banner", () => {
  const real = fs.readFileSync(path.join(__dirname, "../docs/GUI.md"));
  const rel = "docs/_generated/GUI.md";
  const context = { go: true, before: side([]), after: side([]), requested: new Set() };
  const fake = file(Buffer.concat([real, Buffer.from("\n## Local only material\n")]));
  for (const change of [
    { rel, next: fake },
    { rel, old: fake, next: file(real) },
    { rel, old: file(real), next: fake },
    { rel: "custom/docs/_generated/GUI.md", next: file(real) },
    { rel: "docs/_generated/handbook.md", next: file(real) },
    { rel: "docs/_generated/GUI.md", next: file("<!-- kimepop:generated -->\n# Local only material") },
  ]) {
    const [entry] = fileReview([change], context);
    assert.ok(!entry.outline && !entry.diff && !entry.identicalPath);
    assert.ok(!JSON.stringify(entry).includes("Local only material"));
  }
});
