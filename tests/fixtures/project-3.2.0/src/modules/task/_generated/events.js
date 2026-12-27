/* kimepop:generated — do not edit.
   Derived from task.spec.js. Re-run `kimepop generate` after changing it. */

/**
 * Domain events published by the Task module (§5.4, §12.5).
 *
 * Names follow <DOMAIN>_<ENTITY>_<ACTION>. Use cases publish through these
 * constants; handlers subscribe to them. Never write the string inline.
 */
const TaskEvents = Object.freeze({
  CREATED: "DELIVERY_TASK_CREATED",
  BULK_CREATED: "DELIVERY_TASK_BULK_CREATED",
  UPDATED: "DELIVERY_TASK_UPDATED",
  BULK_UPDATED: "DELIVERY_TASK_BULK_UPDATED",
  ARCHIVED: "DELIVERY_TASK_ARCHIVED",
  BULK_ARCHIVED: "DELIVERY_TASK_BULK_ARCHIVED",
  RESTORED: "DELIVERY_TASK_RESTORED",
  BULK_RESTORED: "DELIVERY_TASK_BULK_RESTORED",
  DELETED: "DELIVERY_TASK_DELETED",
  BULK_DELETED: "DELIVERY_TASK_BULK_DELETED",
});

module.exports = { TaskEvents };
