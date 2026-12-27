/**
 * Creates many milestones in one write.
 *
 * Generated once from milestone.spec.js and then yours to edit.
 * Re-running `kimepop generate` will not overwrite this file.
 */
module.exports = function buildCreateMilestones({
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

  return async function createMilestones({ actor, items, correlationId = null }) {
    try {
      // One lookup per distinct parent, not one per item.
      for (const parentId of new Set(items.map((item) => item.project))) {
        await assertParentExists(parentId);
      }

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
