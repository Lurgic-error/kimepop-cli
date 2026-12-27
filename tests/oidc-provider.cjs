// Real generated SQLite services and a disposable HTTPS test issuer. Credentials
// are process-local. Never print a provider reply or an authorization header.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync, execFile } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { generate } = require("./fixtures/workflow-service.cjs");
const { issuer } = require("./fixtures/oidc-issuer.cjs");
const nonce = () => randomBytes(32).toString("base64url");

async function setup(t, adjust) {
  const { root, env, run, design } = await generate(t, "node", adjust);
  const authority = await issuer(t, path.dirname(root));
  delete env.JWT_SECRET;
  Object.assign(env, authority.env);
  execFileSync(process.execPath, ["src/db.js", "migrate"], { cwd: root, env, stdio: "pipe" });
  const stateDir = path.join(path.dirname(root), "runtime");
  fs.mkdirSync(stateDir);
  const server = require("../gui/operation-runtime").runtime(
    { root, stateDir, env: () => env },
    () => {},
    () => {},
  );
  t.after(() => server.stop());
  const start = () => server.start(design, "oidc", new AbortController().signal, []);
  const call = async (token, suffix = "", body) => {
    const response = await fetch(server.origin() + "/api/v1/claims" + suffix, {
      method: body ? "POST" : "GET",
      redirect: "error",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: body && JSON.stringify(body),
    });
    const text = await response.text();
    assert.ok(!text.includes(token) && !text.includes(env.KIMEPOP_OIDC_CLIENT_SECRET));
    const data = JSON.parse(text).data;
    if (response.status >= 400) assert.ok(data == null);
    return { status: response.status, data };
  };
  return {
    root,
    env,
    run,
    server,
    start,
    call,
    ...{ issue: authority.issue, state: authority.state, rotate: authority.rotate },
  };
}

test("external identity dependencies and reviewed upgrades preserve application ownership", async (t) => {
  const { root, run, start, call, issue } = await setup(t);
  const pkg = path.join(root, "package.json");
  const original = JSON.parse(fs.readFileSync(pkg, "utf8"));
  const { oidcDependencies } = require("../templates/core/iam/oidcProfile");
  for (const [key, version] of Object.entries(oidcDependencies))
    assert.equal(original.dependencies[key], version);
  const legacy = structuredClone(original);
  for (const key of Object.keys(oidcDependencies)) delete legacy.dependencies[key];
  delete legacy.overrides["openid-client"];
  legacy.scripts["local-check"] = "node ./review.cjs";
  const previous = JSON.stringify(legacy, null, 2);
  fs.writeFileSync(pkg, previous);
  const provider = path.join(root, "src/core/iam/oidc.js");
  const reviewed = fs.readFileSync(provider, "utf8");
  fs.writeFileSync(provider, reviewed + "\n// Maintainer\n");
  assert.throws(() => run("upgrade-iam", "--dry-run"));
  assert.equal(fs.readFileSync(pkg, "utf8"), previous);
  assert.equal(fs.readFileSync(provider, "utf8"), reviewed + "\n// Maintainer\n");
  fs.unlinkSync(provider);
  fs.unlinkSync(path.join(root, "src/core/iam/oidcProfile.js"));
  assert.match(run("upgrade-iam", "--dry-run").toString(), /src\/core\/iam\/oidc\.js/);
  assert.equal(fs.readFileSync(pkg, "utf8"), previous);
  assert.equal(fs.existsSync(provider), false);
  run("upgrade-iam");
  run("generate");
  run("doctor");
  const updated = JSON.parse(fs.readFileSync(pkg, "utf8"));
  assert.equal(updated.scripts["local-check"], legacy.scripts["local-check"]);
  assert.equal(fs.readFileSync(provider, "utf8"), reviewed);
  for (const [name, v] of Object.entries(oidcDependencies)) assert.equal(updated.dependencies[name], v);
  assert.deepEqual(updated.overrides["openid-client"], original.overrides["openid-client"]);
  assert.match(run("upgrade-iam", "--dry-run").toString(), /changes 0/);
  await start();
  assert.equal((await call(issue())).status, 200);
});

