const { Schema } = require("mongoose");
const { DECLARED_FIELDS } = require("../_generated/actorSnapshot");

const MONGOOSE_TYPES = { String, Number, Boolean, Date };

/**
 * Persistence shape for core/utils/actorSnapshot (CLAUDE.md §7.2).
 *
 * Core fields are fixed; the rest come from the `actor` block in
 * kimepop.config.js, and only those marked `index: true` are indexed.
 */
const definition = {
  userId: { type: String, index: true },
  fullName: { type: String },
  email: { type: String },
};

for (const [name, field] of Object.entries(DECLARED_FIELDS)) {
  definition[name] = {
    type: MONGOOSE_TYPES[field.type] || String,
    ...(field.index ? { index: true } : {}),
  };
}

const actorSnapshotSchema = new Schema(definition, { _id: false });

module.exports = { actorSnapshotSchema };
