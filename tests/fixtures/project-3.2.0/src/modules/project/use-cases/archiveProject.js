/**
 * Archives a project (§24 — preserve rather than delete).
 *
 * Generated once from project.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildArchiveProject({
  projectRepository,
  makeProject,
  eventsHandler,
  ProjectEvents,
  makeEvent,
  assertCanAccessProject,
  enforcePolicy,
  handleServiceError,
}) {
  return async function archiveProject({ projectId, actor, reason, correlationId = null }) {
    try {
      const previous = await projectRepository.findById(projectId);
      await enforcePolicy(assertCanAccessProject(actor, previous), "You may not access this project.");
      const archivedEntity = makeProject(previous).archive(actor, reason);

      const archived = await projectRepository.archiveById(projectId, archivedEntity.toObject(), {
        expectedVersion: previous.version,
      });

      eventsHandler.publish(
        ProjectEvents.ARCHIVED,
        makeEvent({
          eventName: ProjectEvents.ARCHIVED,
          actor,
          entity: archived,
          previous,
          reason,
          correlationId,
        })
      );

      return archived;
    } catch (error) {
      return handleServiceError(error, "Could not archive the project");
    }
  };
};
