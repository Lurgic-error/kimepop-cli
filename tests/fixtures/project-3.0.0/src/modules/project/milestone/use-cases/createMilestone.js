/**
 * Creates a milestone and publishes MilestoneEvents.CREATED after it persists.
 *
 * Generated once from milestone.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildCreateMilestone({
  milestoneRepository,
  makeMilestone,
  eventsHandler,
  MilestoneEvents,
  makeEvent,
  handleServiceError,
}) {
  return async function createMilestone({ actor, data, correlationId = null }) {
    try {
      const entity = makeMilestone({ ...data, createdBy: actor, lastModifiedBy: actor });
      const created = await milestoneRepository.create(entity.toObject());

      // §9.6 — publish only after persistence succeeds.
      eventsHandler.publish(
        MilestoneEvents.CREATED,
        makeEvent({
          eventName: MilestoneEvents.CREATED,
          actor,
          entity: created,
          correlationId,
        })
      );

      return created;
    } catch (error) {
      return handleServiceError(error, "Could not create the milestone");
    }
  };
};
