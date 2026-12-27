const mongoose = require("mongoose");
const {
  taskFields,
  taskSchemaOptions,
  applyTaskIndexes,
} = require("../_generated/schema");

/**
 * Persistence schema (§7). Fields and indexes are derived from the spec;
 * add hooks, virtuals or statics here — they survive regeneration.
 */
const taskSchema = new mongoose.Schema(
  taskFields,
  taskSchemaOptions
);

applyTaskIndexes(taskSchema);

const taskModel = mongoose.model(
  "task",
  taskSchema
);

module.exports = { taskSchema, taskModel };
