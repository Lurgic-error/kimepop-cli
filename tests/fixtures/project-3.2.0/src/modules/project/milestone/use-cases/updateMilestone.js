/**
 * Updates a milestone. Loads the record first so lifecycle rules and required fields are enforced (§9.3).
 *
 * Generated once from milestone.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildUpdateMilestone({
  milestoneRepository,
  makeMilestone,
  eventsHandler,
  MilestoneEvents,
  makeEvent,
  assertCanAccessMilestone,
  enforcePolicy,
  handleServiceError,
}) {
  return async function updateMilestone({ milestoneId, actor, changes, correlationId = null }) {
    try {
      // Load archived records too, so the entity can reject the update with
      // "is archived" rather than the repository reporting a bare 404.
      const previous = await milestoneRepository.findById(milestoneId, { includeArchived: true });
      await enforcePolicy(assertCanAccessMilestone(actor, previous), "You may not access this milestone.");

      // Rebuild the entity from what is stored, then apply the change set —
      // never construct an entity from partial input (§9.3).
      const updatedEntity = makeMilestone(previous).update(changes, actor);

      const updated = await milestoneRepository.updateById(milestoneId, updatedEntity.toObject(), {
        // §7.4 — refuse the write if another request moved the record on.
        expectedVersion: previous.version,
      });

      eventsHandler.publish(
        MilestoneEvents.UPDATED,
        makeEvent({
          eventName: MilestoneEvents.UPDATED,
          actor,
          entity: updated,
          previous,
          changes,
          correlationId,
        })
      );

      return updated;
    } catch (error) {
      return handleServiceError(error, "Could not update the milestone");
    }
  };
};
