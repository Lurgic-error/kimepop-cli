const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const project = require("../gui/project");

function fixture(t, runtime) {
  const go = runtime === "go";
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-owner-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, "inventory");
  const cli = go ? [process.env.KIMEPOP_GUI_TEST_GO] : [process.execPath, require.resolve("../bin/cli")];
  const run = (cwd, ...args) => execFileSync(cli[0], [...cli.slice(1), ...args], { cwd, stdio: "pipe" });
  run(dir, go ? "new" : "create-project", "inventory", "--db", "sqlite");
  run(root, "add-module", "order", "--fields", "title:string!,quantity:integer!");
  run(root, "add-module", "catalog", "--fields", "title:string!");
  const policy = go ? "internal/modules/order/hooks.go" : "src/modules/order/policies/order.policy.js";
  return { root, policy, go, app: project(root, cli), regenerate: () => run(root, "generate") };
}

if (process.env.KIMEPOP_GUI_TEST_GO)
  test("Go IAM reviews update the generated registry and preserve manual catalogue edits", async (t) => {
    const { app, root } = fixture(t, "go");
    execFileSync(process.env.KIMEPOP_GUI_TEST_GO, ["add-iam"], { cwd: root, stdio: "pipe" });
    const file = "internal/modules/roles/permissions.json";
    const registry = path.join(root, file);
    const original = fs.readFileSync(registry);
    const review = async () => {
      const { revision, design } = app.read();
      design.modules.push({
        name: "shipment",
        domain: "",
        statuses: [],
        fields: [{ name: "title", type: "string", arg: "", array: false, required: true }],
      });
      return app.review(revision, design);
    };
    fs.writeFileSync(
      registry,
      JSON.stringify([...JSON.parse(original), "local:reserved"].sort(), null, 2) + "\n",
    );
    const manual = fs.readFileSync(registry);
    await assert.rejects(review(), /authored|local edits/i);
    assert.deepEqual(fs.readFileSync(registry), manual);
    fs.writeFileSync(registry, original);
    const result = await review();
    assert.ok(result.files.some((f) => f.path === file));
    assert.deepEqual(fs.readFileSync(registry), original);
    app.apply(result.id);
    assert.ok(JSON.parse(fs.readFileSync(registry)).includes("shipment:read"));
  });

