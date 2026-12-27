const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const request = require("supertest");

const makeAuthRoutes = require("../templates/presets/iam/auth/routes/authRoutes");
const { makeControllerCallback } = require("../templates/core/utils/controllerCallback");
const { makeLoginRateLimiter } = require("../templates/presets/iam/auth/rateLimit");
const buildLoginController = require("../templates/presets/iam/auth/controllers/login");

/** Stand-in controllers that record what reached them. */
function stubControllers(seen) {
  const record = (name) => async (httpRequest) => {
    seen.push({ name, user: httpRequest.user, body: httpRequest.body });
    return { statusCode: 200, body: { success: true, message: name } };
  };
  return {
    login: record("login"),
    refresh: record("refresh"),
    logout: record("logout"),
    me: record("me"),
    changePassword: record("changePassword"),
  };
}

/** `authenticate` that rejects unless a header is present. */
function fakeAuthenticate(req, res, next) {
  if (req.get("x-test-user")) {
    req.user = { userId: req.get("x-test-user"), permissions: [] };
    return next();
  }
  return res.status(401).json({
    success: false,
    message: "Authentication required.",
    error: { code: "AUTHENTICATION_ERROR", details: [] },
  });
}

function mount(seen, { rateLimitLogin, controllers } = {}) {
  const app = express();
  app.use(express.json());
  app.use(
    "/api/v1/auth",
    makeAuthRoutes({
      controllers: controllers || stubControllers(seen),
      makeControllerCallback,
      authenticate: fakeAuthenticate,
      ...(rateLimitLogin ? { rateLimitLogin } : {}),
    })
  );
  return app;
}

const UNAUTHENTICATED = [
  ["post", "/api/v1/auth/login"],
  ["post", "/api/v1/auth/refresh"],
];
const AUTHENTICATED = [
  ["post", "/api/v1/auth/logout"],
  ["get", "/api/v1/auth/me"],
  ["post", "/api/v1/auth/change-password"],
];

test.describe("routes that must be reachable without a token", () => {
  for (const [method, url] of UNAUTHENTICATED) {
    test(`${method.toUpperCase()} ${url}`, async () => {
      const seen = [];
      const res = await request(mount(seen))[method](url).send({});
      assert.notEqual(res.status, 401, "login and refresh cannot require a token");
      assert.equal(res.status, 200);
      assert.equal(seen.length, 1, "the controller must actually run");
    });
  }
});

test.describe("routes that must require a token", () => {
  for (const [method, url] of AUTHENTICATED) {
    test(`${method.toUpperCase()} ${url}`, async () => {
      const seen = [];
      const app = mount(seen);

      const anonymous = await request(app)[method](url).send({});
      assert.equal(anonymous.status, 401, `${url} must not be open`);
      assert.equal(seen.length, 0, "the controller must not run");

      const signedIn = await request(app)
        [method](url)
        .set("x-test-user", "u-1")
        .send({});
      assert.equal(signedIn.status, 200);
      assert.equal(seen[0].user.userId, "u-1", "the actor must reach the controller");
    });
  }
});

test("no route other than the five is registered", async () => {
  const router = makeAuthRoutes({
    controllers: stubControllers([]),
    makeControllerCallback,
    authenticate: fakeAuthenticate,
  });

  const registered = router.stack
    .filter((layer) => layer.route)
    .map((layer) => [Object.keys(layer.route.methods)[0], layer.route.path])
    .sort();

  assert.deepEqual(registered, [
    ["get", "/me"],
    ["post", "/change-password"],
    ["post", "/login"],
    ["post", "/logout"],
    ["post", "/refresh"],
  ]);
});

test("a credential never reaches the controller's actor snapshot", async () => {
  const seen = [];
  await request(mount(seen))
    .post("/api/v1/auth/login")
    .send({ email: "a@b.co", password: "correct horse battery staple" });

  assert.equal(seen[0].user, null, "no authenticated actor on an anonymous route");
  assert.equal(seen[0].body.password, "correct horse battery staple", "body reaches it");
});

/**
 * Important 4 review finding: deleting `rateLimitLogin` from the `/login`
 * route left the whole suite green, because nothing anywhere drove the real
 * router past the ceiling, and nothing drove the real login controller
 * through the real limiter either. These two tests close both gaps.
 */

test("Important 4 — firing past the ceiling at the real router returns 429 with the standard envelope", async () => {
  const seen = [];
  const limiter = makeLoginRateLimiter({ maxAttempts: 1, ipMaxAttempts: 1000 });
  const app = mount(seen, { rateLimitLogin: limiter });

  const first = await request(app).post("/api/v1/auth/login").send({ email: "ceiling@example.com" });
  assert.equal(first.status, 200);

  const second = await request(app).post("/api/v1/auth/login").send({ email: "ceiling@example.com" });
  assert.equal(second.status, 429, "the request over the ceiling must be refused by the REAL router, not a stub");
  assert.equal(second.body.success, false);
  assert.equal(second.body.error.code, "RATE_LIMITED");
  assert.equal(
    seen.filter((entry) => entry.name === "login").length,
    1,
    "the refused request must never reach the controller"
  );
});

test("Important 4 (Critical 1 regression guard) — a successful login through the real controller credits the caller's own rate-limit counters", async () => {
  // Deliberately routes through the REAL login controller (controllers/login.js)
  // with a fake authServices (a real DB round trip is out of scope for a
  // route test) and the REAL rateLimit.js middleware + the REAL
  // makeControllerCallback adapter — the exact seam Critical 1 broke, since
  // makeControllerCallback's whitelist never carries a property attached to
  // the raw Express req through to the controller.
  //
  // This must fail before the Critical 1 fix (login.js reading
  // `httpRequest.recordLoginSuccess?.()`, which controllerCallback never
  // populates) and pass after it (login.js calling an injected
  // `recordSuccess(httpRequest)` instead) — verified by hand in both
  // directions; see the task report.
  const limiter = makeLoginRateLimiter({ maxAttempts: 1, ipMaxAttempts: 1000 });
  const realLogin = buildLoginController({
    authServices: {
      login: async () => ({ accessToken: "a", refreshToken: "r", user: { userId: "u-1" } }),
    },
    validate: (body) => ({ email: body.email, password: body.password }),
    handleControllerError: () => ({
      statusCode: 500,
      body: { success: false, message: "boom", error: { code: "SYSTEM_ERROR", details: [] } },
    }),
    recordSuccess: limiter.recordSuccess,
  });

  const seen = [];
  const controllers = { ...stubControllers(seen), login: realLogin };
  const app = mount(seen, { rateLimitLogin: limiter, controllers });

  const first = await request(app)
    .post("/api/v1/auth/login")
    .send({ email: "credit@example.com", password: "whatever" });
  assert.equal(first.status, 200, "the real login controller succeeds");

  // maxAttempts is 1: without Critical 1's fix, the successful login above
  // never actually credits this (ip, email) pair's counter (the middleware's
  // req.recordLoginSuccess hook is never reachable through
  // makeControllerCallback), so this second request would be refused.
  const second = await request(app)
    .post("/api/v1/auth/login")
    .send({ email: "credit@example.com", password: "whatever" });
  assert.equal(
    second.status,
    200,
    "recordSuccess must have credited the pair back after the first successful login"
  );
});
