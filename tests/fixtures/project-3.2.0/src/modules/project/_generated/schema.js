/* kimepop:generated — do not edit.
   Derived from project.spec.js. Re-run `kimepop generate` after changing it. */

const { Schema } = require("mongoose");
const {
  baseFields,
  baseSchemaOptions,
  applyBaseIndexes,
} = require("../../../core/schemas");

const projectFields = {
  ...baseFields({
    idField: "projectId",
    statuses: ["draft","active","archived"],
    initialStatus: "draft",
  }),

  /* ---------- domain fields ---------- */
  name: { type: String, required: true, trim: true },
  client: { type: Schema.Types.ObjectId, ref: "client", required: true },
  clientName: { type: String, trim: true },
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
