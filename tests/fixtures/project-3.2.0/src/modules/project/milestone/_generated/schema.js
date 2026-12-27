/* kimepop:generated — do not edit.
   Derived from milestone.spec.js. Re-run `kimepop generate` after changing it. */

const {
  baseFields,
  baseSchemaOptions,
  applyBaseIndexes,
} = require("../../../../core/schemas");

const milestoneFields = {
  ...baseFields({
    idField: "milestoneId",
    statuses: null,
    initialStatus: null,
  }),

  /* ---------- domain fields ---------- */
  project: { type: String, required: true, index: true, trim: true },
  title: { type: String, required: true, trim: true },
};

/** Applies the §7.6 index set plus every index declared in the spec. */
function applyMilestoneIndexes(schema) {
  applyBaseIndexes(schema, { hasStatus: false });
  schema.index({ project: 1, createdAt: -1 });
  return schema;
}

module.exports = {
  milestoneFields,
  applyMilestoneIndexes,
  milestoneSchemaOptions: baseSchemaOptions,
};
