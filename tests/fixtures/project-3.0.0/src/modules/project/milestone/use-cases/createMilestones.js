/**
 * Creates many milestones in one write.
 *
 * Generated once from milestone.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildCreateMilestones({
  milestoneRepository,
  makeMilestone,
  eventsHandler,
  MilestoneEvents,
  makeEvent,
  handleServiceError,
}) {
  return async function createMilestones({ actor, items, correlationId = null }) {
    try {
      const entities = items.map((data) =>
        makeMilestone({ ...data, createdBy: actor, lastModifiedBy: actor }).toObject()
      );
      const created = await milestoneRepository.createMany(entities);

      eventsHandler.publish(
        MilestoneEvents.BULK_CREATED,
        makeEvent({
          eventName: MilestoneEvents.BULK_CREATED,
          actor,
          entity: null,
          metadata: { count: created.length },
          correlationId,
        })
      );

      return created;
    } catch (error) {
      return handleServiceError(error, "Could not create the milestones");
    }
  };
};
