const test = require("node:test");
const assert = require("node:assert/strict");

const buildLogoutController = require("../templates/presets/iam/auth/controllers/logout");
const buildMeController = require("../templates/presets/iam/auth/controllers/me");
const buildLoginController = require("../templates/presets/iam/auth/controllers/login");

/**
 * Review findings (Minor), covered here rather than alongside the
 * use-case tests since both are controller-shape assertions:
 *
 *  - `clearedCookie: "refreshToken"` was dead code in both the logout and
 *    change-password controllers (change-password's copy is covered by
 *    tests/iamAuthChangePassword.test.js). Nothing in this stack ever sets
 *    a `refreshToken` cookie — login/refresh return tokens in the response
 *    body, and no cookie-parser is mounted in app.js — so clearing it on
 *    the way out cleared a cookie that was never there.
 *  - `me.js` wrapped a plain object literal in try/catch where nothing can
 *    throw; simplified to a direct return.
 */

test("logout controller no longer reports a clearedCookie — nothing in this stack ever sets one", async () => {
  const authServices = { logout: async () => ({ revoked: true }) };
  const validate = (body) => ({ refreshToken: body.refreshToken });
  const handleControllerError = () => ({ statusCode: 500, body: {} });

  const controller = buildLogoutController({ authServices, validate, handleControllerError });
  const response = await controller({
    body: { refreshToken: "some-refresh-token" },
    user: { userId: "u-1" },
    headers: {},
    correlationId: "corr-1",
  });

  assert.equal(response.statusCode, 200);
  assert.equal(response.body.success, true);
  assert.ok(!("clearedCookie" in response), "no cookie is ever set for this stack to clear");
});

// Minor review fix: LOGGED_OUT's audit record used to carry neither
// ipAddress nor userAgent — the controller never forwarded them at all,
// unlike login/refresh/change-password.
test("logout controller forwards ipAddress/userAgent to authServices.logout, the same way login/refresh/change-password do", async () => {
  let captured = null;
  const authServices = {
    logout: async (input) => {
      captured = input;
      return { revoked: true };
    },
  };
  const validate = (body) => ({ refreshToken: body.refreshToken });
  const handleControllerError = () => ({ statusCode: 500, body: {} });

  const controller = buildLogoutController({ authServices, validate, handleControllerError });
  await controller({
    body: { refreshToken: "some-refresh-token" },
    user: { userId: "u-1" },
    headers: { "user-agent": "test-agent" },
    ip: "203.0.113.9",
    correlationId: "corr-1",
  });

  assert.equal(captured.ipAddress, "203.0.113.9");
  assert.equal(captured.userAgent, "test-agent");
});

test("logout controller still maps use-case failures through handleControllerError", async () => {
  const authServices = {
    logout: async () => {
      throw new Error("boom");
    },
  };
  const validate = (body) => ({ refreshToken: body.refreshToken });
  const handleControllerError = (error) => ({
    statusCode: 500,
    body: { success: false, message: error.message, error: { code: "SYSTEM_ERROR" } },
  });

  const controller = buildLogoutController({ authServices, validate, handleControllerError });
  const response = await controller({ body: {}, user: { userId: "u-1" }, headers: {} });

  assert.equal(response.statusCode, 500);
  assert.equal(response.body.success, false);
});

/**
 * Important 1 / Critical 1 review fix: a successful login credits back the
 * caller's rate-limit counters via an INJECTED `recordSuccess` dependency,
 * not via `httpRequest.recordLoginSuccess`. A previous version read the
 * latter off `httpRequest`, relying on ../rateLimit.js's middleware having
 * attached it to the raw Express `req` — but `makeControllerCallback`
 * (core/utils/controllerCallback.js) builds the object every controller
 * receives from an explicit whitelist and never spreads `req`, so that
 * property was always `undefined` in a real request and the call was dead
 * code end to end (see .superpowers/sdd/task-7-report.md, Critical 1: five
 * consecutive SUCCESSFUL logins measured 200, 200, 429, 429, 429). These
 * tests were rewritten alongside that fix — the previous versions passed
 * against the broken mechanism because they hand-attached
 * `recordLoginSuccess` directly onto a fake `httpRequest`, bypassing
 * `makeControllerCallback` entirely, so they never actually exercised the
 * seam that was broken.
 */
test("login controller calls the injected recordSuccess, with httpRequest, once authServices.login actually succeeds", async () => {
  const authServices = {
    login: async () => ({ accessToken: "a", refreshToken: "r", user: { userId: "u-1" } }),
  };
  const validate = (body) => ({ email: body.email, password: body.password });
  const handleControllerError = () => ({ statusCode: 500, body: {} });

  let recordedWith = null;
  const controller = buildLoginController({
    authServices,
    validate,
    handleControllerError,
    recordSuccess: (httpRequest) => {
      recordedWith = httpRequest;
    },
  });

  const request = { body: { email: "a@b.co", password: "secret" }, headers: {}, ip: "203.0.113.5" };
  const response = await controller(request);

  assert.equal(response.statusCode, 200);
  assert.equal(recordedWith, request, "recordSuccess must be called with the httpRequest object itself");
});

test("login controller does not call recordSuccess when authServices.login throws", async () => {
  const authServices = {
    login: async () => {
      throw new Error("Email or password is incorrect.");
    },
  };
  const validate = (body) => ({ email: body.email, password: body.password });
  const handleControllerError = () => ({
    statusCode: 401,
    body: { success: false, message: "Email or password is incorrect.", error: { code: "AUTHENTICATION_ERROR" } },
  });

  let recordCalled = false;
  const controller = buildLoginController({
    authServices,
    validate,
    handleControllerError,
    recordSuccess: () => {
      recordCalled = true;
    },
  });

  const response = await controller({
    body: { email: "a@b.co", password: "wrong" },
    headers: {},
    ip: "203.0.113.5",
  });

  assert.equal(response.statusCode, 401);
  assert.equal(recordCalled, false, "a failed login must not credit the caller's rate-limit counters");
});

test("login controller tolerates a missing recordSuccess dependency (e.g. exercised directly, with no rate limiter wired up)", async () => {
  const authServices = {
    login: async () => ({ accessToken: "a", refreshToken: "r", user: { userId: "u-1" } }),
  };
  const validate = (body) => ({ email: body.email, password: body.password });
  const handleControllerError = () => ({ statusCode: 500, body: {} });

  const controller = buildLoginController({ authServices, validate, handleControllerError });

  const response = await controller({
    body: { email: "a@b.co", password: "secret" },
    headers: {},
    ip: "203.0.113.5",
  });

  assert.equal(response.statusCode, 200);
});

test("me controller returns the caller's actor snapshot and permissions with no use case and nothing that can throw", async () => {
  // handleControllerError is not even passed here: me.js's simplified body
  // is a plain object literal, so there is nothing for it to catch.
  const controller = buildMeController({});
  const response = await controller({
    user: { userId: "u-1", fullName: "Grace Mushi", email: "grace@example.org" },
    permissions: ["asset:read"],
  });

  assert.deepEqual(response, {
    statusCode: 200,
    body: {
      success: true,
      message: "Current session retrieved successfully.",
      data: {
        user: { userId: "u-1", fullName: "Grace Mushi", email: "grace@example.org" },
        permissions: ["asset:read"],
      },
    },
  });
});
