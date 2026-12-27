const mongoose = require("mongoose");
const {
  clientFields,
  clientSchemaOptions,
  applyClientIndexes,
} = require("../_generated/schema");

/**
 * Persistence schema (§7). Fields and indexes are derived from the spec;
 * add hooks, virtuals or statics here — they survive regeneration.
 */
const clientSchema = new mongoose.Schema(
  clientFields,
  clientSchemaOptions
);

applyClientIndexes(clientSchema);

const clientModel = mongoose.model(
  "client",
  clientSchema
);

module.exports = { clientSchema, clientModel };
