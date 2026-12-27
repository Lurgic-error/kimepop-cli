const {
  eventsHandler,
  makeEvent,
  enforcePolicy,
  handleServiceError,
  BusinessRuleError,
} = require("../../../core");
const { roleRepository } = require("../repositories");
const { makeRole } = require("../entities");
const { RoleEvents } = require("../events");
const { assertCanAccessRole } = require("../policies");
const { resolveReferences, resolveReferencesMany } = require("../_generated/references");
const { assertNotReferenced } = require("../_generated/referencedBy");

/**
 * Use-case composition (§9). Dependencies are injected here so each use case
 * stays a pure function of what it is given and can be tested in isolation.
 *
 * Override of the generated barrel: identical to what `kimepop generate`
 * would produce, except `deleteRole` also receives `BusinessRuleError` so it
 * can refuse to delete a system role (see deleteRole.js).
 *
 * The derived reference functions (design §2) are injected unconditionally:
 * they are no-ops until a ref is involved, and a project whose modules
 * declare `ref(role)` needs archiveRole and deleteRole to refuse while
 * records still point at the role.
 */
const baseDeps = {
  roleRepository,
  makeRole,
  eventsHandler,
  RoleEvents,
  makeEvent,
  assertCanAccessRole,
  enforcePolicy,
  handleServiceError,
  resolveReferences,
  resolveReferencesMany,
  assertNotReferenced,
};

const findRole = require("./findRole")({ roleRepository, assertCanAccessRole, enforcePolicy, handleServiceError });
const listRoles = require("./listRoles")({ roleRepository, assertCanAccessRole, enforcePolicy, handleServiceError });
const createRole = require("./createRole")(baseDeps);
const updateRole = require("./updateRole")(baseDeps);
const archiveRole = require("./archiveRole")(baseDeps);
const restoreRole = require("./restoreRole")(baseDeps);
const deleteRole = require("./deleteRole")({ ...baseDeps, BusinessRuleError });

const roleServices = Object.freeze({
  findRole,
  listRoles,
  createRole,
  updateRole,
  archiveRole,
  restoreRole,
  deleteRole,
});

module.exports = { roleServices };
