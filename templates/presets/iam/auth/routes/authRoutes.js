const express = require("express");
const { defaultLoginRateLimiter } = require("../rateLimit");

/**
 * The auth routes are hand-written, and that is deliberate.
 *
 * `buildMakeRoutes` derives paths from CRUD controller-key prefixes and
 * attaches `authenticate` to every route it registers. Neither fits here:
 * `login` and `refresh` must be reachable WITHOUT a token, and none of these
 * five map onto list/find/create/update/archive/restore/delete.
 *
 * This is the one deliberate exception to "routes are derived" in the whole
 * framework. If you add a route here, decide explicitly which side of the
 * authentication line it belongs on.
 *
 * `/login` alone also carries a rate limiter (see ../rateLimit.js). It adds
 * to, not replaces, `use-cases/login.js`'s own account-level lockout — see
 * rateLimit.js's top-of-file comment for the honest division of labor
 * between the two.
 *
 * `rateLimitLogin` defaults to `defaultLoginRateLimiter`, the single
 * instance `../rateLimit.js` exports and `../controllers/index.js` also
 * injects into the login controller's `recordSuccess` dependency. Sharing
 * one instance between the middleware here and the controller it runs in
 * front of is what lets a successful login credit back the same counters
 * this middleware charged (see the login rate-limit regression tests). A test that needs an isolated
 * limiter should pass its own `rateLimitLogin` explicitly rather than rely
 * on this default.
 */
module.exports = function makeAuthRoutes({
  controllers,
  makeControllerCallback,
  authenticate,
  rateLimitLogin = defaultLoginRateLimiter,
}) {
  if (!controllers) throw new Error("makeAuthRoutes requires controllers");
  if (!makeControllerCallback) {
    throw new Error("makeAuthRoutes requires makeControllerCallback");
  }
  if (typeof authenticate !== "function") {
    throw new Error("makeAuthRoutes requires authenticate");
  }

  const router = express.Router();

  router.get("/me", authenticate, makeControllerCallback(controllers.me));
  if (process.env.KIMEPOP_ACCOUNT_POLICY !== undefined) {
    return require("../account-policy/routes")(router, authenticate, rateLimitLogin);
  }

  /* ---------- anonymous ---------- */
  router.post("/login", rateLimitLogin, makeControllerCallback(controllers.login));
  router.post("/refresh", makeControllerCallback(controllers.refresh));

  /* ---------- authenticated ---------- */
  router.post("/logout", authenticate, makeControllerCallback(controllers.logout));
  router.post(
    "/change-password",
    authenticate,
    makeControllerCallback(controllers.changePassword)
  );

  return router;
};
