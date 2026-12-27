/**
 * Archives a milestone (§24 — preserve rather than delete).
 *
 * Generated once from milestone.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildArchiveMilestone({
  milestoneRepository,
  makeMilestone,
  eventsHandler,
  MilestoneEvents,
  makeEvent,
  assertCanAccessMilestone,
  enforcePolicy,
  handleServiceError,
}) {
  return async function archiveMilestone({ milestoneId, actor, reason, correlationId = null }) {
    try {
      const previous = await milestoneRepository.findById(milestoneId);
      await enforcePolicy(assertCanAccessMilestone(actor, previous), "You may not access this milestone.");
      const archivedEntity = makeMilestone(previous).archive(actor, reason);

      const archived = await milestoneRepository.archiveById(milestoneId, archivedEntity.toObject(), {
        expectedVersion: previous.version,
      });

      eventsHandler.publish(
        MilestoneEvents.ARCHIVED,
        makeEvent({
          eventName: MilestoneEvents.ARCHIVED,
          actor,
          entity: archived,
          previous,
          reason,
          correlationId,
        })
      );

      return archived;
    } catch (error) {
      return handleServiceError(error, "Could not archive the milestone");
    }
  };
};
