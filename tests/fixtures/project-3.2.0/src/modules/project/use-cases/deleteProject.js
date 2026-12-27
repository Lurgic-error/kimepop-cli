/**
 * Permanently deletes a project. Restricted (§15.5) — prefer archiveProject.
 *
 * Generated once from project.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildDeleteProject({
  projectRepository,
  makeProject,
  eventsHandler,
  ProjectEvents,
  makeEvent,
  assertCanAccessProject,
  enforcePolicy,
  handleServiceError,
}) {
  return async function deleteProject({ projectId, actor, reason, correlationId = null }) {
    try {
      // Read first so the audit record captures what was destroyed.
      const previous = await projectRepository.findById(projectId, { includeArchived: true });
      await enforcePolicy(assertCanAccessProject(actor, previous), "You may not access this project.");
      const result = await projectRepository.deleteById(projectId);

      eventsHandler.publish(
        ProjectEvents.DELETED,
        makeEvent({
          eventName: ProjectEvents.DELETED,
          actor,
          entity: null,
          previous,
          reason,
          correlationId,
        })
      );

      return result;
    } catch (error) {
      return handleServiceError(error, "Could not delete the project");
    }
  };
};
