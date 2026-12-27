/* kimepop:generated — do not edit.
   Derived from milestone.spec.js. Re-run `kimepop generate` after changing it. */

/**
 * Domain events published by the Milestone module (§5.4, §12.5).
 *
 * Names follow <DOMAIN>_<ENTITY>_<ACTION>. Use cases publish through these
 * constants; handlers subscribe to them. Never write the string inline.
 */
const MilestoneEvents = Object.freeze({
  CREATED: "DELIVERY_MILESTONE_CREATED",
  BULK_CREATED: "DELIVERY_MILESTONE_BULK_CREATED",
  UPDATED: "DELIVERY_MILESTONE_UPDATED",
  BULK_UPDATED: "DELIVERY_MILESTONE_BULK_UPDATED",
  ARCHIVED: "DELIVERY_MILESTONE_ARCHIVED",
  BULK_ARCHIVED: "DELIVERY_MILESTONE_BULK_ARCHIVED",
  RESTORED: "DELIVERY_MILESTONE_RESTORED",
  BULK_RESTORED: "DELIVERY_MILESTONE_BULK_RESTORED",
  DELETED: "DELIVERY_MILESTONE_DELETED",
  BULK_DELETED: "DELIVERY_MILESTONE_BULK_DELETED",
});

module.exports = { MilestoneEvents };