test("OIDC consumers require a single operator-selected issuer, exact grants and no competing authority", async (t) => {
  const { env, root } = await setup(t);
  const load = (overrides) => {
    try {
      execFileSync(process.execPath, ["-e", "require('./src/middleware/authenticate')"], {
        cwd: root,
        stdio: "pipe",
        env: { ...env, ...overrides },
      });
      return true;
    } catch (error) {
      assert.ok(!String(error.stderr).includes(env.KIMEPOP_OIDC_CLIENT_SECRET));
      return false;
    }
  };
  assert.equal(load({}), true);
  assert.equal(load({ AUTH_MODE: "dev" }), false);
  assert.equal(load({ JWT_SECRET: nonce() }), false);
  assert.equal(load({ KIMEPOP_ACCOUNT_POLICY: "{}" }), false);
  assert.equal(load({ KIMEPOP_IAM_ORIGIN: "https://issuer.invalid" }), false);
  assert.equal(load({ NODE_ENV: "production" }), true);
  const manifest = path.join(root, "node_modules", "openid-client", "package.json");
  fs.mkdirSync(path.dirname(manifest), { recursive: true });
  fs.writeFileSync(manifest, JSON.stringify({ version: "0.0.0" }), { flag: "wx" });
  assert.equal(load({}), false);
  fs.unlinkSync(manifest);
  assert.equal(load({}), true);
  const { checkProfile } = require("../templates/core/iam/oidcProfile");
  assert.equal(checkProfile(env), true);
  for (const [key, invalid] of Object.entries({
    OIDC_DISCOVERY: ["", "invalid", "false"],
    AUTH_MODE: ["", "dev", "token"],
    JWT_ISSUER: [
      "",
      "http://localhost",
      "https://operator@example.invalid",
      "https://issuer.invalid/",
      "https://issuer.invalid?a=b",
    ],
    JWT_AUDIENCE: ["", "*", "two words", env.KIMEPOP_OIDC_CLIENT_ID],
    TENANT_ID: ["", "other/tenant"],
    SERVICE_PURPOSE: ["", "*"],
    SERVICE_SUBJECTS: ["*", "one one", "two\nthree"],
    KIMEPOP_OIDC_REQUIRE_HUMAN: ["", "false", "1", "yes"],
    KIMEPOP_OIDC_PERMISSIONS: [
      "",
      "*",
      "claim:*",
      "claim:read claim:read",
      "role:finance",
      "workflow:human",
      "user:read",
      "auth:read",
      "admin:write",
    ],
    KIMEPOP_OIDC_ASSIGNED_MODULES: ["", "*", "other", "claim *", "claim claim", "claim/child", "claim:read"],
    KIMEPOP_OIDC_CLIENT_SECRET: [""],
    KIMEPOP_OIDC_CLIENT_ID: [""],
    KIMEPOP_OIDC_REDIRECT_URI: ["http://issuer.invalid", "https://issuer.invalid/path?x=y"],
    KIMEPOP_CONSOLE_IAM: ["/tmp/socket"],
    KIMEPOP_TENANT_MODE: ["isolated"],
  }))
    for (const value of invalid) assert.throws(() => checkProfile({ ...env, [key]: value }), /OIDC/, key);
  fs.mkdirSync(path.join(root, "src/modules/auth"));
  assert.equal(load({}), false);
});

async function exerciseSignIn(mode) {
  const assert = require("node:assert/strict");
  const { createProvider } = require("./src/core/iam/oidc");
  const client = createProvider(process.env);
  const binding = require("node:crypto").randomBytes(32).toString("base64url");
  if (mode === "no-redirect") {
    await assert.rejects(client.beginSignIn(binding), /^Error: OIDC sign-in failed\.$/);
    return;
  }
  const flow = await client.beginSignIn(binding);
  const start = new URL(flow.url);
  assert.equal(start.origin, new URL(process.env.JWT_ISSUER).origin);
  assert.equal(start.searchParams.get("redirect_uri"), process.env.KIMEPOP_OIDC_REDIRECT_URI);
  assert.ok(!flow.url.includes(process.env.KIMEPOP_OIDC_CLIENT_SECRET));
  const login = await fetch(start, { redirect: "manual" });
  assert.equal(login.status, 302);
  const callback = new URL(login.headers.get("location"));
  if (mode === "state") callback.searchParams.set("state", "wrong");
  if (mode === "duplicate") callback.searchParams.append("code", "other");
  if (mode === "issuer") callback.searchParams.set("iss", "https://issuer.invalid");
  if (mode === "callback") callback.pathname = "/other";
  if (mode === "valid") {
    const session = await flow.complete(binding, callback);
    assert.equal(session.userId, "operator");
    assert.ok(session.authorization().startsWith("Bearer "));
    assert.ok(!JSON.stringify(session).includes("eyJ"));
  } else {
    await assert.rejects(
      flow.complete(mode === "binding" ? binding + "x" : binding, callback),
      /^Error: OIDC sign-in failed\.$/,
    );
  }
  await assert.rejects(flow.complete(binding, callback), /^Error: OIDC sign-in failed\.$/);
}

