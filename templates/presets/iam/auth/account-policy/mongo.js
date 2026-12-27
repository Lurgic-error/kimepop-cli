// Keep all MongoDB reads, mutations and their audits on one session.
const { connection } = require("mongoose");
const { userModel: Users } = require("../../users/models/userModel");
const { sessionModel: Sessions } = require("../../sessions/models/sessionModel");
const { roleModel: Roles } = require("../../roles/models/roleModel");
const { auditLogModel: Audit } = require("../../../core/audit/auditLog.model");

const states = () => connection.db.collection("_kp_account_state");

function transaction(callback) {
  return connection.transaction(callback, {
    readConcern: { level: "snapshot" },
    writeConcern: { w: "majority" },
  });
}
function sessions(tx, state, idleMinutes, sid) {
  return Sessions.find({
    userId: state._id,
    isArchived: { $ne: true },
    revokedAt: null,
    expiresAt: { $gt: new Date() },
    lastModifiedAt: { $gt: new Date(Date.now() - idleMinutes * 60000) },
    sessionId: sid || { $in: state.sessionIds },
  })
    .select(
      sid ? "sessionId lastModifiedAt refreshTokenHash" : "sessionId createdAt lastModifiedAt expiresAt",
    )
    .sort({ createdAt: -1 })
    .session(tx)
    .lean();
}
module.exports = {
  transaction,
  sessions,
  findUser: (tx, query) => Users.findOne(query).session(tx).lean(),
  updateUser: (tx, user, fields, bump) =>
    Users.updateOne(
      { _id: user._id },
      { $set: fields, ...(bump ? { $inc: { version: 1 } } : {}) },
      { session: tx },
    ),
  account: (tx, userId) => states().findOne({ _id: userId }, { session: tx }),
  saveAccount: (tx, state) => states().replaceOne({ _id: state._id }, state, { upsert: true, session: tx }),
  permittedRoles: (tx, names) =>
    Roles.find({ name: { $in: names }, isArchived: { $ne: true } })
      .select({ name: 1, permissions: 1 })
      .session(tx)
      .lean(),
  refreshSession: (tx, hash) => Sessions.findOne({ refreshTokenHash: hash }).session(tx).lean(),
  revokeSessions: (tx, where, reason) =>
    Sessions.updateMany(
      where,
      { $set: { revokedAt: new Date(), revokedReason: reason }, $inc: { version: 1 } },
      { session: tx },
    ),
  createSession: (entry, tx) => Sessions.create([entry], { session: tx }),
  touch: (tx, id) =>
    Sessions.updateOne({ _id: id }, { $set: { lastModifiedAt: new Date() } }, { session: tx }),
  audit: (entry, tx) => Audit.create([entry], { session: tx }),
  history: (tx, filter) =>
    Audit.find(filter)
      .select("action occurredAt -_id")
      .sort({ occurredAt: -1 })
      .limit(100)
      .session(tx)
      .lean(),
};
