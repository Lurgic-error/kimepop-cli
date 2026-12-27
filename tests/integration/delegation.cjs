// Isolated IAM fixtures only. The optional MongoDB case creates its own replica set.
const test = require("node:test");
const assert = require("node:assert/strict");
const { setTimeout: wait } = require("node:timers/promises");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const request = require("supertest");
const fixture = require("./account-fixture.cjs");

const roles = {
  reader: { permissions: ["ticket:read"] },
  writer: { inherits: ["reader"], permissions: ["ticket:create"] },
};
const bundle = { temporaryRoles: roles, reviewDays: 1 };
const operations = ["delegate", "reviewAccess", "approveGrant", "renewGrant", "revokeGrant"];

test("Node temporary roles reject wildcard, IAM inheritance, unknown parents and cycles", () => {
  const { resolveRoles } = require("../../templates/presets/iam/auth/account-policy/assignments");
  const scopes = resolveRoles(bundle);
  assert.deepEqual(scopes.get("writer"), ["ticket:create", "ticket:read"]);
  for (const permissions of [
    ["*"],
    ["ticket:*"],
    ["user:read"],
    ["session:read"],
    ["auth:admin"],
    ["role:approve"],
    ["uSeRS:update"],
    ["console:readAudit"],
    ["WORKFLOW:human"],
    ["bad:scope:extra"],
    ["ticket:read\n"],
    "ticket:read",
    [],
  ])
    assert.throws(() => resolveRoles({ temporaryRoles: { broken: { permissions } } }));
  for (const broken of [
    { inherits: ["missing"] },
    { inherits: ["broken"] },
    { inherits: ["toString"] },
    { inherits: ["reader"], permissions: ["user:delegate"] },
    { inherits: ["reader"], extra: ["ticket:create"] },
  ])
    assert.throws(() => resolveRoles({ temporaryRoles: { ...roles, broken } }));
  for (const reviewDays of [-1, 1.5, 91, "2"]) assert.throws(() => resolveRoles({ ...bundle, reviewDays }));
});

