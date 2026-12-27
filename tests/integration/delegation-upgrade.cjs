// Recreate the last stock session-bound issuer without storing an extra copy of
// its security-sensitive source or touching an operator's project.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const fixture = require("./account-fixture.cjs");
const settings = require("../../gui/settings");
const upgrade = require("../../commands/upgradeIam");

test("an existing Node account policy survives the reviewed delegation upgrade, authored files stay intact", async (t) => {
  const before = process.env;
  process.env = { ...before, KP_ACCOUNT_SQL: "sqlite" };
  t.after(() => {
    process.env = before;
  });
  const { dir, root, cli, seed, email, password, local: load } = await fixture(t);
  const stateDir = path.join(dir, "state");
  const policy = JSON.parse(process.env.KIMEPOP_ACCOUNT_POLICY);
  delete process.env.KIMEPOP_ACCOUNT_POLICY;
  const canonical = fs.realpathSync(root);
  const readSource = () => require("../../gui/project").describeSource(canonical);
  const local = settings({ root: canonical, stateDir, read: readSource });
  fs.mkdirSync(stateDir, { recursive: true });
  settings.writeJSON(path.join(stateDir, "settings.json"), { values: {}, profiles: [], active: "", policy });
  const folder = path.join(root, "src/modules/auth/account-policy");
  const read = (file) => fs.readFileSync(path.join(folder, file), "utf8");
  const write = (file, contents) => fs.writeFileSync(path.join(folder, file), contents);
  const registry = path.join(root, "src/modules/roles/_generated/permissions.registry.js");
  const fresh = fs.readFileSync(registry, "utf8");
  write(
    "config.js",
    read("config.js")
      .replace(', "temporaryRoles", "reviewDays"', "")
      .replace("(k) =>\n      !Object.hasOwn", "(k) => !Object.hasOwn")
      .replace('  require("./assignments").resolveRoles(settings);\n', ""),
  );
  write(
    "routes.js",
    read("routes.js")
      .replace(/const \{ grantOperations \}.*\nconst \{ assign \}.*\n/, "")
      .replace(/        else if \(Object.hasOwn\(grantOperations.*\n.*\n/, "")
      .replace(/  if \(Object.keys\(policy.temporaryRoles[\s\S]*?\n  \}\n/, ""),
  );
  write(
    "store.js",
    read("store.js")
      .replace(/const \{ hasPermission \}.*\nconst \{ assignmentService \}.*\n/, "")
      .replace("event, actor = userId, newValue, reason", "event")
      .replace(/      actor: actor.*\n.*\n.*\n/, "      actor: userId ? { userId } : null,\n")
      .replace(/const assignments = assignmentService\(policy, \{[\s\S]*?\n\}\);\n/, "")
      .replaceAll("assignments.effective(tx, user, state)", "permissions(tx, user)")
      .replace(/  assign: .*\n/, ""),
  );
  fs.unlinkSync(path.join(folder, "assignments.js"));
  cli(root, "generate");
  const prior = fs.readFileSync(registry, "utf8");
  assert.notEqual(prior, fresh);
  assert.equal(upgrade.ready(root), false);
  assert.ok(upgrade.plan(root).length >= 4);
  const state = local.snapshot();
  assert.equal(state.policy.enabled, true);
  assert.equal(state.policy.sessionLimit, policy.sessionLimit);
  assert.equal(state.temporaryPermissions, undefined);
  assert.ok(!JSON.stringify(state).includes(policy.mfaKey));
  process.env.KIMEPOP_ACCOUNT_POLICY = local.env().KIMEPOP_ACCOUNT_POLICY;
  await seed();
  delete process.env.KIMEPOP_ACCOUNT_POLICY;
  const old = read("routes.js");
  write("routes.js", old + "// Owner guard\n");
  assert.throws(() => upgrade.plan(root), /authored/);
  assert.throws(() => local.snapshot(), /original IAM/);
  assert.ok(read("routes.js").includes("Owner guard"));
  write("routes.js", old);
  fs.writeFileSync(registry, prior + "// Owner policy\n");
  assert.throws(() => upgrade.plan(root), /permissions.registry/);
  assert.equal(fs.readFileSync(registry, "utf8"), prior + "// Owner policy\n");
  fs.writeFileSync(registry, prior);
  write("operator.md", "Local instructions\n");
  cli(root, "upgrade-iam", "--dry-run");
  assert.equal(fs.readFileSync(registry, "utf8"), prior);
  assert.equal(read("routes.js"), old);
  cli(root, "upgrade-iam");
  assert.equal(upgrade.ready(root), true);
  assert.equal(fs.readFileSync(registry, "utf8"), fresh);
  assert.equal(read("operator.md"), "Local instructions\n");
  assert.equal(local.snapshot().policy.sessionLimit, policy.sessionLimit);
  assert.equal(local.snapshot().temporaryPermissions.includes("ticket:read"), true);
  assert.ok(local.env().KIMEPOP_ACCOUNT_POLICY === JSON.stringify(policy));
  cli(root, "doctor");
  cli(root, "generate");
  assert.equal(fs.readFileSync(registry, "utf8"), fresh);
  assert.equal(read("operator.md"), "Local instructions\n");
  // Verify the previous issuer's administrator can still sign in after
  // regeneration. No role was silently added or enabled by the source upgrade.
  process.env.KIMEPOP_ACCOUNT_POLICY = local.env().KIMEPOP_ACCOUNT_POLICY;
  const storage = load("./src/db");
  await storage.connectDatabase();
  try {
    const service = require("supertest")(load("./src/app").createApp());
    const login = await service.post("/api/v1/auth/login").send({ email, password });
    assert.equal(login.status, 200);
    const absent = await service
      .post("/api/v1/auth/review-access")
      .set("Authorization", "Bearer " + login.body.data.accessToken)
      .send({ userId: login.body.data.user.userId });
    assert.equal(absent.status, 404);
  } finally {
    await storage.disconnectDatabase();
  }
});
