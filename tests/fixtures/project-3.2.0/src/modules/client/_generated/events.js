/* kimepop:generated — do not edit.
   Derived from client.spec.js. Re-run `kimepop generate` after changing it. */

/**
 * Domain events published by the Client module (§5.4, §12.5).
 *
 * Names follow <DOMAIN>_<ENTITY>_<ACTION>. Use cases publish through these
 * constants; handlers subscribe to them. Never write the string inline.
 */
const ClientEvents = Object.freeze({
  CREATED: "CRM_CLIENT_CREATED",
  BULK_CREATED: "CRM_CLIENT_BULK_CREATED",
  UPDATED: "CRM_CLIENT_UPDATED",
  BULK_UPDATED: "CRM_CLIENT_BULK_UPDATED",
  ARCHIVED: "CRM_CLIENT_ARCHIVED",
  BULK_ARCHIVED: "CRM_CLIENT_BULK_ARCHIVED",
  RESTORED: "CRM_CLIENT_RESTORED",
  BULK_RESTORED: "CRM_CLIENT_BULK_RESTORED",
  STATUS_CHANGED: "CRM_CLIENT_STATUS_CHANGED",
  DELETED: "CRM_CLIENT_DELETED",
  BULK_DELETED: "CRM_CLIENT_BULK_DELETED",
});

module.exports = { ClientEvents };
