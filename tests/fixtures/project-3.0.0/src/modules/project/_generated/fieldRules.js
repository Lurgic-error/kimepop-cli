/* kimepop:generated — do not edit.
   Derived from project.spec.js. Re-run `kimepop generate` after changing it. */

const { ValidationError } = require("../../../core/builders/errors");

/**
 * Field-level invariants for Project, derived from the spec.
 *
 * Cross-field rules and business invariants that cannot be expressed as a
 * field constraint belong in the authored `validate` hook in
 * entities/project.js — not here.
 */
function projectFieldRules(props) {
  /* ---------- name ---------- */
  if (props.name === undefined || props.name === null || props.name === "") {
    throw new ValidationError("name is required.", ["name"]);
  }

  if ([props.name].some((value) => typeof value !== "string")) {
    throw new ValidationError("name must be a string.", ["name"]);
  }

  /* ---------- currency ---------- */
  if (props.currency === undefined || props.currency === null || props.currency === "") {
    throw new ValidationError("currency is required.", ["currency"]);
  }

  if ([props.currency].some((value) => !["TZS","USD"].includes(value))) {
    throw new ValidationError(
      "currency must be one of: TZS, USD.",
      ["currency"]
    );
  }
}

module.exports = { projectFieldRules };
