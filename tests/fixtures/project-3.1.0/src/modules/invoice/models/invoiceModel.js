const mongoose = require("mongoose");
const {
  invoiceFields,
  invoiceSchemaOptions,
  applyInvoiceIndexes,
} = require("../_generated/schema");

/**
 * Persistence schema (§7). Fields and indexes are derived from the spec;
 * add hooks, virtuals or statics here — they survive regeneration.
 */
const invoiceSchema = new mongoose.Schema(
  invoiceFields,
  invoiceSchemaOptions
);

applyInvoiceIndexes(invoiceSchema);

const invoiceModel = mongoose.model(
  "invoice",
  invoiceSchema
);

module.exports = { invoiceSchema, invoiceModel };