test(
  "generated Node IAM enforces independent approval, time limits, ordinary authority and revocation",
  {
    timeout: 180000,
  },
  async (t) => {
    const before = process.env;
    process.env = {
      ...before,
      KP_ACCOUNT_SQL: before.KP_TEST_DELEGATION_MONGO === "1" ? "" : before.KP_ACCOUNT_SQL || "sqlite",
    };
    let storage;
    t.after(async () => {
      await storage?.disconnectDatabase();
      process.env = before;
    });
    const { root, local, seed, email, password, cli } = await fixture(t);
    const policy = JSON.parse(process.env.KIMEPOP_ACCOUNT_POLICY);
    process.env.KIMEPOP_ACCOUNT_POLICY = JSON.stringify({ ...policy, ...bundle, sessionLimit: 8 });
    const config = local("./src/modules/auth/account-policy/config");
    assert.ok(config.policy.temporaryRoles.reader);
    const metadata = fs.readFileSync(
      path.join(root, "src/modules/roles/_generated/permissions.registry.js"),
      "utf8",
    );
    for (const op of operations) assert.ok(metadata.includes("user:" + op), op);
    const custom = path.join(root, "src/modules/ticket", "guide.md");
    fs.writeFileSync(custom, "Synthetic authored note\n");
    cli(root, "generate");
    cli(root, "upgrade-iam", "--dry-run");
    cli(root, "doctor");
    assert.equal(fs.readFileSync(custom, "utf8"), "Synthetic authored note\n");
    await seed();
    storage = local("./src/db");
    await storage.connectDatabase();
    const service = request(local("./src/app").createApp());
    const repository = local(
      "./src/modules/auth/account-policy/" + (process.env.KP_ACCOUNT_SQL ? "sql" : "mongo"),
    );
    const evidence = async (entityId, action) => {
      const rows = await repository.transaction((tx) =>
        repository.history(tx, { entityType: "Auth", entityId, action: "IAM_AUTH_ACCESS_" + action }),
      );
      return rows.length;
    };
    const run = async (method, target, actor, data, status = 200) => {
      const req = service[method]("/api/v1/" + target);
      if (actor) req.set("Authorization", "Bearer " + actor.accessToken);
      const res = await (data ? req.send(data) : req);
      assert.equal(res.status, status, method + " " + target + " status " + res.status);
      return res.body.data;
    };
    const login = (email, password) => run("post", "auth/login", null, { email, password });
    const owner = await login(email, password);
    const create = async (name, directPermissions) => {
      const email = name + "@example.test",
        password = randomBytes(25).toString("hex");
      const person = await run(
        "post",
        "users",
        owner,
        {
          email,
          password,
          fullName: "Synthetic " + name,
          directPermissions,
        },
        201,
      );
      return { id: person.userId, login: () => login(email, password) };
    };
    const reviewer = await create("reviewer", [
      "user:reviewAccess",
      "user:approveGrant",
      "user:renewGrant",
      "user:revokeGrant",
    ]);
    const receiver = await create("receiver", ["user:approveGrant", "user:delegate"]);
    const observer = await create("observer", []);
    const provider = await create("provider", ["ticket:read", "user:delegate"]);
    const recipient = await receiver.login(),
      approver = await reviewer.login(),
      initiator = await provider.login();
    const post = (op, actor, input, status) => run("post", "auth/" + op, actor, input, status);
    const access = (actor, status) => run("get", "tickets", actor, null, status);
    const task = (overrides = {}) => ({
      role: "reader",
      userId: receiver.id,
      reason: "CASE-419",
      from: new Date(Date.now() - 1000).toISOString(),
      until: new Date(Date.now() + 3600000).toISOString(),
      ...overrides,
    });
    await post("delegate", null, task(), 401);
    for (const input of [
      { userId: provider.id },
      { role: "writer" },
      { role: "unknown" },
      { until: new Date(Date.now() + 91 * 86400000).toISOString() },
      { reason: "" },
      { until: new Date(Date.now() - 5000).toISOString() },
      { userId: { $ne: "" } },
    ])
      await post("delegate", initiator, task(input), 403);
    await access(recipient, 403);
    const { assignmentId } = await post("delegate", initiator, task());
    const key = { assignmentId, userId: receiver.id };
    await post("review-access", recipient, { userId: receiver.id }, 403);
    const list = async () => (await post("review-access", approver, { userId: receiver.id })).assignments;
    const [pending] = await list();
    assert.equal(pending.state, "pending");
    assert.ok(!Object.hasOwn(pending, "scope"));
    assert.equal(pending.requestedBy, provider.id);
    await post("approve-grant", recipient, key, 403);
    await post("approve-grant", initiator, key, 403);
    await post("approve-grant", approver, { ...key, userId: observer.id }, 403);
    await access(recipient, 403);
    const decisions = await Promise.all(
      [1, 2].map(() =>
        service
          .post("/api/v1/auth/approve-grant")
          .set("Authorization", "Bearer " + approver.accessToken)
          .send(key),
      ),
    );
    assert.deepEqual(decisions.map((res) => res.status).sort(), [200, 403]);
    assert.equal(await evidence(receiver.id, "DELEGATE"), 1);
    assert.equal(await evidence(receiver.id, "APPROVE_GRANT"), 1);
    await access(recipient, 403);
    const refreshed = await receiver.login();
    await access(refreshed, 200);
    await run("post", "tickets", refreshed, { name: "not authorized" }, 403);
    await post("delegate", refreshed, task({ userId: observer.id }), 403);
    await post("renew-grant", refreshed, { ...key, reason: "CASE-420" }, 403);
    await post("renew-grant", approver, { ...key, reason: "CASE-420" });
    assert.equal(await evidence(receiver.id, "RENEW_GRANT"), 1);
    assert.equal((await list())[0].until, pending.until);
    const user = await run("get", "users/" + receiver.id, owner);
    assert.doesNotMatch(JSON.stringify(user), /CASE-419|assignments|reviewReason/);
    // Interrupt the transaction after writing the account but before its audit.
    const audit = repository.audit;
    try {
      repository.audit = async (event, tx) => {
        if (event.action === "IAM_AUTH_ACCESS_REVOKE_GRANT") throw Error("Injected audit failure");
        return audit(event, tx);
      };
      await post("revoke-grant", approver, key, 503);
    } finally {
      repository.audit = audit;
    }
    assert.equal((await list())[0].state, "approved");
    assert.equal(await evidence(receiver.id, "REVOKE_GRANT"), 0);
    await access(refreshed, 200);
    await post("revoke-grant", approver, key);
    await post("revoke-grant", approver, key, 403);
    assert.equal(await evidence(receiver.id, "REVOKE_GRANT"), 1);
    await access(refreshed, 403);
    assert.equal((await list()).length, 0);
    const expiresSoon = new Date(Date.now() + 6000);
    const brief = await post("delegate", owner, task({ until: expiresSoon.toISOString() }));
    await post("approve-grant", owner, { ...key, ...brief }, 403);
    await post("approve-grant", approver, { ...key, ...brief });
    const temporary = await receiver.login();
    await access(temporary, 200);
    await wait(Math.max(10, +expiresSoon - Date.now() + 100));
    await access(temporary, 403);
    assert.equal((await list()).length, 0);
    const shutdown = await post("delegate", initiator, task());
    await post("approve-grant", approver, { ...key, ...shutdown });
    const current = await receiver.login();
    await access(current, 200);
    const saved = await run("get", "users/" + provider.id, owner);
    await run("patch", "users/" + provider.id, owner, { version: saved.version, directPermissions: [] });
    await access(current, 403);
    await post("renew-grant", approver, { ...key, ...shutdown, reason: "CASE-421" }, 403);
  },
);
