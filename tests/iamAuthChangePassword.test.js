const test = require("node:test");
const assert = require("node:assert/strict");

const buildChangePassword = require("../templates/presets/iam/auth/use-cases/changePassword");
const buildChangePasswordController = require("../templates/presets/iam/auth/controllers/changePassword");
const { AuthenticationError } = require("../templates/core/builders/errors/types");

/**
 * Task 7 review fix 3: change-password used to be split across a
 * controller (which called userServices.changePassword and then
 * sessionRepository.revokeAllForUser directly, violating §10.1) with a
 * revocation failure surfacing as a bare 500 even though the password had
 * already changed. Both writes now live in one auth-module use case that
 * owns their ordering and the revocation-failure path.
 */

const AUTH_EVENTS = {
  SESSION_REVOCATION_FAILED: "IAM_AUTH_SESSION_REVOCATION_FAILED",
};
const makeEvent = (e) => e;
const ACTOR = { userId: "u-1", fullName: "Grace Mushi", email: "grace@example.org" };

function makeFakes({ userServicesChangePassword, revokeAllForUser } = {}) {
  const order = [];
  const published = [];
  const logs = [];

  const userServices = {
    changePassword: userServicesChangePassword
      ? userServicesChangePassword(order)
      : async () => {
          order.push("password-changed");
          return { changed: true };
        },
  };

  const sessionRepository = {
    revokeAllForUser: revokeAllForUser
      ? revokeAllForUser(order)
      : async () => {
          order.push("sessions-revoked");
          return { revokedCount: 3 };
        },
  };

  const eventsHandler = { publish: (name, payload) => published.push({ name, payload }) };
  const logger = { error: (...args) => logs.push(args), warn: () => {} };

  const changePassword = buildChangePassword({
    userServices,
    sessionRepository,
    eventsHandler,
    AuthEvents: AUTH_EVENTS,
    makeEvent,
    logger,
  });

  return { changePassword, order, published, logs, userServices, sessionRepository };
}

test("changes the password, then revokes sessions, in that order", async () => {
  const { changePassword, order } = makeFakes();

  const result = await changePassword({
    actor: ACTOR,
    currentPassword: "old-password",
    newPassword: "new-password-long-enough",
  });

  assert.deepEqual(order, ["password-changed", "sessions-revoked"]);
  assert.deepEqual(result, { changed: true, sessionsRevoked: true, revokedCount: 3 });
});

test("a failure changing the password propagates untouched, and sessions are never revoked", async () => {
  const { changePassword, order } = makeFakes({
    userServicesChangePassword: (ord) => async () => {
      ord.push("password-change-attempted");
      throw new AuthenticationError("Your current password is incorrect.");
    },
  });

  await assert.rejects(
    () =>
      changePassword({
        actor: ACTOR,
        currentPassword: "wrong",
        newPassword: "new-password-long-enough",
      }),
    (error) => error instanceof AuthenticationError,
    "the original typed error must survive, not get wrapped into something else"
  );
  assert.deepEqual(order, ["password-change-attempted"], "revocation must never run");
});

test("a revocation failure after a successful password change does not throw, is logged, publishes SESSION_REVOCATION_FAILED, and reports sessionsRevoked: false", async () => {
  const revokeError = new Error("Mongo connection reset");
  const { changePassword, order, published, logs } = makeFakes({
    revokeAllForUser: (ord) => async () => {
      ord.push("revocation-attempted");
      throw revokeError;
    },
  });

  const result = await changePassword({
    actor: ACTOR,
    currentPassword: "old-password",
    newPassword: "new-password-long-enough",
    ipAddress: "203.0.113.9",
    userAgent: "test-agent",
    correlationId: "corr-1",
  });

  assert.deepEqual(order, ["password-changed", "revocation-attempted"]);
  assert.deepEqual(result, { changed: true, sessionsRevoked: false });

  assert.equal(published.length, 1, "exactly one event must be published for this failure");
  assert.equal(published[0].name, "IAM_AUTH_SESSION_REVOCATION_FAILED");
  assert.deepEqual(published[0].payload.actor, ACTOR);
  assert.equal(published[0].payload.correlationId, "corr-1");
  assert.match(published[0].payload.reason, /Mongo connection reset/);
  // Review finding (Important 1): every auth event used to publish
  // `entity: null`, so this audit row had no entityId either.
  assert.equal(
    published[0].payload.entity?.userId,
    "u-1",
    "the audit trail for this operator-facing failure must identify the account"
  );

  // Minor review fix: SESSION_REVOCATION_FAILED used to publish no
  // `metadata` at all, so this was the one auth audit row with neither
  // §16.2 field (makeAuditHandler reads ipAddress/userAgent off
  // payload.metadata).
  assert.deepEqual(published[0].payload.metadata, {
    ipAddress: "203.0.113.9",
    userAgent: "test-agent",
  });

  assert.equal(logs.length, 1, "the failure must be logged, not swallowed silently");
});

test("no password material or hash ever reaches the published revocation-failure event", async () => {
  const { changePassword, published } = makeFakes({
    revokeAllForUser: () => async () => {
      throw new Error("boom");
    },
  });

  await changePassword({
    actor: ACTOR,
    currentPassword: "super-secret-current",
    newPassword: "super-secret-new-password",
  });

  const serialized = JSON.stringify(published);
  assert.ok(!serialized.includes("super-secret"), "no password must leak into the event payload");
});

