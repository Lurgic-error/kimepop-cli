/**
 * Returns an archived milestone to service.
 *
 * Generated once from milestone.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildRestoreMilestone({
  milestoneRepository,
  makeMilestone,
  eventsHandler,
  MilestoneEvents,
  makeEvent,
  assertCanAccessMilestone,
  enforcePolicy,
  handleServiceError,
}) {
  return async function restoreMilestone({ milestoneId, actor, correlationId = null }) {
    try {
      const previous = await milestoneRepository.findById(milestoneId, { includeArchived: true });
      await enforcePolicy(assertCanAccessMilestone(actor, previous), "You may not access this milestone.");
      const restoredEntity = makeMilestone(previous).restore(actor);

      const restored = await milestoneRepository.restoreById(milestoneId, restoredEntity.toObject());

      eventsHandler.publish(
        MilestoneEvents.RESTORED,
        makeEvent({
          eventName: MilestoneEvents.RESTORED,
          actor,
          entity: restored,
          previous,
          correlationId,
        })
      );

      return restored;
    } catch (error) {
      return handleServiceError(error, "Could not restore the milestone");
    }
  };
};
