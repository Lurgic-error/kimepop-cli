const {
  eventsHandler,
  makeEvent,
  handleServiceError,
} = require("../../../core");
const { logger } = require("../../../core/logging/logger");
const { config } = require("../../../config");
const { userRepository } = require("../../users/repositories");
const { userServices } = require("../../users/use-cases");
const { sessionRepository } = require("../../sessions/repositories");
const { makeSession } = require("../../sessions/entities");
const { roleRepository } = require("../../roles/repositories");
const { AuthEvents } = require("../events");
const buildLogin = require("./login");
const buildRefreshSession = require("./refreshSession");
const buildLogout = require("./logout");
const buildChangePassword = require("./changePassword");
const { buildLoadRoleCatalogue } = require("../roleCatalogue");

/**
 * Auth use-case composition (§9).
 *
 * Recheck grants at every token issuance, including revocations. Concurrent
 * login requests can still share an in-flight read of the catalogue.
 */
const loadRoleCatalogue = buildLoadRoleCatalogue({ roleRepository, ttlMs: 0 });

const baseDeps = {
  userRepository,
  sessionRepository,
  makeSession,
  eventsHandler,
  AuthEvents,
  makeEvent,
  handleServiceError,
  config,
};

async function login(input) {
  try {
    const roleCatalogue = await loadRoleCatalogue();
    return await buildLogin({ ...baseDeps, roleCatalogue })(input);
  } catch (error) {
    // buildLogin already normalises its own failures through
    // handleServiceError; this catch exists for what happens before it is
    // even called — a roles-collection read failing inside
    // loadRoleCatalogue() — so that escapes the §14 taxonomy too, rather
    // than surfacing as a raw, unmapped error.
    return handleServiceError(error, "Sign-in failed");
  }
}

async function refreshSession(input) {
  try {
    const roleCatalogue = await loadRoleCatalogue();
    return await buildRefreshSession({ ...baseDeps, roleCatalogue })(input);
  } catch (error) {
    return handleServiceError(error, "Could not refresh the session");
  }
}

const logout = buildLogout(baseDeps);

const changePassword = buildChangePassword({
  userServices,
  sessionRepository,
  eventsHandler,
  AuthEvents,
  makeEvent,
  logger,
});

const authServices = Object.freeze({ login, refreshSession, logout, changePassword });

module.exports = { authServices };
