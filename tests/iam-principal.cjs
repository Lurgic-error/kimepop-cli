const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const jwt = require("jsonwebtoken");
const upgrade = require("../commands/upgradeIam");
const { signAccessToken, verifyAccessToken } = require("../templates/core/iam/tokens");
const { service } = require("./fixtures/workflow-service.cjs");

test("the local issuer refuses actor snapshots a verifier cannot use", () => {
  const options = { secret: randomBytes(48) };
  for (const userId of [" ", 1, {}]) assert.throws(() => signAccessToken({ userId }, options), /userId/);
  for (const permissions of ["claim:read", [null, "claim:read"]])
    assert.throws(() => signAccessToken({ userId: "reader", permissions }, options), /permissions/);
  const claims = verifyAccessToken(signAccessToken({ userId: "reader" }, options), options);
  assert.equal(claims.userId, "reader");
  assert.deepEqual(claims.permissions, []);
});

// Use a disposable service's own fixture issuer. Only HTTP status codes reach
// assertions, so a failing run never records tokens, signing keys or records.
async function checkAccess(server, env) {
  const read = async (claims) => {
    const token = jwt.sign(claims, env.JWT_SECRET, { expiresIn: "2m" });
    const response = await fetch(server.origin() + "/api/v1/claims", {
      redirect: "error",
      headers: { authorization: "Bearer " + token },
    });
    await response.body.cancel();
    return response.status;
  };
  const permissions = ["claim:read"];
  assert.equal(await read({ userId: "reader", permissions }), 200);
  assert.equal(await read({ sub: "external-reader", permissions }), 200);
  assert.equal(await read({ sub: "external-reader", userId: "reader", permissions }), 200);
  assert.equal(await read({ userId: "reader" }), 403);
  assert.equal(await read({ sub: "external-reader", permissions: [] }), 403);
  const invalid = {
    absent: { permissions },
    blank: { userId: " ", permissions },
    blankSubject: { sub: " ", permissions },
    wrongType: { userId: [], permissions },
    hiddenSubject: { userId: null, sub: "external-reader", permissions },
    mixedGrants: { userId: "reader", permissions: ["claim:read", null] },
    wrongGrants: { userId: "reader", permissions: "claim:read" },
  };
  const received = {};
  for (const [name, claims] of Object.entries(invalid)) received[name] = await read(claims);
  assert.deepEqual(received, Object.fromEntries(Object.keys(invalid).map((name) => [name, 401])));
}

test("standard Node JWT routes require an identified actor and well-formed grants before authorization", async (t) => {
  const { server, env } = await service(t, "node");
  await checkAccess(server, env);
});

test("reviewed IAM upgrades retain authored files and apply the same actor checks after regeneration", async (t) => {
  const { root, run, design, server, env } = await service(t, "node");
  await server.stop();
  const target = "src/core/iam/tokens.js";
  const file = path.join(root, target);
  const current = fs.readFileSync(file, "utf8");
  const legacy = fs.readFileSync(path.join(__dirname, "fixtures/project-3.2.0", target), "utf8");
  const authored = legacy + "\n// Local identity adapter\n";
  fs.writeFileSync(file, authored);
  assert.throws(() => upgrade.plan(root), /Review your authored src\/core\/iam\/tokens/);
  assert.equal(fs.readFileSync(file, "utf8"), authored);
  fs.writeFileSync(file, legacy);
  assert.match(run("upgrade-iam", "--dry-run").toString(), /src\/core\/iam\/tokens\.js/);
  assert.equal(fs.readFileSync(file, "utf8"), legacy);
  run("upgrade-iam");
  assert.deepEqual(upgrade.plan(root), []);
  run("generate");
  assert.equal(fs.readFileSync(file, "utf8"), current);
  await server.start(design, "upgraded", new AbortController().signal, []);
  await checkAccess(server, env);
});
