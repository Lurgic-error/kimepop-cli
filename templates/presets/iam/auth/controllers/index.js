const { handleControllerError } = require("../../../core");
const { ACCESS_TOKEN_TTL } = require("../../../core/iam");
const { authServices } = require("../use-cases");
const { validateChangePassword } = require("../../users/validators");
const { validateLogin, validateRefresh, validateLogout } = require("../validators");
const { defaultLoginRateLimiter } = require("../rateLimit");

/**
 * Controller composition (§10) for the auth module.
 *
 * Hand-wired rather than generated — there is no auth.spec.js for a
 * generator to read — but each controller still gets exactly one use case
 * (or, for `me`, no use case at all) and one validator, nothing else, the
 * same discipline generators/controllers.js enforces for spec-driven
 * modules.
 *
 * `changePassword` is wired to `authServices.changePassword` (this module's
 * own use case, which orchestrates the users module's password write and
 * the sessions module's revocation — see use-cases/changePassword.js) and
 * to the users module's own `validateChangePassword` (Task 5) rather than a
 * second copy of it here — see ../validators/index.js for why. It no
 * longer takes `userServices`/`sessionRepository` directly: §10.1 forbids a
 * controller reaching into a repository, and the use case is now what owns
 * both writes.
 *
 * `accessTokenTtlMinutes` is parsed once, here at the composition root,
 * from `core/iam`'s own `ACCESS_TOKEN_TTL` constant (jsonwebtoken's "15m"
 * shorthand) — not restated as a literal in the controller itself — and
 * injected into `changePassword` so its response can honestly state how
 * long the caller's own access token remains valid after every OTHER
 * session is revoked (Minor review fix — see changePassword.js's doc
 * comment).
 *
 * `login` receives `defaultLoginRateLimiter.recordSuccess` (`../rateLimit.js`)
 * as its `recordSuccess` dependency. `defaultLoginRateLimiter` is the same
 * single instance `../routes/authRoutes.js` mounts on `/login` by default —
 * sharing one instance between the middleware that charges the counters and
 * the controller that credits them back is what makes a successful login
 * actually free up the caller's own budget (see login.js's and
 * rateLimit.js's doc comments for the bug this closes).
 */
const ACCESS_TOKEN_TTL_MINUTES = parseInt(ACCESS_TOKEN_TTL, 10);

const authControllers = Object.freeze({
  login: require("./login")({
    authServices,
    validate: validateLogin,
    handleControllerError,
    recordSuccess: defaultLoginRateLimiter.recordSuccess,
  }),
  refresh: require("./refresh")({
    authServices,
    validate: validateRefresh,
    handleControllerError,
  }),
  logout: require("./logout")({
    authServices,
    validate: validateLogout,
    handleControllerError,
  }),
  me: require("./me")(),
  changePassword: require("./changePassword")({
    authServices,
    validate: validateChangePassword,
    handleControllerError,
    accessTokenTtlMinutes: ACCESS_TOKEN_TTL_MINUTES,
  }),
});

module.exports = { authControllers };
