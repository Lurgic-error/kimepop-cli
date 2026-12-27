/* kimepop:generated — do not edit.
   Derived from sale.spec.js. Re-run `kimepop generate` after changing it. */

const {
  baseFields,
  baseSchemaOptions,
  applyBaseIndexes,
} = require("../../../core/schemas");

const saleFields = {
  ...baseFields({
    idField: "saleId",
    statuses: null,
    initialStatus: null,
  }),

  /* ---------- domain fields ---------- */
  amount: { type: Number, required: true },
  invoice: { type: String, trim: true },
};

/** Applies the §7.6 index set plus every index declared in the spec. */
function applySaleIndexes(schema) {
  applyBaseIndexes(schema, { hasStatus: false });

  return schema;
}

module.exports = {
  saleFields,
  applySaleIndexes,
  saleSchemaOptions: baseSchemaOptions,
};
