const generated = require("../_generated/events");

/**
 * Domain events. Lifecycle names are derived from the spec; declare custom
 * business events here, e.g.
 *
 *   const CUSTOM = Object.freeze({ SUBMITTED: "TASK_SUBMITTED" });
 */
module.exports = {
  TaskEvents: Object.freeze({ ...generated.TaskEvents }),
};
