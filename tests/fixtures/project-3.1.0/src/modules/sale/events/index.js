const generated = require("../_generated/events");

/**
 * Domain events. Lifecycle names are derived from the spec; declare custom
 * business events here, e.g.
 *
 *   const CUSTOM = Object.freeze({ SUBMITTED: "SALE_SUBMITTED" });
 */
module.exports = {
  SaleEvents: Object.freeze({ ...generated.SaleEvents }),
};
