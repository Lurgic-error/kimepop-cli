/* kimepop:generated — do not edit.
   Derived from sale.spec.js. Re-run `kimepop generate` after changing it. */

/**
 * Domain events published by the Sale module (§5.4, §12.5).
 *
 * Names follow <DOMAIN>_<ENTITY>_<ACTION>. Use cases publish through these
 * constants; handlers subscribe to them. Never write the string inline.
 */
const SaleEvents = Object.freeze({
  CREATED: "BILLING_SALE_CREATED",
  BULK_CREATED: "BILLING_SALE_BULK_CREATED",
  UPDATED: "BILLING_SALE_UPDATED",
  BULK_UPDATED: "BILLING_SALE_BULK_UPDATED",
  ARCHIVED: "BILLING_SALE_ARCHIVED",
  BULK_ARCHIVED: "BILLING_SALE_BULK_ARCHIVED",
  RESTORED: "BILLING_SALE_RESTORED",
  BULK_RESTORED: "BILLING_SALE_BULK_RESTORED",
  DELETED: "BILLING_SALE_DELETED",
  BULK_DELETED: "BILLING_SALE_BULK_DELETED",
});

module.exports = { SaleEvents };
