/* kimepop:generated — do not edit.
   Derived from invoice.spec.js. Re-run `kimepop generate` after changing it. */

const {
  baseFields,
  baseSchemaOptions,
  applyBaseIndexes,
} = require("../../../core/schemas");

const invoiceFields = {
  ...baseFields({
    idField: "invoiceId",
    statuses: ["draft","issued","paid","cancelled","archived"],
    initialStatus: "draft",
  }),

  /* ---------- domain fields ---------- */
  number: { type: String, required: true, trim: true },
  total: { type: Number, required: true },
  issuedOn: { type: Date },
  cancelReason: { type: String, trim: true },
};

/** Applies the §7.6 index set plus every index declared in the spec. */
function applyInvoiceIndexes(schema) {
  applyBaseIndexes(schema, { hasStatus: true });

  return schema;
}

module.exports = {
  invoiceFields,
  applyInvoiceIndexes,
  invoiceSchemaOptions: baseSchemaOptions,
};
