const mongoose = require("mongoose");
const {
  milestoneFields,
  milestoneSchemaOptions,
  applyMilestoneIndexes,
} = require("../_generated/schema");

/**
 * Persistence schema (§7). Fields and indexes are derived from the spec;
 * add hooks, virtuals or statics here — they survive regeneration.
 */
const milestoneSchema = new mongoose.Schema(
  milestoneFields,
  milestoneSchemaOptions
);

applyMilestoneIndexes(milestoneSchema);

const milestoneModel = mongoose.model(
  "milestone",
  milestoneSchema
);

module.exports = { milestoneSchema, milestoneModel };
