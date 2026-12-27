const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { execFileSync } = require("node:child_process");

for (const go of process.env.KIMEPOP_GUI_TEST_GO ? [false, true] : [false]) {
  test("review and apply changes to a trusted " + (go ? "Go" : "Node") + " project", async t => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "gui-edit-"));
    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
    const cli = go ? [process.env.KIMEPOP_GUI_TEST_GO] : [process.execPath, path.resolve(__dirname, "../bin/cli.js")];
    const dir = path.join(cwd, "inventory");
    const run = (where, ...args) => execFileSync(cli[0], [...cli.slice(1), ...args], { cwd: where, stdio: "pipe" });
    run(cwd, "new", "inventory");
    run(dir, "m", "product", "-f", "name:string!,price:number");
    run(dir, "add-sub-module", "product", "variant", "-f", "code:string!");
    run(dir, "m", "legacy", "-f", "name:string!");
    const project = require("../gui/project")(dir, cli);
    const initial = project.read();
    const d = initial.design;
    const product = d.modules.find(m => m.name === "product");
    const base = go ? "internal/modules/" : "src/modules/";
    const spec = path.join(dir, base + "product/product.spec." + (go ? "json" : "js"));
    const hook = path.join(dir, base + "product/" + (go ? "hooks.go" : "policies/product.policy.js"));
    fs.appendFileSync(hook, "\n// authored logic\n");
    const variant = d.modules.find(m => m.name === "product/variant");
    assert.deepEqual(variant.fields.map(v => v.name), ["code"]);
    variant.fields[0].required = false;
    d.modules = [product, variant, { name: "order", domain: "", fields: [], statuses: [] }];
    product.fields[1].type = "integer";
    const { field } = await import("../gui/web/design.mjs");
    const lines = { ...field("lines", "object"), array: true, properties: [field("sku", "string", true)] };
    lines.properties.push({ ...field("cost", "money"), arg: "30,2" });
    product.statuses = ["draft", "approved", "cancelled"];
    const numbering = { gapless:true, reserveUntil:"approved", voidOn:"cancelled" };
    product.fields.push(lines, {...field("serial", "sequence"),numbering});
    await assert.rejects(project.review(initial.revision, d), /changed/);
    const revision = project.read().revision;
    const review = await project.review(revision, d);
    assert.ok(review.files.length);
    assert.match(fs.readFileSync(spec, "utf8"), /number/);
    assert.throws(() => project.apply("wrong"), /review/);
    const result = project.apply(review.id);
    assert.match(fs.readFileSync(spec, "utf8"), /integer/);
    const obj = result.design.modules.find(m => m.name === "product").fields.find(f => f.name === "lines");
    assert.deepEqual(obj, lines);
    assert.equal(result.design.modules.find(m => m.name === "product").fields.at(-1).type, "sequence");
    assert.match(fs.readFileSync(spec, "utf8"), /"numbering"/);
    const savedSerial = result.design.modules.find(m=>m.name==="product").fields.at(-1);
    assert.deepEqual(savedSerial.numbering,numbering);
    delete savedSerial.numbering.voidOn;
    obj.properties.push(field("qty", "integer"));
    const nested = await project.review(result.revision, result.design);
    const edited = project.apply(nested.id);
    assert.deepEqual(edited.design.modules.find(m=>m.name==="product").fields.at(-1).numbering,
      {gapless:true,reserveUntil:"approved"});
    assert.match(fs.readFileSync(spec, "utf8"), /"qty"/);
    assert.match(fs.readFileSync(hook, "utf8"), /authored logic/);
    assert.ok(fs.existsSync(path.join(dir, base + "order")));
    assert.ok(!fs.existsSync(path.join(dir, base + "legacy/legacy.spec." + (go ? "json" : "js"))));
    assert.ok(fs.existsSync(path.join(dir, result.backup, base, "legacy")));
    assert.throws(() => project.apply(review.id), /review/);
    assert.deepEqual(project.read().design.modules.map(m => m.name).sort(), ["order", "product", "product/variant"]);
    run(dir, "generate");
  });
}

test("folder selection only opens a trusted choice and issues a private session", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gui-choice-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, ".kimepop"));
  fs.writeFileSync(path.join(dir, ".kimepop/state.json"), "{}");
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "trusted" }));
  let called = 0;
  const server = await require("../gui/server")({ port: "0", chooseFolder: async () => { called++; return dir; } });
  t.after(() => server?.close());
  assert.ok(server);
  const url = "http://127.0.0.1:" + server.address().port;
  const send = (route, data = {}, token = "", origin = url) => fetch(url + route, {
    method: "POST", headers: { Origin: origin, "Content-Type": "application/json", "X-Kimepop-Session": token }, body: JSON.stringify(data),
  });
  assert.equal((await send("/choose", {}, "", "https://elsewhere.example")).status, 403);
  assert.equal((await send("/choose", { path: dir })).status, 400);
  assert.equal(called, 0);
  const choice = await (await send("/choose")).json();
  assert.equal(called, 1);
  assert.equal((await send("/project")).status, 403);
  assert.equal((await (await send("/project", {}, choice.session)).json()).design.name, "trusted");
});

test("existing static field shorthand opens as typed editor rows", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gui-shorthand-"));
  try {
    fs.mkdirSync(path.join(dir, ".kimepop"));
    fs.writeFileSync(path.join(dir, ".kimepop/state.json"), "{}");
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "orders" }));
    const mod = path.join(dir, "src/modules/item");
    fs.mkdirSync(mod, { recursive: true });
    fs.writeFileSync(path.join(mod, "item.spec.js"), 'module.exports = {"name":"item","fields":{"name":"string!","sizes":"enum(S,M)[]"}};');
    const { design } = require("../gui/project")(dir, []).read();
    assert.equal(design.modules[0].fields[0].required, true);
    assert.equal(design.modules[0].fields[1].arg, "S,M");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("an older Node core needs a reviewed upgrade before accepting protected fields", async t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "gui-upgrade-"));
  t.after(() => fs.rmSync(cwd, {recursive:true,force:true}));
  const cli = [process.execPath, path.resolve(__dirname,"../bin/cli.js")];
  const dir = path.join(cwd, "inventory");
  execFileSync(cli[0], [cli[1], "new","inventory"], {cwd});
  execFileSync(cli[0], [cli[1], "m","asset","-f","name:string!"], {cwd:dir});
  const core = path.join(dir, "src/core/db/fieldPersistence.js");
  fs.unlinkSync(core);
  const project = require("../gui/project")(dir,cli);
  const {design,revision} = project.read();
  const {field} = await import("../gui/web/design.mjs");
  design.modules[0].fields.push(field("privateNote","encrypted"));
  await assert.rejects(project.review(revision,design), /Upgrade framework/);
  const review = await project.review(revision,design,"upgrade");
  assert.ok(!fs.existsSync(core));
  assert.ok(review.files.some(f=>f.path.endsWith("/fieldPersistence.js")));
  const saved = project.apply(review.id);
  assert.ok(fs.existsSync(core));
  assert.equal(saved.design.modules[0].fields.at(-1).type, "encrypted");
  saved.design.modules[0].fields.pop();
  await assert.rejects(project.review(saved.revision,saved.design), /protected field/);
});
