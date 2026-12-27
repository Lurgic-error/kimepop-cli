/**
 * Creates a milestone and publishes MilestoneEvents.CREATED after it persists.
 *
 * Generated once from milestone.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildCreateMilestone({
  milestoneRepository,
  projectRepository,
  makeMilestone,
  eventsHandler,
  MilestoneEvents,
  makeEvent,
  BusinessRuleError,
  ValidationError,
  handleServiceError,
}) {
  // The parent this record belongs to must exist before it is created.
  async function assertParentExists(id) {
    // Only a plain id reaches the lookup: an object here (e.g. { $regex })
    // would become a query operator and probe for records that exist.
    if (typeof id !== "string" || id === "") {
      throw new ValidationError("project must be a non-empty string.", ["project"]);
    }
    try {
      await projectRepository.findById(id);
    } catch (error) {
      if (error?.name === "NotFoundError") {
        throw new BusinessRuleError(`project ${id} does not exist.`, ["project"]);
      }
      throw error;
    }
  }

  return async function createMilestone({ actor, data, correlationId = null }) {
    try {
      await assertParentExists(data.project);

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
