const mongoose = require("mongoose");
const { actorSnapshotSchema } = require("../schemas/actorSnapshot.schema");

/** Audit record shape (CLAUDE.md §16.2). */
const auditLogSchema = new mongoose.Schema(
  {
    auditId: { type: String, required: true, unique: true, index: true },
    actor: { type: actorSnapshotSchema, default: null },
    action: { type: String, required: true, index: true },
    workflowEvent: { type: String, maxlength: 63 },
    workflowReceipt: { type: String, maxlength: 64 },
    entityType: { type: String, required: true, index: true },
    entityId: { type: String, index: true },
    previousValue: { type: mongoose.Schema.Types.Mixed, default: null },
    newValue: { type: mongoose.Schema.Types.Mixed, default: null },
    reason: { type: String, default: null },
    ipAddress: { type: String, default: null },
    userAgent: { type: String, default: null },
    correlationId: { type: String, index: true, default: null },
    occurredAt: { type: Date, required: true, index: true },
  },
  { timestamps: { createdAt: "createdAt", updatedAt: "lastModifiedAt" } }
);

auditLogSchema.index({ entityType: 1, entityId: 1, occurredAt: -1 });
auditLogSchema.index({ "actor.userId": 1, occurredAt: -1 });

const auditLogModel = mongoose.model("auditLog", auditLogSchema);

module.exports = { auditLogSchema, auditLogModel };
