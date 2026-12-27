const generated = require("../_generated/events");

/**
 * Domain events. Lifecycle names are derived from the spec; declare custom
 * business events here, e.g.
 *
 *   const CUSTOM = Object.freeze({ SUBMITTED: "CLIENT_SUBMITTED" });
 */
module.exports = {
  ClientEvents: Object.freeze({ ...generated.ClientEvents }),
};
