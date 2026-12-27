/**
 * Permanently deletes a milestone. Restricted (§15.5) — prefer archiveMilestone.
 *
 * Generated once from milestone.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildDeleteMilestone({
  milestoneRepository,
  makeMilestone,
  eventsHandler,
  MilestoneEvents,
  makeEvent,
  assertCanAccessMilestone,
  enforcePolicy,
  handleServiceError,
}) {
  return async function deleteMilestone({ milestoneId, actor, reason, correlationId = null }) {
    try {
      // Read first so the audit record captures what was destroyed.
      const previous = await milestoneRepository.findById(milestoneId, { includeArchived: true });
      await enforcePolicy(assertCanAccessMilestone(actor, previous), "You may not access this milestone.");
      const result = await milestoneRepository.deleteById(milestoneId);

      eventsHandler.publish(
        MilestoneEvents.DELETED,
        makeEvent({
          eventName: MilestoneEvents.DELETED,
          actor,
          entity: null,
          previous,
          reason,
          correlationId,
        })
      );

      return result;
    } catch (error) {
      return handleServiceError(error, "Could not delete the milestone");
    }
  };
};
