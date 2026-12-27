/* kimepop:generated — do not edit.
   Derived from client.spec.js. Re-run `kimepop generate` after changing it. */

const { ValidationError } = require("../../../core/builders/errors");

/**
 * Field-level invariants for Client, derived from the spec.
 *
 * Cross-field rules and business invariants that cannot be expressed as a
 * field constraint belong in the authored `validate` hook in
 * entities/client.js — not here.
 */
function clientFieldRules(props) {
  /* ---------- name ---------- */
  if (props.name === undefined || props.name === null || props.name === "") {
    throw new ValidationError("name is required.", ["name"]);
  }

  if ([props.name].some((value) => typeof value !== "string")) {
    throw new ValidationError("name must be a string.", ["name"]);
  }

  /* ---------- status2 ---------- */
  if (props.status2 !== undefined && props.status2 !== null && [props.status2].some((value) => typeof value !== "string")) {
    throw new ValidationError("status2 must be a string.", ["status2"]);
  }
}

module.exports = { clientFieldRules };
