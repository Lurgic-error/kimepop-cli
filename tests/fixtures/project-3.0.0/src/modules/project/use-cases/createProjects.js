/**
 * Creates many projects in one write.
 *
 * Generated once from project.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildCreateProjects({
  projectRepository,
  makeProject,
  eventsHandler,
  ProjectEvents,
  makeEvent,
  handleServiceError,
}) {
  return async function createProjects({ actor, items, correlationId = null }) {
    try {
      const entities = items.map((data) =>
        makeProject({ ...data, createdBy: actor, lastModifiedBy: actor }).toObject()
      );
      const created = await projectRepository.createMany(entities);

      eventsHandler.publish(
        ProjectEvents.BULK_CREATED,
        makeEvent({
          eventName: ProjectEvents.BULK_CREATED,
          actor,
          entity: null,
          metadata: { count: created.length },
          correlationId,
        })
      );

      return created;
    } catch (error) {
      return handleServiceError(error, "Could not create the projects");
    }
  };
};