test("OIDC sign-in uses a pinned callback, PKCE, state, nonce, browser binding and one-time completion", async (t) => {
  const { root, env, state } = await setup(t);
  const attempt = async (mode) => {
    const script =
      "(" + exerciseSignIn.toString() + ")(" + JSON.stringify(mode) + ").catch(()=>process.exitCode=1)";
    await new Promise((resolve, reject) =>
      execFile(process.execPath, ["-e", script], { cwd: root, env, timeout: 12000 }, (err) =>
        err ? reject(Error("Sign-in check failed for " + mode)) : resolve(),
      ),
    );
  };
  await attempt("no-redirect");
  env.KIMEPOP_OIDC_REDIRECT_URI = "https://app.example.invalid/auth/callback";
  for (const mode of ["valid", "state", "duplicate", "issuer", "callback", "binding"]) await attempt(mode);
  for (const [field, value] of [
    ["nonce", "wrong"],
    ["sub", "another"],
    ["sid", "other"],
    ["azp", "unknown"],
    ["aud", "another-client"],
  ]) {
    state.idOverrides = { [field]: value };
    await attempt(field);
  }
  state.idOverrides = {};
  state.active = false;
  await attempt("revoked");
});

test("verified OIDC identity protects real Node operations, grants, assignment and live withdrawal", async (t) => {
  const { root, start, call, issue, state } = await setup(t);
  const file = path.join(root, "src/modules/claim/policies/claim.policy.js");
  const original = fs.readFileSync(file, "utf8");
  const scoped = original.replace(
    /return true; \/\/ kimepop:policy-stub.*/,
    "return claim.evidence === actor.userId;",
  );
  assert.notEqual(scoped, original);
  fs.writeFileSync(file, scoped);
  await start();
  const reader = issue();
  assert.equal((await call(reader)).status, 200);
  assert.equal(state.introspections, 1);
  const write = { quantity: 1, cost: "10.01", evidence: "operator" };
  assert.equal((await call(reader, "", write)).status, 403);
  const writer = issue({ permissions: ["claim:create", "claim:read"] });
  const created = await call(writer, "", write);
  assert.equal(created.status, 201);
  const id = created.data.claimId;
  assert.ok(id);
  assert.equal((await call(reader, "/" + id)).status, 200);
  assert.equal((await call(issue({ sub: "peer" }), "/" + id)).status, 403);
  state.active = false;
  assert.equal((await call(reader)).status, 401);
  state.active = true;
  state.status = { permissions: [] };
  assert.equal((await call(reader)).status, 403);
  state.status = { tenantId: "west" };
  assert.equal((await call(reader)).status, 401);
  state.status = {};
  state.down = true;
  assert.equal((await call(reader)).status, 401);
  state.down = false;
  assert.equal((await call(reader)).status, 200);
});

async function exerciseRecordAuthority() {
  const assert = require("node:assert/strict");
  const { createProvider, recordAuthority, verifiedPrincipal } = require("./src/core/iam/oidc");
  const provider = createProvider(process.env);
  let value = "";
  for await (const chunk of process.stdin) value += chunk;
  const request = {};
  const actor = await provider.authenticate(request, value);
  assert.deepEqual(actor.permissions, ["claim:read"]);
  assert.doesNotMatch(JSON.stringify(verifiedPrincipal(request)), /workflow:human|assigned:|case-id/);
  assert.equal(recordAuthority({}), null);
  const check = recordAuthority(request);
  assert.equal(recordAuthority(request), null);
  assert.equal(check("unapproved", actor.userId), undefined);
  assert.equal(check("claim", "someone-else"), undefined);
  assert.deepEqual(check("claim", actor.userId), ["claim:assigned:case-id"]);
  // The test process is disposable. Advance its clock without touching
  // the provider, the parent process or any stored session.
  Date.now = () => actor.exp * 1000;
  assert.equal(check("claim", actor.userId), undefined);
}