/* ---------- controller: thin mapping only (§10.1) ---------- */

function makeControllerFakes(changePasswordResult) {
  const authServices = {
    changePassword: async (input) => {
      if (typeof changePasswordResult === "function") return changePasswordResult(input);
      return changePasswordResult;
    },
  };
  const validate = (body) => ({
    currentPassword: body.currentPassword,
    newPassword: body.newPassword,
  });
  const handleControllerError = (error) => ({
    statusCode: error.code === "AUTHENTICATION_ERROR" ? 401 : 500,
    body: { success: false, message: error.message, error: { code: error.code || "SYSTEM_ERROR" } },
  });
  // Real value: core/iam's ACCESS_TOKEN_TTL is "15m" -> 15. Hardcoded here
  // (rather than requiring core/iam) so this test does not silently stop
  // catching a wrong number if that constant ever changes without this
  // test noticing — the assertions below check for "15" explicitly.
  return { authServices, validate, handleControllerError, accessTokenTtlMinutes: 15 };
}

test("controller calls exactly one use case and never touches a repository directly", async () => {
  const fakes = makeControllerFakes({ changed: true, sessionsRevoked: true, revokedCount: 2 });
  const controller = buildChangePasswordController(fakes);

  const response = await controller({
    body: { currentPassword: "old", newPassword: "new-password-long-enough" },
    user: ACTOR,
    headers: { "user-agent": "test-agent" },
    ip: "203.0.113.9",
    correlationId: "corr-2",
  });

  assert.equal(response.statusCode, 200);
  assert.equal(response.body.success, true);
  // Review finding (Minor): `clearedCookie: "refreshToken"` was dead code —
  // nothing in this stack ever sets a `refreshToken` cookie (tokens are
  // returned in the login response body, and no cookie-parser is mounted
  // in app.js), so clearing it on the way out cleared a cookie that was
  // never there. Removed rather than made real, since the response body is
  // how tokens are actually delivered.
  assert.ok(
    !("clearedCookie" in response),
    "no cookie is ever set for this stack to clear"
  );
  assert.match(response.body.message, /signed out/i);
  assert.equal(response.body.data.sessionsRevoked, true);

  // Minor review fix: "every session, including this one, has been signed
  // out" overstated what revocation does — revokeAllForUser revokes
  // refresh SESSIONS, not the caller's already-issued access token, which
  // is a self-contained JWT with no revocation mechanism and stays valid
  // for up to ACCESS_TOKEN_TTL (15 minutes) after this call. The message
  // must say so, not just say "signed out" and leave that window unstated.
  assert.doesNotMatch(
    response.body.message,
    /including this one, has been signed out/i,
    "must not claim the caller's own access token was signed out — it cannot be revoked"
  );
  assert.match(response.body.message, /access token/i);
  assert.match(response.body.message, /15/, "must name the real access-token TTL, not a vague caveat");
});

test("controller forwards ipAddress/userAgent to authServices.changePassword, the same way login/refresh do", async () => {
  let captured = null;
  const authServices = {
    changePassword: async (input) => {
      captured = input;
      return { changed: true, sessionsRevoked: true, revokedCount: 1 };
    },
  };
  const validate = (body) => ({
    currentPassword: body.currentPassword,
    newPassword: body.newPassword,
  });
  const handleControllerError = () => ({ statusCode: 500, body: {} });

  const controller = buildChangePasswordController({
    authServices,
    validate,
    handleControllerError,
    accessTokenTtlMinutes: 15,
  });

  await controller({
    body: { currentPassword: "old", newPassword: "new-password-long-enough" },
    user: ACTOR,
    headers: { "user-agent": "test-agent" },
    ip: "203.0.113.9",
    correlationId: "corr-3",
  });

  assert.equal(captured.ipAddress, "203.0.113.9");
  assert.equal(captured.userAgent, "test-agent");
});

test("controller reports a revocation failure plainly instead of a bare 500", async () => {
  const fakes = makeControllerFakes({ changed: true, sessionsRevoked: false });
  const controller = buildChangePasswordController(fakes);

  const response = await controller({
    body: { currentPassword: "old", newPassword: "new-password-long-enough" },
    user: ACTOR,
    headers: {},
  });

  assert.equal(response.statusCode, 200, "the password DID change — this must not be a 500");
  assert.equal(response.body.success, true);
  assert.equal(response.body.data.sessionsRevoked, false);
  assert.match(response.body.message, /manually|administrator/i);
  assert.match(response.body.message, /access token/i);
  assert.match(response.body.message, /15/);
});

test("controller maps a use-case failure through handleControllerError, unchanged", async () => {
  const fakes = makeControllerFakes(() => {
    throw new AuthenticationError("Your current password is incorrect.");
  });
  const controller = buildChangePasswordController(fakes);

  const response = await controller({
    body: { currentPassword: "wrong", newPassword: "new-password-long-enough" },
    user: ACTOR,
    headers: {},
  });

  assert.equal(response.statusCode, 401);
  assert.equal(response.body.success, false);
});
