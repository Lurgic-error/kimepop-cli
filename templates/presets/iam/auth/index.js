const makeAuthRoutes = require("./routes/authRoutes");
const { authControllers } = require("./controllers");
const makeAuthHandlers = require("./handlers/authHandlers");
const { AuthEvents } = require("./events");

/**
 * Composition root for the auth module.
 *
 * Unlike every other module `kimepop generate` produces, there is no
 * auth.spec.js behind this one — `commands/doctor.js`'s `collect()` skips
 * any module directory with no spec file, so this module is invisible to
 * `kimepop generate`/`doctor` drift checks. That is correct, not a gap:
 * there is no spec for it to drift from. What actually wires this module
 * into a running app is `src/modules/index.js`'s discovery of any directory
 * exporting a build function from its own index.js (see this module's
 * README for the full explanation of why the router is hand-written).
 */
module.exports = function buildAuthModule(deps = {}) {
  const routes = makeAuthRoutes({
    controllers: authControllers,
    makeControllerCallback: deps.makeControllerCallback,
    authenticate: deps.authenticate,
  });

  const handlers = makeAuthHandlers({ eventsHandler: deps.eventsHandler });

  return Object.freeze({
    basePath: "auth",
    routes,
    controllers: authControllers,
    handlers,
    events: AuthEvents,
  });
};
