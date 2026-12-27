/**
 * Permanently deletes a role. Restricted (§15.5) — prefer archiveRole.
 *
 * Generated once from role.spec.js and then yours to edit.
 *
 * Override of the generated use case: role.spec.js's own comment says "a
 * system role cannot be deleted" and marks `isSystem` internal, but nothing
 * generated from a field spec enforces that claim — a field spec can only
 * say what a client may set, not what a use case must refuse to do. This is
 * exactly the kind of business rule CLAUDE.md §6.4 calls out as the
 * developer's job, so it is enforced here rather than in the repository or
 * the entity, mirroring how the users overrides layer business rules onto
 * generated CRUD.
 */
module.exports = function buildDeleteRole({
  roleRepository,
  eventsHandler,
  RoleEvents,
  makeEvent,
  assertCanAccessRole,
  enforcePolicy,
  handleServiceError,
  BusinessRuleError,
}) {
  return async function deleteRole({ roleId, actor, reason, correlationId = null }) {
    try {
      // Read first: the audit record captures what was targeted, and the
      // isSystem check needs the stored value — a request body can never
      // set or clear isSystem, since role.spec.js marks it internal.
      const previous = await roleRepository.findById(roleId, { includeArchived: true });
      await enforcePolicy(assertCanAccessRole(actor, previous), "You may not access this role.");

      if (previous.isSystem) {
        throw new BusinessRuleError("A system role cannot be deleted.", [
          { roleId, name: previous.name },
        ]);
      }

      const result = await roleRepository.deleteById(roleId);

      eventsHandler.publish(
        RoleEvents.DELETED,
        makeEvent({
          eventName: RoleEvents.DELETED,
          actor,
          entity: null,
          previous,
          reason,
          correlationId,
        })
      );

      return result;
    } catch (error) {
      return handleServiceError(error, "Could not delete the role");
    }
  };
};
