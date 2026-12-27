const generated = require("../_generated/events");

/**
 * Domain events. Lifecycle names are derived from the spec; declare custom
 * business events here, e.g.
 *
 *   const CUSTOM = Object.freeze({ SUBMITTED: "INVOICE_SUBMITTED" });
 */
module.exports = {
  InvoiceEvents: Object.freeze({ ...generated.InvoiceEvents }),
};
