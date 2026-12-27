const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fixture = require("./fixtures/node-tenant-operation.cjs");

for (const postgres of [false, true]) {
  const driver = postgres ? "PostgreSQL" : "SQLite";
  test(
    "Node " + driver + " transfers a reviewed tenant to an offline copy on another host",
    {
      skip: postgres && !process.env.KP_PRIVATE_PG_BIN,
      timeout: 160000,
    },
    async (t) => {
      const f = await fixture(t, { postgres });
      const { source, archive, publicOnly, count, rows, digest } = f;
      const initial = await rows(source.db);
      const plan = await source.review();
      publicOnly(plan);
      assert.equal(plan.runtime, "node");
      assert.equal(plan.action, "tenant-export");
      assert.equal(plan.rows, 2);
      assert.equal(plan.records, 1);
      assert.equal(plan.audits, 1);
      assert.equal(await count(source.db), 0);
      assert.ok(!fs.existsSync(archive));
      const saved = await source.commit(plan.id);
      publicOnly(saved);
      assert.equal(saved.status, "complete");
      assert.equal(saved.sha256, digest(archive));
      assert.equal(fs.statSync(archive).mode & 0o777, 0o600);
      publicOnly(fs.readFileSync(archive).toString("utf8"));
      assert.equal(await count(source.db), 1);
      assert.deepEqual(await rows(source.db), initial);
      await assert.rejects(source.commit(plan.id));
      assert.deepEqual(await source.call("status", { id: plan.id }), saved);

      const receiver = await f.receiver();
      assert.notEqual(source.info.id, receiver.info.id);
      const copy = receiver.destination;
      const active = await rows(receiver.db);
      const preview = await receiver.review();
      publicOnly(preview);
      assert.equal(preview.action, "tenant-import");
      assert.equal(preview.sha256, saved.sha256);
      assert.equal(preview.records, 1);
      assert.equal(preview.audits, 1);
      assert.deepEqual(await rows(copy), []);
      const restored = await receiver.commit(preview.id);
      publicOnly(restored);
      assert.equal(restored.status, "complete");
      assert.equal(restored.sha256, saved.sha256);
      assert.equal(await count(copy), 1);
      assert.equal(await count(receiver.db), 0);
      assert.deepEqual(await rows(copy), initial);
      assert.deepEqual(await rows(receiver.db), active);
      assert.deepEqual(await rows(source.db), initial);
      assert.deepEqual(await receiver.call("status", { id: preview.id }), restored);
      await assert.rejects(receiver.commit(preview.id));
      await assert.rejects(receiver.review());
      assert.equal(await count(copy), 1);
      f.run(receiver.root, ["migrate", "verify"], { DATABASE_URL: copy });
    },
  );
}
