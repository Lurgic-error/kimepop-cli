/* kimepop:generated — do not edit.
   Derived from milestone.spec.js. Re-run `kimepop generate` after changing it. */

const { ValidationError } = require("../../../../core/builders/errors");

/**
 * Field-level invariants for Milestone, derived from the spec.
 *
 * Cross-field rules and business invariants that cannot be expressed as a
 * field constraint belong in the authored `validate` hook in
 * entities/milestone.js — not here.
 */
function milestoneFieldRules(props) {
  /* ---------- project ---------- */
  if (props.project === undefined || props.project === null || props.project === "") {
    throw new ValidationError("project is required.", ["project"]);
  }

  if ([props.project].some((value) => typeof value !== "string")) {
    throw new ValidationError("project must be a string.", ["project"]);
  }

  /* ---------- title ---------- */
  if (props.title === undefined || props.title === null || props.title === "") {
    throw new ValidationError("title is required.", ["title"]);
  }

  if ([props.title].some((value) => typeof value !== "string")) {
    throw new ValidationError("title must be a string.", ["title"]);
  }
}

module.exports = { milestoneFieldRules };
