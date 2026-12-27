/**
 * Creates a project and publishes ProjectEvents.CREATED after it persists.
 *
 * Generated once from project.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildCreateProject({
  projectRepository,
  makeProject,
  eventsHandler,
  ProjectEvents,
  makeEvent,
  handleServiceError,
}) {
  return async function createProject({ actor, data, correlationId = null }) {
    try {
      const entity = makeProject({ ...data, createdBy: actor, lastModifiedBy: actor });
      const created = await projectRepository.create(entity.toObject());

      // §9.6 — publish only after persistence succeeds.
      eventsHandler.publish(
        ProjectEvents.CREATED,
        makeEvent({
          eventName: ProjectEvents.CREATED,
          actor,
          entity: created,
          correlationId,
        })
      );

      return created;
    } catch (error) {
      return handleServiceError(error, "Could not create the project");
    }
  };
};
