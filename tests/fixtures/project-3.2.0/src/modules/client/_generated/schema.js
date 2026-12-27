/* kimepop:generated — do not edit.
   Derived from client.spec.js. Re-run `kimepop generate` after changing it. */

const {
  baseFields,
  baseSchemaOptions,
  applyBaseIndexes,
} = require("../../../core/schemas");

const clientFields = {
  ...baseFields({
    idField: "clientId",
    statuses: ["active","inactive","archived"],
    initialStatus: "active",
  }),

  /* ---------- domain fields ---------- */
  name: { type: String, required: true, trim: true },
  status2: { type: String, trim: true },
};

/** Applies the §7.6 index set plus every index declared in the spec. */
function applyClientIndexes(schema) {
  applyBaseIndexes(schema, { hasStatus: true });

  return schema;
}

module.exports = {
  clientFields,
  applyClientIndexes,
  clientSchemaOptions: baseSchemaOptions,
};
