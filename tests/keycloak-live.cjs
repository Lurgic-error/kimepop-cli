// This gate never takes a realm, account, credential or deployment URL from
// the caller. The issuer and both services are temporary loopback fixtures.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: pause } = require("node:timers/promises");
const { execFileSync } = require("node:child_process");
const enterprise = require("./fixtures/enterprise-oidc.cjs");
const { generate } = require("./fixtures/workflow-service.cjs");

async function exercise(t, projects, action) {
  const running = [], operations = [];
  try {
    for (const { root, design, env, mtls } of projects) {
      const stateDir = fs.mkdtempSync(path.join(path.dirname(root), "private-"));
      const server = require("../gui/operation-runtime").runtime(
        { root, stateDir, env: () => env }, () => {}, () => {},
      );
      running.push(server);
      await server.start(design, "private", AbortSignal.timeout(90000), []);
      const status = async (token, method = "GET") => new Promise((resolve, reject) => {
        const body = method === "POST" ? JSON.stringify(mtls ? { name: "Claim" } : { quantity: 1, cost: "2.00" }) : undefined;
        const headers = { "content-type": "application/json", ...(token && { authorization: "Bearer " + token }) };
        const request = (mtls ? require("node:https") : require("node:http")).request(
          server.origin() + "/api/v1/claims", { ...mtls, agent: false, method, headers }, response => {
            const parts = [];
            response.on("data", part => parts.push(part));
            response.on("end", () => {
              const raw = Buffer.concat(parts).toString("utf8");
              if ((token && raw.includes(token)) || raw.includes(env.KIMEPOP_OIDC_CLIENT_SECRET)) {
                return reject(Error("An API reply exposed private data."));
              }
              if (response.statusCode === 200 && method === "GET") {
                try {
                  if (!Array.isArray(JSON.parse(raw).data)) return reject(Error("The API must return its list."));
                } catch {
                  return reject(Error("The API must return a JSON list."));
                }
              }
              resolve(response.statusCode);
            });
          },
        );
        request.on("error", () => reject(Error("A private API request failed.")));
        request.setTimeout(9000, () => request.destroy());
        request.end(body);
      });
      operations.push(status);
      t.diagnostic("Started generated " + design.runtime + " service with SQLite" + (mtls ? " and mutual TLS." : "."));
    }
    const check = async (token, expected, method) => {
      const statuses = [];
      for (const request of operations) statuses.push(await request(token, method));
      assert.deepEqual(statuses, projects.map(() => expected), (method || "GET") + " status in Go and Node.js.");
    };
    await action(check);
  } finally {
    for (const server of running.reverse()) await server.stop();
  }
}

test("Go and Node.js enforce a private Keycloak realm's scoped operations and withdrawal", {
  skip: process.env.KP_KEYCLOAK_LIVE !== "1",
  timeout: 480000,
}, async t => {
  assert.ok(process.env.KIMEPOP_GUI_TEST_GO, "Use a local enterprise generator.");
  const { compile, localDocker } = require("../integrations/keycloak/build.cjs");
  // Never allow a provider credential or realm import to follow a remote
  // context, including when a local host variable is also present.
  assert.throws(() => localDocker({ DOCKER_HOST: "tcp://invalid.example:1" }), /local Docker socket/);
  assert.throws(() => localDocker({
    DOCKER_HOST: "unix:///unused", DOCKER_CONTEXT: "another-context",
  }), /local Docker socket/);
  const moduleBytes = compile();
  assert.ok(moduleBytes.length > 0 && moduleBytes.equals(compile()), "Offline builds must be repeatable.");
  const go = await enterprise(t, "sqlite", undefined, (...args) =>
    require("./fixtures/keycloak.cjs")(...args, moduleBytes));
  assert.equal(go.idp.family, "keycloak", "This gate requires the real isolated realm.");
  const node = await generate(t, "node");
  delete node.env.JWT_SECRET;
  execFileSync(process.execPath, ["src/db.js", "migrate"], { cwd: node.root, env: node.env, stdio: "pipe" });
  Object.assign(node.env, go.idp.nodeEnv, { NODE_EXTRA_CA_CERTS: go.profileEnv.KIMEPOP_OIDC_CA_FILE });
  assert.ok(go.profileEnv.KIMEPOP_OIDC_CLIENT_ID !== node.env.KIMEPOP_OIDC_CLIENT_ID);
  assert.ok(go.profileEnv.KIMEPOP_OIDC_CLIENT_SECRET !== node.env.KIMEPOP_OIDC_CLIENT_SECRET);
  await exercise(t, [{ ...go, env: { ...go.env, ...go.profileEnv } }, node], async check => {
    const { access_token: access } = await go.idp.issue();
    const { access_token: peer } = await go.idp.issue(true);
    assert.ok(access && peer && access !== peer);
    const status = await go.idp.status(access);
    assert.equal(status.active, true);
    assert.equal(status.sub === go.profileEnv.SERVICE_SUBJECTS, true, "A pinned service subject is required.");
    assert.equal(status.aud === go.profileEnv.JWT_AUDIENCE, true, "A single API audience is required.");
    assert.equal(status.principalType, "service");
    assert.equal(status.tenantId, "east");
    assert.equal(status.purpose, "claims");
    assert.ok(status.scope.split(" ").includes("claim:read"));
    await check(undefined, 401);
    await check(peer, 401);
    await check(access, 200);
    await check(access, 403, "POST");
    await go.idp.revoke(access);
    assert.equal((await go.idp.status(access)).active, false);
    await check(access, 401);
    await check((await go.idp.issue()).access_token, 200);
    t.diagnostic("Both services enforced anonymous 401, unlisted subject 401, read 200, write 403, revoked 401 and fresh 200.");
    for (const [name, project] of [["stock", node], ["node", node], ["go", go]]) {
      const signedIn = await go.idp.signIn(project.root, name);
      const current = await go.idp.status(signedIn);
      assert.ok(current.active && current.principalType === "human");
      if (name === "stock") {
        assert.equal(current.amr, undefined, "The standard mapper supplied no current methods.");
        await check(signedIn, 401);
        t.diagnostic("Both APIs refused a signed MFA token without live confirmation from the stock client.");
      } else {
        assert.ok(current.amr.includes("mfa") && current.amr.includes("pwd"));
        await check(signedIn, 200);
        await check(signedIn, 403, "POST");
      }
      if (name === "go") {
        // The same signed token is still current when only its second
        // authentication method grows too old at the issuing session.
        assert.ok(Number.isSafeInteger(current.iat) && current.exp > current.iat + 60);
        await pause(Math.max(0, current.iat * 1000 + 47500 - Date.now()));
        const older = await go.idp.status(signedIn);
        assert.ok(older.active && older.exp * 1000 > Date.now() && older.jti === current.jti);
        assert.ok(older.amr.includes("pwd") && !older.amr.includes("mfa"));
        await check(signedIn, 401);
        t.diagnostic("Both APIs refused an active token after the second factor aged out at the issuer.");
      }
      await go.idp.signOut(signedIn, name);
      assert.equal((await go.idp.status(signedIn)).active, false);
      await check(signedIn, 401);
      if (name !== "stock") t.diagnostic(name + " browser sign-in used a password, OTP and single-use callback. Both APIs read 200, write 403 and revoked 401.");
    }
  });
});
