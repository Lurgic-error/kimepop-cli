// One physical project folder and connection must own both sides of restore.
// Never use a switch of project identity to make an older backup eligible.
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");

module.exports = async function snapshot(dir, host, v1) {
  const root = path.join(dir, "rehearsal", "journal");
  const directory = path.join(process.env.KIMEPOP_GUI_HOME, createHash("sha256").update(root).digest("hex"));
  async function operation(version, input, expected) {
    fs.cpSync(version, root, { recursive: true });
    const session = host(root);
    try {
      const call = (action, data = {}) => session.console.handle("database", { action, ...data });
      const before = await call("read");
      const plan = await call("prepare", { revision: before.revision, ...input });
      if (expected) assert.deepEqual(plan.versionCheck, expected);
      assert.equal((await call("read")).history.length, before.history.length, "A review must not write history");
      const receipt = await call("commit", { revision: before.revision, id: plan.id, confirmed: true });
      assert.equal(receipt.status, "complete");
      assert.equal((await call("read")).active, before.active);
      assert.equal((await call("status", { id: plan.id })).id, receipt.id);
      return receipt;
    } finally {
      await session.console.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
  const initial = await operation(v1, { operation: "backup" });
  return async (v3) => {
    const restored = await operation(
      v3,
      {
        operation: "restore",
        backup: initial.id,
        target: "recovery",
      },
      { state: "behind", source: "changed", snapshot: 1, project: 3 },
    );
    const copy = path.join(directory, restored.id + ".db");
    assert.ok(fs.lstatSync(copy).isFile());
    assert.ok(createHash("sha256").update(fs.readFileSync(copy)).digest("hex") === initial.sha256);
    return copy;
  };
};
