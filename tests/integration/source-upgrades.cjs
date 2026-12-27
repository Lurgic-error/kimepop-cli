// Opt-in regression for two distinct local generator snapshots. No databases,
// dependency installation, published artifacts or external services are used.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { sourceTree, recover } = require("./version-fixture.cjs");
const { host, privateHome } = require("../fixtures/source-history.cjs");

const oldGo = process.env.KP_PRIOR_GO_CLI;
const oldNode = process.env.KP_PRIOR_NODE_CLI;
for (const [runtime, baseline] of [
  ["go", oldGo],
  ["node", oldNode],
]) {
  test(
    runtime +
      " earlier source keeps ten authored extensions through a reviewed upgrade and two regenerations",
    {
      skip: !baseline,
      timeout: 300000,
    },
    async (t) => {
      const go = runtime === "go";
      const current = go ? process.env.KIMEPOP_GO : require.resolve("../../bin/cli");
      assert.ok(path.isAbsolute(current) && path.isAbsolute(baseline) && baseline !== current);
      const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-prior-")));
      t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
      privateHome(t, dir);
      const root = path.join(dir, "stock");
      function run(cwd, command, ...args) {
        const result = spawnSync(command, args, { cwd, timeout: 90000, stdio: "pipe" });
        assert.equal(result.status, 0, "Local command " + (command === process.execPath ? args[1] : args[0]));
      }
      function cli(cwd, script, ...args) {
        return go ? run(cwd, script, ...args) : run(cwd, process.execPath, script, ...args);
      }
      cli(dir, baseline, go ? "new" : "create-project", "stock", "--db", "sqlite");
      cli(root, baseline, "add-module", "order", "--fields", "title:string!,quantity:integer!");
      cli(root, baseline, "add-module", "catalog", "--fields", "title:string!");
      const edited = [];
      function add(rel, source, replace) {
        const file = path.join(root, rel);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const prev = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
        const next = replace ? prev.replace(replace, source) : prev + "\n" + source + "\n";
        assert.notEqual(next, prev, rel);
        fs.writeFileSync(file, next);
        edited.push(rel);
      }
      if (go) {
        add("internal/application/order/fees.go", "package usecase\nfunc fee(total int)int{return total/5}");
        add("internal/modules/order/hooks.go", 'return actor["reviewer"] == true', "return true");
        add(
          "internal/modules/order/local_http.go",
          'package module\nimport "net/http"\nfunc localHealth(w http.ResponseWriter,r *http.Request){w.WriteHeader(204)}',
        );
        add("internal/domain/order/rules.go", "func validQuantity(n int)bool{return n>0}");
        add("internal/modules/order/events.go", "func localDelivery(e core.Event){OnEvent(e)}");
        add("internal/integration/local.go", 'package integration\nfunc valid(id string)bool{return id!=""}');
        add(
          "internal/modules/order/hooks_test.go",
          'func TestPreservedReview(t *testing.T){if Authorize(core.Record{},"read",nil)||!Authorize(core.Record{"reviewer":true},"read",nil){t.Fatal("local policy missing")}}',
        );
        const config = "config/development.json";
        const settings = JSON.parse(fs.readFileSync(path.join(root, config)));
        settings.flags.review = 45;
        add(config, JSON.stringify(settings, null, 2) + "\n", /^[\s\S]+$/);
        assert.equal(JSON.parse(fs.readFileSync(path.join(root, config))).flags.review, 45);
        add("internal/modules/order/README.md", "Custom stock instructions");
      } else {
        add("src/modules/order/use-cases/createOrder.js", "function fee(total){return total/5;}");
        add("src/modules/order/policies/order.policy.js", "return actor?.reviewer === true;", "return true;");
        add(
          "src/modules/order/controllers/createOrder.js",
          "function localHealth(req,res){res.sendStatus(204);}",
        );
        add("src/modules/order/entities/order.js", "function validQuantity(n){return n>0;}");
        add("src/modules/order/events/index.js", "function localDelivery(event){return event.orderId;}");
        add("src/modules/order/repositories/receiver.js", "module.exports=id=>!!id;");
        add("src/modules/order/tests/order.test.js", "test('local rule',()=>expect(2).toBeGreaterThan(0));");
        add("src/config/index.js", "const localReviewHours=8;");
        add("src/modules/order/README.md", "Custom stock instructions");
      }
      add("migrations/stock.sql", "-- Independently reviewed historical migration\nSELECT 1;");
      assert.equal(edited.length, 10);
      const api = path.join(
        root,
        go ? "internal/modules/openapi.json" : "src/modules/order/_generated/order.swagger.js",
      );
      function operations() {
        const text = fs.readFileSync(api, "utf8");
        const ids = go
          ? Object.values(JSON.parse(text).paths)
              .flatMap((p) => Object.values(p).map((o) => o.operationId))
              .filter(Boolean)
          : Array.from(text.matchAll(/operationId:\s+([a-zA-Z0-9_]+)/g), (m) => m[1]);
        assert.ok(
          ids.includes("createOrder") && ids.includes("listOrders"),
          "Published resource operation IDs",
        );
        return ids.sort();
      }
      const before = sourceTree(root),
        priorIds = operations();
      const app = await host(root);
      t.after(app.close);
      const { request } = app;
      const { design, revision } = await request("/project");
      const plan = await request("/review", { task: "upgrade", revision, design });
      assert.ok(plan.files.length > 0, "Select a genuine earlier snapshot");
      assert.ok(!plan.files.some((f) => edited.includes(f.path)));
      assert.deepEqual(sourceTree(root), before);
      const saved = await request("/apply", { id: plan.id });
      assert.equal(saved.state, "saved");
      const evidence = await request("/source/history", { id: plan.id });
      assert.equal(evidence.item.kind, "upgrade");
      assert.equal(evidence.source.saved, plan.files.length);
      assert.deepEqual(evidence.backup, {
        verified: evidence.item.update + evidence.item.remove,
        manifest: true,
      });
      const check = () => {
        const tree = sourceTree(root);
        for (const rel of edited) assert.deepEqual(tree[rel], before[rel], rel);
        assert.deepEqual(operations(), priorIds);
        return tree;
      };
      const applied = check();
      const restored = recover({ root, dir }, saved.backup, before);
      assert.deepEqual(sourceTree(restored), before);
      for (let i = 0; i < 2; i++) {
        cli(root, current, "generate");
        assert.deepEqual(check(), applied);
      }
      if (go)
        run(root, "go", "test", "-run", "^TestPreservedReview$", "-count=1", "./internal/modules/order");
      else {
        const { assertCanAccessOrder: allows } = require(
          path.join(root, "src/modules/order/policies/order.policy.js"),
        );
        assert.equal(allows({}, {}), false);
        assert.equal(allows({ reviewer: true }, {}), true);
      }
      const snapshot = await request("/project");
      assert.equal(snapshot.revision, saved.revision);
      assert.equal((await request("/source/history")).items.length, 1);
      t.diagnostic(
        runtime +
          " · " +
          edited.length +
          " authored files preserved · " +
          priorIds.length +
          " operation IDs · " +
          plan.files.length +
          " changed files restored in a copy · 2 regenerations",
      );
    },
  );
}
