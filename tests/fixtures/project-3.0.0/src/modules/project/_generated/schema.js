/* kimepop:generated — do not edit.
   Derived from project.spec.js. Re-run `kimepop generate` after changing it. */

const {
  baseFields,
  baseSchemaOptions,
  applyBaseIndexes,
} = require("../../../core/schemas");

const projectFields = {
  ...baseFields({
    idField: "projectId",
    statuses: ["draft","active","closed","archived"],
    initialStatus: "draft",
  }),

  /* ---------- domain fields ---------- */
  name: { type: String, required: true, trim: true },
  currency: { type: String, enum: ["TZS","USD"], required: true },
};

/** Applies the §7.6 index set plus every index declared in the spec. */
function applyProjectIndexes(schema) {
  applyBaseIndexes(schema, { hasStatus: true });

  return schema;
}

module.exports = {
  projectFields,
  applyProjectIndexes,
  projectSchemaOptions: baseSchemaOptions,
};
