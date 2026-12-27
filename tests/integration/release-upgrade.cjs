const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { edition, sourceTree, releases, recover } = require("./version-fixture.cjs");
const version = (root) =>
  JSON.parse(fs.readFileSync(path.join(root, ".kimepop", "state.json"))).kimepopVersion;

for (const tag of Object.keys(releases)) {
  test(
    tag + " actual MongoDB release opens, upgrades, keeps authored code and recovers from GUI backup",
    {
      timeout: 240000,
    },
    async (t) => {
      const app = await edition(t, tag);
      const { root, before, request } = app;
      const original = await app.open();
      const { revision, design } = original;
      assert.equal(version(root), tag.slice(1));
      assert.equal(design.runtime, "node");
      assert.equal(design.nodeDatabase, "mongodb");
      assert.deepEqual(design.modules.map((m) => m.name).sort(), ["ticket", "ticket/remark"]);
      const data = { task: "upgrade", revision, design };
      const plan = await request("/review", data);
      assert.ok(plan.files.length > 0);
      assert.equal(plan.recoverable, undefined);
      assert.equal((await request("/apply/status", { id: plan.id })).state, "ready");
      assert.deepEqual(sourceTree(root), before);
      const additional = path.join(root, "src/local/late.js");
      fs.writeFileSync(additional, "module.exports = 17;\n");
      const late = sourceTree(root);
      await request("/apply", { id: plan.id }, 422);
      assert.equal((await request("/apply/status", { id: plan.id })).state, "rejected");
      assert.deepEqual(sourceTree(root), late);
      fs.unlinkSync(additional);
      const next = await request("/review", data);
      const applied = await request("/apply", { id: next.id });
      assert.equal(applied.state, "saved");
      assert.notEqual(applied.revision, revision);
      assert.equal(version(root), require("../../package.json").version);
      assert.equal((await request("/apply/status", { id: next.id })).state, "saved");
      assert.equal(applied.backup, ".kimepop/.gui-backups/" + next.id);
      app.verifyAuthored();
      const saved = sourceTree(root);
      const actual = [...new Set([...Object.keys(before), ...Object.keys(saved)])]
        .filter((rel) => String(before[rel]) !== String(saved[rel]))
        .sort();
      assert.deepEqual(actual, next.files.map((f) => f.path).sort());
      const fresh = await request("/project");
      await request("/review", { task: "restore-source", revision: fresh.revision, receipt: next.id }, 422);
      const recovery = recover(app, applied.backup, before);
      assert.equal(version(recovery), tag.slice(1));
      const earlier = await app.open(recovery);
      assert.deepEqual(earlier.design, design);
      assert.equal(earlier.revision, revision);
      for (let i = 0; i < 2; i++) {
        app.run(root, app.current, "generate");
        app.verifyAuthored();
      }
      const current = await app.open();
      assert.equal(current.revision, applied.revision);
      assert.deepEqual(
        (await request("/review", { task: "upgrade", revision: current.revision, design: current.design }))
          .files,
        [],
      );
      t.diagnostic(tag + " · " + actual.length + " reviewed files recovered exactly · 2 regenerations");
    },
  );
}
