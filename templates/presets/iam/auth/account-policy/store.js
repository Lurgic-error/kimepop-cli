const { randomUUID, createHash } = require("node:crypto");
const { policy } = require("./config");
const { makeActorSnapshot } = require("../../../core/utils/actorSnapshot");
const { resolvePermissions, signAccessToken, mintRefreshToken } = require("../../../core/iam");
const { config } = require("../../../config");
const { hasPermission } = require("../../../core/utils/authorize");
const { assignmentService } = require("./assignments");

// The account record is private to IAM. In particular, neither its password
// history nor its encrypted factors are user fields or JWT claims.
const repository = config.database.driver ? require("./sql") : require("./mongo");
const valid = (user) => !!user && user.status === "active" && !user.isArchived;
const stamp = (user) => createHash("sha256").update(user.passwordHash).digest("hex");

function history(tx, userId) {
  return repository.history(tx, {
    entityType: "Auth",
    entityId: userId,
    action: { $in: ["IAM_AUTH_LOGIN_SUCCEEDED", "IAM_AUTH_LOGIN_FAILED"] },
  });
}
function audit(tx, userId, event, actor = userId, newValue, reason) {
  return repository.audit(
    {
      auditId: randomUUID(),
      entityType: "Auth",
      entityId: userId,
      actor: actor ? { userId: actor } : null,
      ...(newValue && { newValue }),
      ...(reason && { reason }),
      occurredAt: new Date(),
      action: "IAM_AUTH_" + event,
    },
    tx,
  );
}
async function permissions(tx, user) {
  const rows = await repository.permittedRoles(tx, user.roles || []);
  const roleCatalogue = Object.fromEntries(rows.map(({ name, permissions }) => [name, permissions]));
  return resolvePermissions({ roles: user.roles, directPermissions: user.directPermissions, roleCatalogue });
}
const { transaction, findUser, updateUser, refreshSession } = repository;
const assignments = assignmentService(policy, {
  allows: hasPermission,
  ordinary: permissions,
  account, saveAccount, current, audit, findUser, validUser: valid,
});

async function account(tx, user) {
  const row = await repository.account(tx, user.userId);
  return row || { _id: user.userId, sessionIds: [] };
}

async function saveAccount(tx, state) {
  // Every security mutation writes this record. Concurrent requests either see
  // the new state in a retried transaction or fail closed on write conflict.
  state.revision = (state.revision || 0) + 1;
  await repository.saveAccount(tx, state);
}

async function revoke(tx, state, reason, filter = {}) {
  const userId = state._id;
  const where = { userId, revokedAt: null, ...filter };
  await repository.revokeSessions(tx, where, reason);
  state.sessionIds = (await sessions(tx, state)).map((row) => row.sessionId);
  if (!state.sessionIds.includes(state.registration?.sid)) delete state.registration;
  if (!state.sessionIds.includes(state.setup?.sid)) delete state.setup;
}

async function sessions(tx, state) {
  return repository.sessions(tx, state, policy.idleMinutes);
}

async function issue(tx, state, user, familyId = randomUUID()) {
  const userId = user.userId;
  if (state.stamp && state.stamp !== stamp(user)) await revoke(tx, state, "password-changed");
  const prior = await sessions(tx, state);
  const excess = prior.slice(policy.sessionLimit - 1);
  if (excess.length)
    await revoke(tx, state, "session-limit", { sessionId: { $in: excess.map((r) => r.sessionId) } });
  const sessionId = randomUUID();
  const refresh = mintRefreshToken();
  const permitted = await assignments.effective(tx, user, state);
  const actor = makeActorSnapshot(user);
  const accessToken = signAccessToken(
    {
      ...actor,
      permissions: permitted,
      sid: sessionId,
      kpSession: true,
      kpTenant: process.env.TENANT_ID || "",
      kpPurpose: process.env.SERVICE_PURPOSE || "",
    },
    {
      secret: config.auth.jwtSecret,
      issuer: config.auth.jwtIssuer,
      audience: config.auth.jwtAudience,
    },
  );
  await repository.createSession(
    {
      userId,
      sessionId,
      familyId,
      createdBy: actor,
      expiresAt: refresh.expiresAt,
      refreshTokenHash: refresh.tokenHash,
    },
    tx,
  );
  state.sessionIds = [sessionId, ...prior.slice(0, policy.sessionLimit - 1).map((row) => row.sessionId)];
  state.stamp = stamp(user);
  return {
    accessToken,
    refreshToken: refresh.token,
    user: {
      ...actor,
      roles: user.roles,
      directPermissions: user.directPermissions,
      status: user.status,
      mustChangePassword: user.mustChangePassword,
    },
  };
}

async function current(tx, user, state, sid) {
  if (
    !valid(user) ||
    typeof sid !== "string" ||
    !state.sessionIds.includes(sid) ||
    state.stamp !== stamp(user)
  )
    return null;
  return (await repository.sessions(tx, state, policy.idleMinutes, sid))[0] || null;
}

async function principal(claims) {
  if (
    !policy ||
    claims.kpSession !== true ||
    claims.kpTenant !== (process.env.TENANT_ID || "") ||
    claims.kpPurpose !== (process.env.SERVICE_PURPOSE || "") ||
    typeof claims.userId !== "string" ||
    typeof claims.sid !== "string" ||
    !Array.isArray(claims.permissions)
  )
    return null;
  return transaction(async (tx) => {
    const user = await findUser(tx, { userId: claims.userId });
    if (!valid(user)) return null;
    const state = await account(tx, user);
    const row = await current(tx, user, state, claims.sid);
    if (!row) return null;
    if (Date.now() - row.lastModifiedAt.getTime() >= 30000) {
      await repository.touch(tx, row._id);
    }
    // A grant must be present both on the token and in today's role registry.
    // New grants only become available after refresh or fresh sign-in.
    const grants = await assignments.effective(tx, user, state);
    return { ...makeActorSnapshot(user), permissions: grants.filter((p) => claims.permissions.includes(p)) };
  });
}

module.exports = {
  assign: (...args) => transaction((tx) => assignments.manage(tx, ...args)),
  findUser,
  updateUser,
  refreshSession,
  history,
  valid,
  stamp,
  account,
  saveAccount,
  transaction,
  principal,
  audit,
  issue,
  revoke,
  sessions,
  current,
};