test("OIDC assignment evidence expires without becoming a workflow or route grant", async (t) => {
  const { root, env, issue } = await setup(t, m => m.behavior.recordScope = "assigned");
  env.KIMEPOP_OIDC_ASSIGNED_MODULES = "claim";
  const script = "(" + exerciseRecordAuthority.toString() + ")().catch(() => process.exitCode = 1)";
  await new Promise((resolve, reject) => {
    const child = execFile(process.execPath, ["-e", script], { cwd: root, env, timeout: 20000 }, (err) =>
      err ? reject(Error("OIDC record evidence did not stay scoped to the verified request.")) : resolve());
    child.stdin.on("error", () => reject(Error("Local record check could not start.")));
    child.stdin.end(issue({ permissions: [
      "claim:read", "workflow:human", "claim:assigned:case-id", "unapproved:assigned:case-id", "claim:assigned:*",
    ] }));
  });
});

test("OIDC assignment approval is per request, human, module and record", async (t) => {
  const { env, start, server, call, issue, state } = await setup(t, m => m.behavior.recordScope = "assigned");
  const write = { quantity: 2, cost: "11.02" };
  const human = ["claim:read", "workflow:human"];
  const owner = issue({ permissions: [...human, "claim:create"] });
  await start();
  assert.equal((await call(owner, "", write)).status, 403, "Default profiles issue no assignment authority.");
  await server.stop();
  env.KIMEPOP_OIDC_ASSIGNED_MODULES = "claim";
  await start();
  const first = await call(owner, "", write);
  assert.equal(first.status, 201, "A human creator needs the reviewed module and an operation.");
  const id = first.data.claimId;
  const other = (await call(owner, "", write)).data.claimId;
  const entry = "/" + id;
  const assignment = "claim:assigned:" + id;
  const permissions = [...human, assignment];
  const peer = (grants, more = {}) => issue({ sub: "reviewer", permissions: grants, ...more });
  const granted = peer(permissions);
  assert.equal((await call(granted, entry)).status, 200);
  const machine = issue({ sub: "reader-service", principalType: "service", permissions: ["claim:read"] });
  assert.equal((await call(machine, entry)).status, 403, "An authenticated machine cannot act as a human reviewer.");
  assert.deepEqual((await call(granted)).data.map(row => row.claimId), [id]);
  assert.equal((await call(granted, "/" + other)).status, 403);
  assert.equal((await call(granted, "", write)).status, 403, "An assignment does not confer create.");
  for (const rights of [
    human, [assignment, "claim:read"], [assignment, "workflow:human"],
    [...human, "claim:assigned:*"], [...human, "case:assigned:" + id], [...human, "claim:assigned:" + other],
  ]) assert.equal((await call(peer(rights), entry)).status, 403);
  for (const claims of [
    { amr: ["pwd"] }, { principalType: "service", sub: "reader-service" },
    { principalType: "human", sub: "service:review:inbox" }, { sub: "reader-service" },
    { tenantId: "elsewhere" }, { purpose: "another" }, { exp: Math.floor(Date.now() / 1000) - 1 },
  ]) assert.equal((await call(peer(permissions, claims), entry)).status, 401);
  // A currently active permission cannot add an unsigned record, and a
  // current denial must override the previous request using the same token.
  state.status = { permissions };
  assert.equal((await call(peer(human), entry)).status, 403);
  state.status = { permissions: human };
  assert.equal((await call(granted, entry)).status, 403);
  assert.deepEqual((await call(granted)).data, []);
  state.status = { permissions: ["claim:read", assignment] };
  assert.equal((await call(granted, entry)).status, 403);
  state.status = { amr: ["pwd"] };
  assert.equal((await call(granted, entry)).status, 401);
  state.status = {};
  state.active = false;
  assert.equal((await call(granted, entry)).status, 401);
  state.active = true;
  const calls = await Promise.all([call(granted, entry), call(peer(human), entry)]);
  assert.deepEqual(calls.map(r => r.status), [200, 403]);
  await server.stop();
  env.KIMEPOP_OIDC_PERMISSIONS += " case:read";
  env.KIMEPOP_OIDC_ASSIGNED_MODULES = "case";
  await start();
  assert.equal((await call(granted, entry)).status, 403, "Consent cannot transfer to another module.");
});

