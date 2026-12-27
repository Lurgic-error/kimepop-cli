const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path");
const setup = require("./workspace-fixture.cjs");

for (const runtime of ["node", "go"])
  test(
    runtime + " regenerates only named services, preserving authored work and independent source reviews",
    {
      skip: runtime === "go" && !process.env.KIMEPOP_GUI_TEST_GO,
      timeout: 180000,
    },
    async (t) => {
      const { root, read, review, apply, request } = await setup(t, runtime);
      const go = runtime === "go";
      const project = path.join(root, "services", "catalog");
      const spec = path.join(
        project,
        go ? "internal/modules/product/product.spec.json" : "src/modules/product/product.spec.js",
      );
      const custom = path.join(
        project,
        go ? "internal/modules/product/hooks.go" : "src/modules/product/use-cases/createProduct.js",
      );
      fs.appendFileSync(custom, "\n// Maintain this authored business rule.\n");
      const authored = fs.readFileSync(custom);
      const raw = fs.readFileSync(spec, "utf8");
      const next = raw.replace(/"fields":\s*\{/, '"fields": {\n    "remarks": { "type": "string" },');
      assert.notEqual(next, raw);
      fs.writeFileSync(spec, next);
      const view = await read();
      const { session } = await request("/service", { revision: view.revision, name: "catalog" });
      const prior = await request("/project", {}, 200, session);
      const first = await request(
        "/review",
        { task: "generate", revision: prior.revision, design: prior.design },
        200,
        session,
      );
      const pick = (selection) => ({ operation: "regenerate", selection });
      for (const s of [[], ["absent"], ["catalog", "catalog"], ["../vendor"]])
        await review(view, pick(s), 422);
      await review(view, { ...pick(["catalog"]), args: ["--force"] }, 422);
      const plan = await review(view, pick(["catalog"]));
      assert.ok(plan.files.length > 0);
      assert.deepEqual(plan.regenerate, ["catalog"]);
      assert.ok(plan.files.every((f) => f.path.startsWith("services/catalog/")));
      assert.ok(plan.files.some((f) => f.diff?.includes("remarks")));
      assert.equal((await read()).revision, view.revision);
      assert.equal((await request("/apply/status", { id: first.id }, 200, session)).state, "ready");
      const vendor = path.join(root, "services", "vendors", "notes.md");
      fs.writeFileSync(vendor, "Operator changed the checkout after review\n");
      await apply(plan, 422);
      assert.equal(fs.readFileSync(spec, "utf8"), next);
      const refreshed = await read();
      const all = await review(refreshed, pick(["catalog", "vendors"]));
      assert.equal(all.regenerate.length, 2);
      const result = await apply(all);
      assert.ok(result.backup);
      assert.notEqual(result.revision, refreshed.revision);
      assert.equal((await request("/apply/status", { id: all.id })).state, "saved");
      assert.deepEqual(fs.readFileSync(custom), authored);
      assert.equal(fs.readFileSync(spec, "utf8"), next);
      assert.equal(fs.readFileSync(vendor, "utf8"), "Operator changed the checkout after review\n");
      assert.deepEqual((await review(await read(), pick(["catalog", "vendors"]))).files, []);
    },
  );

test(
  "a failed second service write restores the first service, then a new review converges twice",
  { skip: !process.env.KIMEPOP_GUI_TEST_GO, timeout: 420000 },
  async (t) => {
    const { root, read, review, apply, request } = await setup(t);
    const members = ["catalog", "vendors"];
    const hook = path.join(root, "services/catalog/internal/modules/product/hooks.go");
    fs.appendFileSync(hook, "\n// Customer extension\n");
    fs.chmodSync(hook, 0o640);
    const original = fs.readFileSync(hook);
    for (const [member, name] of [
      ["catalog", "product"],
      ["vendors", "supplier"],
    ]) {
      const spec = path.join(root, "services", member, "internal/modules", name, name + ".spec.json");
      const input = JSON.parse(fs.readFileSync(spec));
      input.fields.remarks = { type: "string" };
      fs.writeFileSync(spec, JSON.stringify(input, null, 2) + "\n");
    }
    const plan = { operation: "regenerate", selection: members };
    const before = await read();
    const batch = await review(before, plan);
    assert.ok(members.every((n) => batch.files.some((f) => f.path.startsWith("services/" + n + "/"))));
    // The host resolves the selected folder before publishing. A temporary
    // directory can be an alias, such as /var on macOS.
    const services = path.join(fs.realpathSync(root), "services");
    const publish = fs.linkSync;
    let first,
      interrupted = false;
    const failure = t.mock.method(fs, "linkSync", function (src, dest) {
      if (dest.startsWith(services + path.sep)) {
        const name = path.relative(services, dest).split(path.sep)[0];
        if (!first) first = name;
        if (first !== name) {
          interrupted = true;
          throw new Error("publication interrupted");
        }
      }
      return publish(src, dest);
    });
    try {
      await apply(batch, 422);
    } finally {
      failure.mock.restore();
    }
    assert.ok(interrupted);
    assert.equal((await read()).revision, before.revision);
    assert.ok(fs.existsSync(path.join(root, ".kimepop/.gui-backups", batch.id, "added.json")));
    const receipt = await request("/apply/status", { id: batch.id });
    assert.equal(receipt.state, "rejected");
    const update = await apply(await review(await read(), plan));
    assert.notEqual(update.revision, before.revision);
    for (let i = 0; i < 2; i++) assert.deepEqual((await review(await read(), plan)).files, []);
    assert.equal(fs.statSync(hook).mode & 0o777, 0o640);
    assert.deepEqual(fs.readFileSync(hook), original);
  },
);
