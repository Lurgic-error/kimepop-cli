const generated = require("../_generated/events");

/**
 * Domain events. Lifecycle names are derived from the spec; declare custom
 * business events here, e.g.
 *
 *   const CUSTOM = Object.freeze({ SUBMITTED: "MILESTONE_SUBMITTED" });
 */
module.exports = {
  MilestoneEvents: Object.freeze({ ...generated.MilestoneEvents }),
};