for (const runtime of process.env.KIMEPOP_GUI_TEST_GO ? ["go", "node"] : ["node"]) {
  test(
    runtime + " reviewed regeneration never reinstates a missing authored authorization policy",
    async (t) => {
      const { root, app, policy } = fixture(t, runtime);
      fs.unlinkSync(path.join(root, policy));
      const { revision, design } = app.read();
      await assert.rejects(app.review(revision, design), /missing authored/i);
      assert.equal(app.read().revision, revision);
      assert.equal(fs.existsSync(path.join(root, policy)), false);
    },
  );
  test(runtime + " reviewed module removal protects edited code and untracked local handlers", async (t) => {
    const { root, app, policy, go } = fixture(t, runtime);
    const file = path.join(root, policy),
      original = fs.readFileSync(file);
    const remove = async () => {
      const { revision, design } = app.read();
      design.modules = design.modules.filter((m) => m.name !== "order");
      await assert.rejects(app.review(revision, design), /authored|local edits/i);
      assert.equal(app.read().revision, revision);
    };
    fs.appendFileSync(file, "\n// local reviewer configuration\n");
    await remove();
    fs.writeFileSync(file, original);
    const custom = go ? "internal/application/order/adapter.go" : "src/modules/order/handlers/adapter.js";
    fs.writeFileSync(path.join(root, custom), go ? "package usecase\n" : "module.exports=()=>true;\n");
    await remove();
    fs.unlinkSync(path.join(root, custom));
    const { revision, design } = app.read();
    design.modules = design.modules.filter((m) => m.name !== "order");
    const cleanup = await app.review(revision, design);
    assert.ok(cleanup.files.some((change) => change.path === policy && change.action === "Remove"));
    assert.equal(app.read().revision, revision, "Review is source-only");
  });
  test(
    runtime + " reviewed and direct regeneration preserve ten authored extension categories",
    async (t) => {
      const { root, app, policy, go, regenerate } = fixture(t, runtime);
      const expected = new Map();
      function author(rel, code, replace) {
        const file = path.join(root, rel);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const prev = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
        const next = replace ? prev.replace(replace, code) : prev + "\n" + code + "\n";
        assert.notEqual(next, prev, rel);
        fs.writeFileSync(file, next);
        expected.set(rel, Buffer.from(next));
      }
      const check = () => {
        for (const [rel, bytes] of expected)
          assert.ok(bytes.equals(fs.readFileSync(path.join(root, rel))), "Preserve " + rel);
      };
      if (go) {
        author(policy, 'return actor["reviewer"] == true', "return true");
        author(
          "internal/application/order/fees.go",
          "package usecase\nfunc fee(total int)int{return total/5}",
        );
        author(
          "internal/modules/order/http.go",
          'package module\nimport "net/http"\nfunc orderHealth(w http.ResponseWriter,r *http.Request){w.WriteHeader(204)}',
        );
        author("internal/domain/order/rules.go", "func validQuantity(x int)bool{return x>0}");
        author("internal/modules/order/events.go", "func recordEvent(e core.Event){OnEvent(e)}");
        author(
          "internal/integration/order_receiver.go",
          'package integration\nfunc acceptOrder(id string)bool{return id!=""}',
        );
        author(
          "internal/modules/order/hooks_test.go",
          'func TestOwnershipPreserved(t *testing.T){if Authorize(core.Record{},"read",nil)||!Authorize(core.Record{"reviewer":true},"read",nil){t.Fatal("custom permission lost")}}',
        );
        author("config/development.json", "  ");
        author("internal/modules/order/README.md", "Order reviewer guide");
      } else {
        author(policy, "return actor?.reviewer === true;", "return true;");
        author("src/modules/order/use-cases/createOrder.js", "function fee(total){return total/5;}");
        author(
          "src/modules/order/controllers/createOrder.js",
          "function health(req,res){res.sendStatus(204);}",
        );
        author("src/modules/order/entities/order.js", "function validQuantity(x){return x>0;}");
        author("src/modules/order/events/index.js", "function recordEvent(e){return e.orderId;}");
        author("src/modules/order/repositories/receiver.js", "module.exports=id=>!!id;");
        author(
          "src/modules/order/tests/order.test.js",
          "test('fees remain positive',()=>expect(1).toBeGreaterThan(0));",
        );
        author("src/config/index.js", "const reviewHours=48;");
        author("src/modules/order/README.md", "Order reviewer guide");
      }
      author("migrations/order-review.sql", "-- Add independently reviewed order archive\nSELECT 1;");
      assert.equal(expected.size, 10);
      const { revision, design } = app.read();
      const order = design.modules.find((m) => m.name === "order");
      order.fields.push({ name: "rating", type: "integer", required: false, array: false, arg: "" });
      const ready = await app.review(revision, design);
      assert.ok(ready.files.some((f) => f.path.includes("order.spec.")));
      assert.ok(!ready.files.some((f) => expected.has(f.path)));
      check();
      const saved = app.apply(ready.id);
      check();
      assert.ok(fs.existsSync(path.join(root, saved.backup, "added.json")));
      assert.ok(saved.design.modules.find((m) => m.name === "order").fields.some((f) => f.name === "rating"));
      const after = saved.revision;
      regenerate();
      check();
      regenerate();
      check();
      assert.equal(app.read().revision, after, "Repeat generation must be deterministic");
      if (go) {
        execFileSync(
          "go",
          ["test", "-count=1", "-run", "^TestOwnershipPreserved$", "./internal/modules/order"],
          { cwd: root, stdio: "pipe" },
        );
      } else {
        const { assertCanAccessOrder } = require(path.join(root, policy));
        assert.equal(assertCanAccessOrder({}, {}), false);
        assert.equal(assertCanAccessOrder({ reviewer: true }, {}), true);
      }
      check();
    },
  );
}

for (const runtime of process.env.KIMEPOP_GUI_TEST_GO ? ["go", "node"] : ["node"])
  test(runtime + " source review at four levels preserves the immediate owner and authored extension", async t => {
    const { root, app, go, regenerate } = fixture(t, runtime);
    const cli = go ? [process.env.KIMEPOP_GUI_TEST_GO] : [process.execPath, require.resolve("../bin/cli")];
    let key = "order";
    for (const name of ["line", "piece", "label"]) {
      execFileSync(cli[0], [...cli.slice(1), "add-sub-module", key, name, "--fields", "title:string!"],
        { cwd: root, stdio: "pipe" });
      key += "/" + name;
    }
    const extension = go ? "internal/modules/" + key + "/hooks.go" : "src/modules/" + key + "/policies/label.policy.js";
    const file = path.join(root, extension);
    fs.appendFileSync(file, "\n// Authored review marker for the label policy.\n");
    const original = fs.readFileSync(file);
    const leaf = value => value.design.modules.find(m => m.name === key);
    const records = () => leaf(app.read({ recordAccess: true }));
    assert.deepEqual(records().recordParent, { module: "order/line/piece", field: "piece" });
    const before = app.read();
    leaf(before).fields.push({ name:"copies", type:"integer", required:false, array:false, arg:"" });
    const review = await app.review(before.revision, before.design);
    assert.ok(review.files.some(f => f.path.includes(key + "/label.spec.")));
    assert.ok(!review.files.some(f => f.path === extension));
    const saved = app.apply(review.id);
    assert.ok(leaf(saved).fields.some(f => f.name === "copies"));
    regenerate();
    assert.equal(app.read().revision, saved.revision);
    assert.deepEqual(records().recordParent, { module: "order/line/piece", field: "piece" });
    assert.deepEqual(fs.readFileSync(file), original);
  });
