const auditLogModel = require("../db/sql").modelFor(require("./auditLog.model").auditLogModel);

/**
 * Deliberately thin. Audit writes are append-only and must never fail a
 * request, so this does not go through buildMakeRepository's error mapping.
 */
const auditRepository = Object.freeze({
  async create(record) {
    const doc = await auditLogModel.create(record);
    return doc.toObject();
  },

  async findAll({ filter = {}, page = 1, limit = 25 } = {}) {
    const normalizedLimit = Math.max(1, Math.min(100, Number(limit) || 25));
    const normalizedPage = Math.max(1, Number(page) || 1);
    const [data, total] = await Promise.all([
      auditLogModel
        .find(filter)
        .sort({ occurredAt: -1, auditId: -1 })
        .skip((normalizedPage - 1) * normalizedLimit)
        .limit(normalizedLimit)
        .lean()
        .exec(),
      auditLogModel.countDocuments(filter).exec(),
    ]);
    const pages = Math.max(1, Math.ceil(total / normalizedLimit));
    return {
      data,
      meta: {
        page: normalizedPage,
        limit: normalizedLimit,
        total,
        pages,
        hasNext: normalizedPage < pages,
        hasPrev: normalizedPage > 1,
      },
    };
  },
});

module.exports = { auditRepository };
