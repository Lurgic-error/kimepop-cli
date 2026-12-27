const mongoose = require("mongoose");
const {
  projectFields,
  projectSchemaOptions,
  applyProjectIndexes,
} = require("../_generated/schema");

/**
 * Persistence schema (§7). Fields and indexes are derived from the spec;
 * add hooks, virtuals or statics here — they survive regeneration.
 */
const projectSchema = new mongoose.Schema(
  projectFields,
  projectSchemaOptions
);

applyProjectIndexes(projectSchema);

const projectModel = mongoose.model(
  "project",
  projectSchema
);

module.exports = { projectSchema, projectModel };
