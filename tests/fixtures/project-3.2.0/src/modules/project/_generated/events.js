/* kimepop:generated — do not edit.
   Derived from project.spec.js. Re-run `kimepop generate` after changing it. */

/**
 * Domain events published by the Project module (§5.4, §12.5).
 *
 * Names follow <DOMAIN>_<ENTITY>_<ACTION>. Use cases publish through these
 * constants; handlers subscribe to them. Never write the string inline.
 */
const ProjectEvents = Object.freeze({
  CREATED: "DELIVERY_PROJECT_CREATED",
  BULK_CREATED: "DELIVERY_PROJECT_BULK_CREATED",
  UPDATED: "DELIVERY_PROJECT_UPDATED",
  BULK_UPDATED: "DELIVERY_PROJECT_BULK_UPDATED",
  ARCHIVED: "DELIVERY_PROJECT_ARCHIVED",
  BULK_ARCHIVED: "DELIVERY_PROJECT_BULK_ARCHIVED",
  RESTORED: "DELIVERY_PROJECT_RESTORED",
  BULK_RESTORED: "DELIVERY_PROJECT_BULK_RESTORED",
  STATUS_CHANGED: "DELIVERY_PROJECT_STATUS_CHANGED",
  DELETED: "DELIVERY_PROJECT_DELETED",
  BULK_DELETED: "DELIVERY_PROJECT_BULK_DELETED",
});

module.exports = { ProjectEvents };