test("OIDC never substitutes another issuer, tenant, audience, purpose, organization or principal", async (t) => {
  const { start, call, env, issue, state, rotate } = await setup(t);
  const old = issue();
  rotate("next");
  await start();
  assert.equal((await call(old)).status, 200);
  assert.equal((await call(issue())).status, 200);
  assert.equal(state.discoveries, 1);
  const live = state.introspections;
  const now = Math.floor(Date.now() / 1000);
  const failures = {
    issuer: { iss: "https://issuer.invalid" },
    audience: { aud: "elsewhere" },
    multiple: { aud: [env.JWT_AUDIENCE, "elsewhere"] },
    tenant: { tenantId: "west" },
    purpose: { purpose: "other" },
    conflictingPurpose: { kpPurpose: "other" },
    conflictingTenant: { tenant: "west" },
    conflictingOrganization: { organization: "other" },
    blank: { sub: "  " },
    alias: { userId: "peer" },
    missingId: { jti: undefined },
    expired: { exp: now - 60 },
    future: { iat: now + 120 },
    tooLong: { exp: now + 1000 },
    malformedRights: { permissions: ["claim:read", null] },
    disabled: { disabled: true },
    bypassSession: { kpSession: true },
    missingMfa: { amr: ["password"] },
    serviceLabel: { sub: "reader-service" },
    unlistedService: { principalType: "service", sub: "unlisted", amr: [] },
  };
  for (const [caseName, claims] of Object.entries(failures))
    assert.equal((await call(issue(claims))).status, 401, caseName);
  for (const header of [{ typ: "JWT" }, { kid: "unknown" }])
    assert.equal((await call(issue({}, header))).status, 401);
  assert.equal(state.introspections, live);
  const machine = { principalType: "service", sub: "reader-service", amr: [] };
  assert.equal((await call(issue(machine))).status, 200);
  assert.equal((await call(issue({ ...machine, permissions: ["claim:read", "*"] }))).status, 401);
  for (const permissions of [
    ["*"],
    ["claim:*"],
    ["admin:read"],
    ["role:finance", "workflow:human"],
    ["claim:update"],
  ])
    assert.equal((await call(issue({ permissions, roles: ["manager"], groups: ["reader"] }))).status, 403);
  assert.equal((await call(issue({ permissions: undefined, scope: "openid claim:read" }))).status, 200);
  assert.equal((await call(issue({ permissions: [], scope: "openid claim:read" }))).status, 403);
  const valid = issue();
  for (const status of [
    { sub: "other" },
    { organizationId: "other" },
    { revoked: true },
    { retired: true },
    { enabled: false },
    { purpose: "other" },
    { jti: "retired" },
  ]) {
    state.status = status;
    assert.equal((await call(valid)).status, 401);
  }
  state.status = { permissions: ["claim:read", "claim:create"] };
  assert.equal((await call(valid, "", { quantity: 1, cost: "10.01" })).status, 403);
});

test("discovery rejects redirects, insecure or foreign endpoints and unbounded metadata before introspection", async (t) => {
  const { server, start, call, issue, state, env } = await setup(t);
  for (const settings of [
    { redirect: true },
    { metadata: { introspection_endpoint: env.JWT_ISSUER.replace("https:", "http:") + "/status" } },
    { metadata: { introspection_endpoint: "https://127.0.0.1:1/status" } },
    { oversize: true },
  ]) {
    Object.assign(state, { redirect: false, metadata: {}, oversize: false }, settings);
    await start();
    assert.equal((await call(issue())).status, 401);
    assert.equal((await call(issue())).status, 401);
    await server.stop();
  }
  assert.equal(state.discoveries, 4);
  assert.equal(state.redirects, 0);
  assert.equal(state.introspections, 0);
});
