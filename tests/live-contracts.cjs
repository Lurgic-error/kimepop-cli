// Exercise the evidence runner with disposable test programs. Real databases
// are exercised separately by scripts/verify-gui-live.sh --contracts.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

test("contract verification records all results, refuses skips and keeps child diagnostics private", (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-contract-results-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.copyFileSync(require.resolve("../scripts/gui-live/contracts.cjs"), path.join(root, "contracts.cjs"));
  fs.writeFileSync(path.join(root, "env.cjs"), "exports.db = () => ({});\n");
  const marker = "PRIVATE_FIXTURE_DIAGNOSTIC";
  for (const file of [
    "integration/numbering.test.js",
    "integration/number-backfill.test.js",
    "browser/admin.cjs",
    "browser/admin-issuer.cjs",
  ]) {
    const target = path.join(root, "tests", file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const scenario =
      file === "integration/numbering.test.js"
        ? "if (process.env.KP_NUMBER_DB === 'mysql') throw Error(message);"
        : file === "browser/admin.cjs"
          ? "t.skip(message);"
          : "";
    fs.writeFileSync(
      target,
      "const message = " +
        JSON.stringify(marker) +
        ";\nrequire('node:test').test(message, t => {\n  console.error(message);\n  " +
        scenario +
        "\n});\n",
    );
  }
  const result = spawnSync(process.execPath, ["contracts.cjs"], {
    cwd: root,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      R: root,
      E: root,
      KP_LIVE_FIXTURE: "1",
      SystemRoot: process.env.SystemRoot,
    },
    timeout: 30000,
  });
  assert.equal(result.status, 1);
  assert.ok(![result.stderr, result.stdout].some((value) => value.includes(marker)));
  const raw = fs.readFileSync(path.join(root, "contracts.json"), "utf8");
  assert.ok(!raw.includes(marker) && !raw.includes(root));
  const results = JSON.parse(raw);
  assert.deepEqual(
    results.map((x) => x.passed),
    [false, true, true, true, false, true],
  );
  assert.equal(results[0].reason, "failed");
  assert.match(results[0].location, /^integration\/numbering\.test\.js:\d+:\d+$/);
  assert.equal(results[4].reason, "skipped");
  assert.match(result.stdout, /admin-issuer\.cjs mongodb passed/);
});
