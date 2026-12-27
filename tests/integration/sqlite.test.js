const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { execFileSync } = require("node:child_process");

// Set NODE_PATH to the node_modules directory of an installed SQLite scaffold.
const available = ["knex", "mingo", "better-sqlite3"].every(name => {
  try { require.resolve(name); return true; } catch { return false; }
});

test("generated SQLite repository serializes unique writes, hides private values and rolls back nested writes",
  { skip: !available && "Set NODE_PATH to an installed SQLite scaffold's node_modules" }, async t => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "kp-sqlite-"));
    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
    execFileSync(process.execPath, [path.resolve(__dirname, "../../bin/cli.js"), "new", "inventory", "--db", "sqlite"], { cwd });
    const sql = require(path.join(cwd, "inventory/src/core/db/sql"));
    const mongoose = new (require("mongoose").Mongoose)();
    const model = mongoose.model("Product", new mongoose.Schema({
      sku: { type: String, required: true, unique: true },
      privateNote: { type: String, select: false },
      details: { count: Number },
    }));
    await sql.connect({ driver: "sqlite", uri: ":memory:" }, true);
    try {
      const repo = sql.modelFor(model);
      const insert = () => repo.create({ sku: "ABC", privateNote: "internal", details: { count: 3 } });
      const results = await Promise.allSettled([insert(), insert()]);
      assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
      assert.equal(results.find(r => r.status === "rejected").reason.code, 11000);
      const saved = await repo.findOne({ sku: "ABC" }).exec();
      assert.equal(saved.details.count, 3);
      assert.ok(!Object.hasOwn(saved, "privateNote"));
      await assert.rejects(sql.transaction(async () => {
        await repo.create({ sku: "DEF" });
        assert.equal(await repo.countDocuments({}).exec(), 2);
        throw Error("rollback");
      }), /rollback/);
      assert.equal(await repo.countDocuments({}).exec(), 1);
    } finally { await sql.disconnect(); }
  });
