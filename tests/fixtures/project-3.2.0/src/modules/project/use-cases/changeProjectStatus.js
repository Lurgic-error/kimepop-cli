/**
 * Moves a project to another status through the entity's transition table (§6.4).
 *
 * Generated once from project.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildChangeProjectStatus({
  projectRepository,
  makeProject,
  eventsHandler,
  ProjectEvents,
  makeEvent,
  assertCanAccessProject,
  enforcePolicy,
  handleServiceError,
}) {
  return async function changeProjectStatus({ projectId, actor, status, reason = null, correlationId = null }) {
    try {
      const previous = await projectRepository.findById(projectId);
      await enforcePolicy(assertCanAccessProject(actor, previous), "You may not access this project.");

      // The entity refuses a transition its table does not allow.
      const entity = makeProject(previous).changeStatus(status, actor, reason);

      const updated = await projectRepository.updateById(projectId, entity.toObject(), {
        // §7.4 — refuse the write if another request moved the record on.
        expectedVersion: previous.version,
      });

      eventsHandler.publish(
        ProjectEvents.STATUS_CHANGED,
        makeEvent({
          eventName: ProjectEvents.STATUS_CHANGED,
          actor,
          entity: updated,
          previous,
          reason,
          metadata: { previousStatus: previous.status, status },
          correlationId,
        })
      );

      return updated;
    } catch (error) {
      return handleServiceError(error, "Could not change the project status");
    }
  };
};
