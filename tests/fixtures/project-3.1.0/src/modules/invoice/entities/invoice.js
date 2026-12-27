const { buildMakeEntity } = require("../../../core");
const { invoiceFieldRules } = require("../_generated/fieldRules");
const spec = require("../invoice.spec");

/**
 * Invoice entity (§6).
 *
 * Field-level rules come from the spec via `_generated/fieldRules`. This file
 * is yours: put cross-field invariants and business rules that the spec
 * cannot express into `validate` below.
 */
module.exports = function makeInvoice({ ID, clock }) {
  return buildMakeEntity({
    ID,
    clock,
    entityName: "Invoice",
    fieldRules: invoiceFieldRules,
    statuses: spec.statuses || null,
    initialStatus: spec.initialStatus || null,
    transitions: spec.transitions || null,

    /**
     * Cross-field and business invariants. Runs after the derived field
     * rules, on construction and on every update.
     *
     * Example:
     *   if (props.endsOn && props.startsOn && props.endsOn < props.startsOn) {
     *     throw new ValidationError("endsOn must be on or after startsOn.");
     *   }
     */
    validate(props) {
      // Add Invoice business rules here.
    },
  });
};
