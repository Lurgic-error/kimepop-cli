/**
 * Returns an archived project to service.
 *
 * Generated once from project.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildRestoreProject({
  projectRepository,
  makeProject,
  eventsHandler,
  ProjectEvents,
  makeEvent,
  assertCanAccessProject,
  enforcePolicy,
  handleServiceError,
}) {
  return async function restoreProject({ projectId, actor, correlationId = null }) {
    try {
      const previous = await projectRepository.findById(projectId, { includeArchived: true });
      await enforcePolicy(assertCanAccessProject(actor, previous), "You may not access this project.");
      const restoredEntity = makeProject(previous).restore(actor);

      const restored = await projectRepository.restoreById(projectId, restoredEntity.toObject());

      eventsHandler.publish(
        ProjectEvents.RESTORED,
        makeEvent({
          eventName: ProjectEvents.RESTORED,
          actor,
          entity: restored,
          previous,
          correlationId,
        })
      );

      return restored;
    } catch (error) {
      return handleServiceError(error, "Could not restore the project");
    }
  };
};
