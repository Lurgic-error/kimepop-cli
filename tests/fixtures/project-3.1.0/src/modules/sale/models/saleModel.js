const mongoose = require("mongoose");
const {
  saleFields,
  saleSchemaOptions,
  applySaleIndexes,
} = require("../_generated/schema");

/**
 * Persistence schema (§7). Fields and indexes are derived from the spec;
 * add hooks, virtuals or statics here — they survive regeneration.
 */
const saleSchema = new mongoose.Schema(
  saleFields,
  saleSchemaOptions
);

applySaleIndexes(saleSchema);

const saleModel = mongoose.model(
  "sale",
  saleSchema
);

module.exports = { saleSchema, saleModel };
