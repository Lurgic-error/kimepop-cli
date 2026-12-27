/* kimepop:generated — do not edit.
   Derived from invoice.spec.js. Re-run `kimepop generate` after changing it. */

/**
 * Domain events published by the Invoice module (§5.4, §12.5).
 *
 * Names follow <DOMAIN>_<ENTITY>_<ACTION>. Use cases publish through these
 * constants; handlers subscribe to them. Never write the string inline.
 */
const InvoiceEvents = Object.freeze({
  CREATED: "BILLING_INVOICE_CREATED",
  BULK_CREATED: "BILLING_INVOICE_BULK_CREATED",
  UPDATED: "BILLING_INVOICE_UPDATED",
  BULK_UPDATED: "BILLING_INVOICE_BULK_UPDATED",
  ARCHIVED: "BILLING_INVOICE_ARCHIVED",
  BULK_ARCHIVED: "BILLING_INVOICE_BULK_ARCHIVED",
  RESTORED: "BILLING_INVOICE_RESTORED",
  BULK_RESTORED: "BILLING_INVOICE_BULK_RESTORED",
  STATUS_CHANGED: "BILLING_INVOICE_STATUS_CHANGED",
  DELETED: "BILLING_INVOICE_DELETED",
  BULK_DELETED: "BILLING_INVOICE_BULK_DELETED",
});

module.exports = { InvoiceEvents };
