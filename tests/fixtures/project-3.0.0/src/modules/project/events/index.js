const generated = require("../_generated/events");

/**
 * Domain events. Lifecycle names are derived from the spec; declare custom
 * business events here, e.g.
 *
 *   const CUSTOM = Object.freeze({ SUBMITTED: "PROJECT_SUBMITTED" });
 */
module.exports = {
  ProjectEvents: Object.freeze({ ...generated.ProjectEvents }),
};
