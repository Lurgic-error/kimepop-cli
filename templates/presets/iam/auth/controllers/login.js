/**
 * POST /auth/login — exchanges credentials for an access token and a
 * refresh session.
 *
 * Authored, not generated: login is not a CRUD action, so there is no
 * user.spec.js action this maps onto (§10). `httpRequest.user` is always
 * null here — this route runs before `authenticate` (see ../routes/authRoutes.js)
 * — which is exactly right: a login request has no actor yet.
 *
 * The plaintext password reaches this controller through `httpRequest.body`
 * and is handed straight to `authServices.login`. It is never logged here,
 * never echoed back, and `handleControllerError`'s own logging never
 * receives the body (§19.3).
 *
 * `recordSuccess` is injected, not read off `httpRequest` — a previous
 * version called `httpRequest.recordLoginSuccess?.()`, a hook the
 * `../rateLimit.js` middleware attached to the raw Express `req`. That
 * never worked in a real request: `makeControllerCallback`
 * (`core/utils/controllerCallback.js`) builds the object handed to every
 * controller from an explicit whitelist and never spreads `req`, so
 * `httpRequest.recordLoginSuccess` was always `undefined` in production —
 * confirmed end to end: five consecutive SUCCESSFUL logins produced `200, 200, 429, 429, 429`
 * because the caller's counters were never actually cleared. Widening
 * `controllerCallback`'s whitelist to carry the hook through would fix this
 * one route by widening core for every module (§3.2) — instead,
 * `recordSuccess` is injected the same way `authServices`/`validate`/
 * `handleControllerError` are, and called with the two fields it actually
 * needs (`ip`, `body.email`), both of which are already on the whitelist.
 * `../controllers/index.js` wires this to
 * `defaultLoginRateLimiter.recordSuccess` (`../rateLimit.js`) — the same
 * limiter instance `../routes/authRoutes.js` mounts on `/login` by default,
 * so the counters credited here are the counters that were actually
 * charged. `?.()` guards a controller exercised directly in a test with no
 * recordSuccess dependency supplied.
 */
module.exports = function buildLoginController({
  authServices,
  validate,
  handleControllerError,
  recordSuccess,
}) {
  return async function login(httpRequest) {
    try {
      const { email, password } = validate(httpRequest.body);

      const result = await authServices.login({
        email,
        password,
        ipAddress: httpRequest.ip,
        userAgent: httpRequest.headers["user-agent"],
        correlationId: httpRequest.correlationId,
      });

      recordSuccess?.(httpRequest);

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Signed in successfully.",
          data: result,
        },
      };
    } catch (error) {
      return handleControllerError(error, {
        log: httpRequest.log,
        correlationId: httpRequest.correlationId,
      });
    }
  };
};
