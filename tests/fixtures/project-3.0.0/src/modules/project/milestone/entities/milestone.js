const { buildMakeEntity } = require("../../../../core");
const { milestoneFieldRules } = require("../_generated/fieldRules");
const spec = require("../milestone.spec");

/**
 * Milestone entity (§6).
 *
 * Field-level rules come from the spec via `_generated/fieldRules`. This file
 * is yours: put cross-field invariants and business rules that the spec
 * cannot express into `validate` below.
 */
module.exports = function makeMilestone({ ID, clock }) {
  return buildMakeEntity({
    ID,
    clock,
    entityName: "Milestone",
    fieldRules: milestoneFieldRules,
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
      // Add Milestone business rules here.
    },
  });
};
