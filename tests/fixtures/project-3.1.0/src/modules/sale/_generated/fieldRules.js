/* kimepop:generated — do not edit.
   Derived from sale.spec.js. Re-run `kimepop generate` after changing it. */

const { ValidationError } = require("../../../core/builders/errors");

/**
 * Field-level invariants for Sale, derived from the spec.
 *
 * Cross-field rules and business invariants that cannot be expressed as a
 * field constraint belong in the authored `validate` hook in
 * entities/sale.js — not here.
 */
function saleFieldRules(props) {
  /* ---------- amount ---------- */
  if (props.amount === undefined || props.amount === null || props.amount === "") {
    throw new ValidationError("amount is required.", ["amount"]);
  }

  if ([props.amount].some((value) => typeof value !== "number" || Number.isNaN(value))) {
    throw new ValidationError("amount must be a number.", ["amount"]);
  }

  /* ---------- invoice ---------- */
  if (props.invoice !== undefined && props.invoice !== null && [props.invoice].some((value) => typeof value !== "string")) {
    throw new ValidationError("invoice must be a string.", ["invoice"]);
  }
}

module.exports = { saleFieldRules };
