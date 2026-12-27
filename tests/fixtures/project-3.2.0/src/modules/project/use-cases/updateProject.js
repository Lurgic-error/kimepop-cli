/**
 * Updates a project. Loads the record first so lifecycle rules and required fields are enforced (§9.3).
 *
 * Generated once from project.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildUpdateProject({
  projectRepository,
  makeProject,
  eventsHandler,
  ProjectEvents,
  makeEvent,
  assertCanAccessProject,
  enforcePolicy,
  handleServiceError,
}) {
  return async function updateProject({ projectId, actor, changes, correlationId = null }) {
    try {
      // Load archived records too, so the entity can reject the update with
      // "is archived" rather than the repository reporting a bare 404.
      const previous = await projectRepository.findById(projectId, { includeArchived: true });
      await enforcePolicy(assertCanAccessProject(actor, previous), "You may not access this project.");

      // Rebuild the entity from what is stored, then apply the change set —
      // never construct an entity from partial input (§9.3).
      const updatedEntity = makeProject(previous).update(changes, actor);

      const updated = await projectRepository.updateById(projectId, updatedEntity.toObject(), {
        // §7.4 — refuse the write if another request moved the record on.
        expectedVersion: previous.version,
      });

      eventsHandler.publish(
        ProjectEvents.UPDATED,
        makeEvent({
          eventName: ProjectEvents.UPDATED,
          actor,
          entity: updated,
          previous,
          changes,
          correlationId,
        })
      );

      return updated;
    } catch (error) {
      return handleServiceError(error, "Could not update the project");
    }
  };
};
