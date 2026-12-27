const {
  eventsHandler,
  makeEvent,
  makeEventName,
  enforcePolicy,
  handleServiceError,
  AuthenticationError,
} = require("../../../core");
const { hashPassword, verifyPassword } = require("../../../core/iam");
const { userRepository } = require("../repositories");
const { makeUser } = require("../entities");
const { UserEvents: generatedUserEvents } = require("../events");
const { assertCanAccessUser } = require("../policies");
const { resolveReferences, resolveReferencesMany } = require("../_generated/references");
const { assertNotReferenced } = require("../_generated/referencedBy");

/**
 * Use-case composition (§9). Dependencies are injected here so each use case
 * stays a pure function of what it is given and can be tested in isolation.
 *
 * Override of the generated barrel (see the IAM preset's users override
 * README): the generated version injects { userRepository, makeUser,
 * eventsHandler, UserEvents, makeEvent, assertCanAccessUser,
 * enforcePolicy, handleServiceError }. createUser and changePassword also need
 * hashPassword/verifyPassword, and changePassword itself is not part of
 * user.spec.js's actions, so both are added here by hand rather than by
 * re-running the generator.
 *
 * The derived reference functions (design §2) are injected unconditionally:
 * they are no-ops until a ref is involved, and a project whose modules
 * declare `ref(user)` needs archiveUser to refuse while records still point
 * at the user.
 */

// events/index.js only re-exports the spec-derived CRUD events. Password
// change is not a CRUD action, so its event constant is added here, using
// the same <DOMAIN>_<ENTITY>_<ACTION> naming (§5.4) the generator uses.
const UserEvents = Object.freeze({
  ...generatedUserEvents,
  PASSWORD_CHANGED: makeEventName({
    domain: "iam",
    entity: "user",
    action: "PASSWORD_CHANGED",
  }),
});

const baseDeps = {
  userRepository,
  makeUser,
  eventsHandler,
  UserEvents,
  makeEvent,
  assertCanAccessUser,
  enforcePolicy,
  handleServiceError,
  hashPassword,
  verifyPassword,
  resolveReferences,
  resolveReferencesMany,
  assertNotReferenced,
};

const findUser = require("./findUser")({ userRepository, assertCanAccessUser, enforcePolicy, handleServiceError });
const listUsers = require("./listUsers")({ userRepository, assertCanAccessUser, enforcePolicy, handleServiceError });
const createUser = require("./createUser")(baseDeps);
const updateUser = require("./updateUser")(baseDeps);
const archiveUser = require("./archiveUser")(baseDeps);
const restoreUser = require("./restoreUser")(baseDeps);
const changeUserStatus = require("./changeUserStatus")(baseDeps);
const changePassword = require("./changePassword")({
  userRepository,
  hashPassword,
  verifyPassword,
  eventsHandler,
  UserEvents,
  makeEvent,
  handleServiceError,
  AuthenticationError,
});

const userServices = Object.freeze({
  findUser,
  listUsers,
  createUser,
  updateUser,
  archiveUser,
  restoreUser,
  changeUserStatus,
  changePassword,
});

module.exports = { userServices };
