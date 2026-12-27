const { Schema } = require("mongoose");
const { actorSnapshotSchema } = require("./actorSnapshot.schema");

/**
 * Enterprise base fields every model carries (CLAUDE.md §7.4), plus the
 * §7.5 timestamp mapping. Spread into a module schema alongside its own
 * domain fields:
 *
 *   new Schema({ ...baseFields({ idField: "assetId", statuses }), name: ... },
 *              baseSchemaOptions)
 */
function baseFields({ idField, statuses = null, initialStatus = null }) {
  if (!idField) throw new Error("baseFields requires idField");

  const fields = {
    [idField]: { type: String, required: true, unique: true, index: true },
    isArchived: { type: Boolean, default: false, index: true },
    archivedAt: { type: Date, default: null },
    archivedBy: { type: actorSnapshotSchema, default: null },
    archiveReason: { type: String, default: null },
    createdBy: { type: actorSnapshotSchema, default: null },
    lastModifiedBy: { type: actorSnapshotSchema, default: null },
    version: { type: Number, default: 1 },
    metadata: { type: Schema.Types.Mixed, default: {} },
    // Persistence bookkeeping for denormalised labels, never API data.
    _copyVersions: { type: Schema.Types.Mixed, select: false },
  };

  if (Array.isArray(statuses) && statuses.length) {
    fields.status = {
      type: String,
      enum: statuses,
      default: initialStatus ?? statuses[0],
      index: true,
    };
  }

  return fields;
}

/** §7.5 — one timestamp convention across the project. */
const baseSchemaOptions = Object.freeze({
  timestamps: { createdAt: "createdAt", updatedAt: "lastModifiedAt" },
  versionKey: "__v",
});

/** §7.6 — the minimum index set, applied to every generated model. */
function applyBaseIndexes(schema, { hasStatus = false } = {}) {
  // The generated application owns this model and its transaction journal.
  schema.$kimepopJournal = true;
  // The id field already declares `unique: true, index: true` in baseFields;
  // re-declaring it here would make mongoose warn about a duplicate index.
  schema.index({ isArchived: 1, createdAt: -1 });
  schema.index({ "createdBy.userId": 1, createdAt: -1 });
  if (hasStatus) schema.index({ status: 1, createdAt: -1 });
  return schema;
}

module.exports = { baseFields, baseSchemaOptions, applyBaseIndexes };
