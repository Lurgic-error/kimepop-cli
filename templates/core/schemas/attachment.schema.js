const { Schema } = require("mongoose");
const { actorSnapshotSchema } = require("./actorSnapshot.schema");

/** Attachment metadata (CLAUDE.md §18.1). Never store file bytes here. */
const attachmentSchema = new Schema(
  {
    attachmentId: { type: String, required: true, index: true },
    originalName: { type: String, required: true },
    storedName: { type: String, required: true },
    mimeType: { type: String, required: true },
    size: { type: Number, required: true },
    url: { type: String, required: true },
    checksum: { type: String },
    uploadedAt: { type: Date, default: Date.now },
    uploadedBy: { type: actorSnapshotSchema },
  },
  { _id: false }
);

module.exports = { attachmentSchema };
