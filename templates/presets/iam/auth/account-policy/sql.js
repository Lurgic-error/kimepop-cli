// SQL IAM uses the service's existing serialized document transaction.
// Only this repository may persist encryption state and credential ownership.
// No dynamic collection names, user filters or expression strings enter SQL.
const { createHash } = require("node:crypto");
const sql = require("../../../core/db/sql");
const { userModel } = require("../../users/models/userModel");
const { roleModel } = require("../../roles/models/roleModel");
const { sessionModel } = require("../../sessions/models/sessionModel");
const { auditLogModel } = require("../../../core/audit/auditLog.model");

const Users = sql.modelFor(userModel);
const Roles = sql.modelFor(roleModel);
const Sessions = sql.modelFor(sessionModel);
const Audit = sql.modelFor(auditLogModel);
const table = "kp_documents";
const stateCollection = "_kp_account_state";
const keys = "_kp_account_keys";
const keyId = (value) => createHash("sha256").update(value).digest("hex");
const row = (tx, collection, record) => tx(table).where({ collection, record });

async function readPrivate(tx, collection, record) {
  const result = await row(tx, collection, record).first("payload");
  return result ? JSON.parse(result.payload) : undefined;
}
async function replace(tx, collection, record, data, exists) {
  const payload = JSON.stringify(data);
  if (exists) {
    if ((await row(tx, collection, record).update({ payload })) !== 1) throw Error("Missing IAM state.");
  } else {
    await tx(table).insert({ collection, record, payload });
  }
}

async function checkInstallation(policy) {
  if (!policy)
    throw Error("SQL IAM requires KIMEPOP_ACCOUNT_POLICY. Configure account policy before starting.");
  const key = policy.mfaKey ? keyId(policy.mfaKey) : null;
  await sql.transaction(async (tx) => {
    const current = await readPrivate(tx, "_kp_auth_policy", "local");
    if ((current?.keyId && current.keyId !== key) || (current?.passkeys && !policy.passkeyOrigin))
      throw Error("Restore the original account policy and encryption key.");
    await replace(
      tx,
      "_kp_auth_policy",
      "local",
      { keyId: key, passkeys: Boolean(policy.passkeyOrigin) },
      !!current,
    );
  });
}

async function account(tx, userId) {
  const value = await readPrivate(tx, stateCollection, userId);
  if (!value) return;
  if (value._id !== userId) throw Error("Invalid IAM record.");
  for (const device of value.devices || []) {
    device.expiresAt = new Date(device.expiresAt);
    device.registeredAt = new Date(device.registeredAt);
  }
  return value;
}

async function saveAccount(tx, state) {
  const previous = await readPrivate(tx, stateCollection, state._id);
  if ((previous?.revision || 0) + 1 !== state.revision) throw Error("Stale IAM update.");
  const old = previous?.passkey?.id,
    next = state.passkey?.id;
  if (old !== next) {
    if (old && (await row(tx, keys, keyId(old)).where("payload", state._id).del()) !== 1)
      throw Error("Credential ownership changed.");
    if (next) await tx(table).insert({ collection: keys, record: keyId(next), payload: state._id });
  }
  await replace(tx, stateCollection, state._id, state, !!previous);
}

async function findUser(tx, query) {
  const user = await Users.findOne(query).session(tx).lean().exec();
  if (user?.lockedUntil) user.lockedUntil = new Date(user.lockedUntil);
  return user;
}
async function updateUser(tx, user, fields, bump) {
  const update = bump ? { ...fields, version: (user.version || 0) + 1 } : fields;
  const result = await Users.updateMany({ _id: user._id }, { $set: update }).session(tx).exec();
  if (result.modifiedCount !== 1) throw Error("Account no longer available.");
}
async function permittedRoles(tx, names) {
  return Roles.find({ name: { $in: names }, isArchived: { $ne: true } }, { name: 1, permissions: 1 })
    .session(tx)
    .lean()
    .exec();
}
async function refreshSession(tx, hash) {
  return Sessions.findOne({ refreshTokenHash: hash }).session(tx).lean().exec();
}
async function revokeSessions(tx, where, reason) {
  // Apply the increment per session as rows may be at different versions.
  const current = await Sessions.find(where).session(tx).lean().exec();
  for (const item of current) {
    const fields = { revokedAt: new Date(), revokedReason: reason, version: (item.version || 0) + 1 };
    const result = await Sessions.updateMany({ _id: item._id }, { $set: fields }).session(tx).exec();
    if (result.modifiedCount !== 1) throw Error("Session changed.");
  }
}
async function sessions(tx, state, idleMinutes, sid) {
  const filter = {
    userId: state._id,
    isArchived: { $ne: true },
    sessionId: sid || { $in: state.sessionIds },
  };
  const rows = await Sessions.find(filter).session(tx).sort({ createdAt: -1 }).lean().exec();
  const now = Date.now();
  return rows
    .filter(
      (r) =>
        !r.revokedAt &&
        Date.parse(r.expiresAt) > now &&
        Date.parse(r.lastModifiedAt) > now - idleMinutes * 60000,
    )
    .map((r) => ({
      _id: r._id,
      sessionId: r.sessionId,
      ...(sid ? { refreshTokenHash: r.refreshTokenHash } : {}),
      createdAt: new Date(r.createdAt),
      lastModifiedAt: new Date(r.lastModifiedAt),
      expiresAt: new Date(r.expiresAt),
    }));
}
async function touch(tx, id) {
  const result = await Sessions.updateMany({ _id: id }, { $set: { lastModifiedAt: new Date() } })
    .session(tx)
    .exec();
  if (result.modifiedCount !== 1) throw Error("Session no longer available.");
}
async function history(tx, filter) {
  return Audit.find(filter, { action: 1, occurredAt: 1, _id: 0 })
    .sort({ occurredAt: -1 })
    .limit(100)
    .session(tx)
    .lean()
    .exec();
}
module.exports = {
  transaction: sql.transaction,
  checkInstallation,
  account,
  saveAccount,
  findUser,
  updateUser,
  permittedRoles,
  refreshSession,
  revokeSessions,
  sessions,
  touch,
  history,
  createSession: (entry) => Sessions.create([entry]),
  audit: (entry) => Audit.create([entry]),
};
