/* kimepop:generated — do not edit.
   Derived from invoice.spec.js. Re-run `kimepop generate` after changing it. */

const { ValidationError } = require("../../../core/builders/errors");

/**
 * Field-level invariants for Invoice, derived from the spec.
 *
 * Cross-field rules and business invariants that cannot be expressed as a
 * field constraint belong in the authored `validate` hook in
 * entities/invoice.js — not here.
 */
function invoiceFieldRules(props) {
  /* ---------- number ---------- */
  if (props.number === undefined || props.number === null || props.number === "") {
    throw new ValidationError("number is required.", ["number"]);
  }

  if ([props.number].some((value) => typeof value !== "string")) {
    throw new ValidationError("number must be a string.", ["number"]);
  }

  /* ---------- total ---------- */
  if (props.total === undefined || props.total === null || props.total === "") {
    throw new ValidationError("total is required.", ["total"]);
  }

  if ([props.total].some((value) => typeof value !== "number" || Number.isNaN(value))) {
    throw new ValidationError("total must be a number.", ["total"]);
  }

  /* ---------- issuedOn ---------- */
  if (props.issuedOn !== undefined && props.issuedOn !== null && [props.issuedOn].some((value) => Number.isNaN(new Date(value).getTime()))) {
    throw new ValidationError("issuedOn must be a valid date.", ["issuedOn"]);
  }

  /* ---------- cancelReason ---------- */
  if (props.cancelReason !== undefined && props.cancelReason !== null && [props.cancelReason].some((value) => typeof value !== "string")) {
    throw new ValidationError("cancelReason must be a string.", ["cancelReason"]);
  }
}

module.exports = { invoiceFieldRules };
