const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { createInterface } = require("node:readline");
const fixture = require("./fixtures/tenant-operation.cjs");
const go = process.env.KIMEPOP_GUI_TEST_GO;
const cli = require.resolve("../bin/cli");

async function invoke(p, launcher, args, confirm, ok = true) {
  const child = spawn(
    launcher === "go" ? go : process.execPath,
    [...(launcher === "go" ? [] : [cli]), "tenant-operation", ...args],
    { cwd: p.root, env: { ...p.env, KIMEPOP_NODE_CLI: cli }, timeout: 60000 },
  );
  const exit = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  let diagnostic = "";
  child.stderr.on("data", (chunk) => (diagnostic += chunk));
  const results = [];
  try {
    for await (const line of createInterface({ input: child.stdout })) {
      p.publicOnly(line);
      const result = JSON.parse(line);
      results.push(result);
      assert.equal(result.approval, undefined);
      if (confirm && results.length === 1) child.stdin.end(confirm(result) + "\n");
    }
  } finally {
    child.stdin.end();
  }
  const status = await exit;
  p.publicOnly(diagnostic);
  assert.equal(status, ok ? 0 : 1, launcher + " " + args[0] + " exit");
  return results;
}

for (const launcher of ["node", "go"]) {
  test(
    launcher + " tenant-operation confirms one export and shares the GUI receipt",
    { skip: !go, timeout: 150000 },
    async (t) => {
      const p = await fixture(t);
      const [preview] = await invoke(p, launcher, ["review"]);
      assert.equal(preview.records, 1);
      assert.equal(preview.action, "tenant-export");
      assert.equal(p.transfers(), 0);
      const [, cancel] = await invoke(p, launcher, ["apply"], () => preview.id, false);
      assert.equal(cancel.status, "cancelled");
      await invoke(p, launcher, ["apply", preview.id], null, false);
      await invoke(p, launcher, ["status", "unknown"], null, false);
      assert.equal(p.transfers(), 0);
      const [plan, receipt] = await invoke(p, launcher, ["apply"], (plan) => plan.id);
      assert.equal(receipt.id, plan.id);
      assert.equal(receipt.status, "complete");
      assert.equal(receipt.sha256, p.digest(p.archive));
      assert.deepEqual(await p.call("status", { id: plan.id }), receipt);
      const [checked] = await invoke(p, launcher === "go" ? "node" : "go", ["status", plan.id]);
      assert.deepEqual(checked, receipt);
      await invoke(p, launcher, ["apply"], () => plan.id, false);
      assert.equal(p.transfers(), 1);
    },
  );
}
test(
  "tenant-operation rejects a changed profile before applying and imports only into the named copy",
  { skip: !go, timeout: 120000 },
  async (t) => {
    const p = await fixture(t);
    const profile = p.prepareImport();
    await invoke(
      p,
      "node",
      ["apply"],
      (plan) => {
        p.setProfile({ ...profile, purpose: "other" });
        return plan.id;
      },
      false,
    );
    assert.equal(p.imported(), 0);
    p.setProfile(profile);
    const [, result] = await invoke(p, "go", ["apply"], (plan) => plan.id);
    assert.equal(result.action, "tenant-import");
    p.verifyCopy();
  },
);
test(
  "tenant-operation provisions only the reviewed PostgreSQL tenant role and schema",
  { skip: !go || !process.env.KP_PRIVATE_PG_BIN, timeout: 120000 },
  async (t) => {
    const p = await fixture(t, { postgres: true });
    await p.prepareProvision();
    const [plan, receipt] = await invoke(p, "node", ["apply"], (plan) => plan.id);
    assert.equal(plan.schema, "offline_north");
    assert.equal(receipt.action, "tenant-provision");
    await p.verifyProvision();
  },
);
