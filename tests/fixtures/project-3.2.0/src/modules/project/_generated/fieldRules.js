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

  /* ---------- client ---------- */
  if (props.client === undefined || props.client === null || props.client === "") {
    throw new ValidationError("client is required.", ["client"]);
  }

  if ([props.client].some((value) => !/^[0-9a-fA-F]{24}$/.test(String(value)))) {
    throw new ValidationError("client must be a valid identifier.", ["client"]);
  }

  /* ---------- clientName ---------- */
  if (props.clientName !== undefined && props.clientName !== null && [props.clientName].some((value) => typeof value !== "string")) {
    throw new ValidationError("clientName must be a string.", ["clientName"]);
  }
}

module.exports = { projectFieldRules };
