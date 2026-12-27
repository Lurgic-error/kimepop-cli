// Use an independent checkout to ensure pre-context services can retain their
// approved access policy, but cannot opt in to new rules without an upgrade.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { testEnvironment } = require("../../scripts/verify-gui.cjs");
const { sample } = require("../fixtures/workflow-service.cjs");
const iam = require("../../commands/upgradeIam");
const protection = require("../../utils/reviewProtection");
const priorCLI = process.env.KP_PRIOR_NODE_CLI;

test("real pre-context service retains its exact OIDC helper pair on an operator upgrade", {
  skip: !priorCLI,
  timeout: 180000,
}, async (t) => {
  const stage = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-profile-upgrade-")));
  t.after(() => fs.rmSync(stage, { recursive: true, force: true }));
  const env = testEnvironment(process.env, stage);
  const { plan, commands } = await import("../../gui/web/design.mjs");
  const design = await sample("node");
  design.modules[0].statuses = [];
  design.modules[0].behavior = { recordScope: "creator" };
  const root = path.join(stage, design.name);
  const run = (cli, cwd, args) => execFileSync(process.execPath, [cli, ...args], {
    cwd, env, stdio: "pipe", timeout: 60000,
  });
  assert.notEqual(fs.realpathSync(priorCLI), fs.realpathSync(require.resolve("../../bin/cli")));
  for (const [index, argv] of commands(plan(design)).entries())
    run(priorCLI, index ? root : stage, argv);
  const core = path.join(root, "src/core");
  assert.equal(fs.existsSync(path.join(core, "db/contextPolicy.js")), false);
  iam.apply(root, iam.plan(root));
  assert.equal(protection.installedRecordScope(core), true);
  assert.equal(protection.installedContextPolicy(core), false);
  assert.equal(iam.ready(root, true), true, "retain the original record authority");
  for (const name of ["db/recordScope.js", "utils/controllerCallback.js"]) {
    const file = path.join(core, name);
    const stock = fs.readFileSync(file);
    fs.appendFileSync(file, "\n// Private change requiring a review.\n");
    assert.equal(iam.ready(root, true), false);
    fs.writeFileSync(file, stock);
  }
  const policy = path.join(root, "src/modules/claim/policies/claim.policy.js");
  fs.appendFileSync(policy, "\n// Keep this authored decision.\n");
  const original = fs.readFileSync(policy);
  const current = require.resolve("../../bin/cli");
  run(current, root, ["upgrade", "--allow-dirty"]);
  assert.deepEqual(fs.readFileSync(policy), original);
  assert.equal(protection.installedContextPolicy(core), true);
  assert.equal(iam.ready(root, true), true);
});
