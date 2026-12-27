const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawn, spawnSync } = require("node:child_process");
const { createInterface } = require("node:readline");
const fixture = require("./fixtures/node-tenant-operation.cjs");
const cli = require.resolve("../bin/cli");

test("tenant-operation help covers trusted Node deployments and Go enterprise", () => {
  const text = spawnSync(process.execPath, [cli, "tenant-operation", "--help"], { encoding: "utf8" }).stdout;
  assert.ok(text.includes("Node.js") && text.includes("Go enterprise"));
});

test(
  "Node CLI reviews locally, applies only its current ID and shares each GUI operation receipt",
  {
    timeout: 180000,
  },
  async (t) => {
    const f = await fixture(t);
    async function command(site, args, confirm, expected = 0) {
      const child = spawn(process.execPath, [cli, "tenant-operation", ...args], {
        cwd: site.root,
        env: f.env,
        stdio: "pipe",
        timeout: 60000,
      });
      const exit = new Promise((resolve, reject) => {
        child.on("error", reject);
        child.on("close", resolve);
      });
      let text = "";
      child.stderr.on("data", (bytes) => {
        text += bytes;
      });
      const results = [];
      for await (const line of createInterface({ input: child.stdout })) {
        f.publicOnly(line);
        const result = JSON.parse(line);
        assert.equal(result.approval, undefined);
        results.push(result);
        if (results.length === 1 && confirm) child.stdin.end(confirm(result) + "\n");
      }
      const code = await exit;
      f.publicOnly(text);
      assert.equal(code, expected, "Unexpected CLI exit for " + args[0]);
      return results;
    }

    async function approve(site, operation) {
      const [draft] = await command(site, ["review"]);
      assert.equal(draft.action, operation);
      assert.equal(draft.runtime, "node");
      assert.equal(draft.records, 1);
      const [, rejection] = await command(site, ["apply"], () => draft.id, 1);
      assert.equal(rejection.status, "cancelled");
      await command(site, ["apply", draft.id], null, 1);
      assert.equal(await f.count(site.destination || site.db), 0);
      const [plan, receipt] = await command(site, ["apply"], (review) => review.id);
      assert.equal(receipt.id, plan.id);
      assert.equal(receipt.status, "complete");
      assert.equal(receipt.sha256, f.digest(f.archive));
      assert.deepEqual(await site.call("status", { id: plan.id }), receipt);
      assert.deepEqual((await command(site, ["status", plan.id]))[0], receipt);
      await command(site, ["apply"], null, 1);
      assert.equal(await f.count(site.destination || site.db), 1);
    }
    await approve(f.source, "tenant-export");
    const incoming = await f.receiver();
    await approve(incoming, "tenant-import");
    assert.deepEqual(await f.rows(incoming.destination), await f.rows(f.source.db));
    assert.deepEqual(await f.rows(incoming.db), []);
  },
);
