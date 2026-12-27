// Temporary roles live only in the private account policy. They never
// become permanent user fields or grant IAM administration to recipients.
const { createHash, randomUUID } = require("node:crypto");
const grantOperations = Object.freeze({
  delegate: "user:delegate",
  "review-access": "user:reviewAccess",
  "approve-grant": "user:approveGrant",
  "renew-grant": "user:renewGrant",
  "revoke-grant": "user:revokeGrant",
});
const day = 86400000;
const name = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const identifier = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;
const reference = /^[a-zA-Z0-9][a-zA-Z0-9_.\/-]{2,79}$/;
const permission = /^[A-Za-z][A-Za-z0-9_-]{0,63}:[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const protectedGrant = /^(users?|roles?|sessions?|auth|console|workflow):/i;
const valid = (pattern, text) =>
  typeof text === "string" && !/[\r\n\u2028\u2029]/.test(text) && pattern.test(text);
const object = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
function resolveRoles({ temporaryRoles = {}, reviewDays = 0 } = {}) {
  const invalid = () => {
    throw Error("Check temporary roles, inherited permissions and review interval.");
  };
  if (
    !object(temporaryRoles) ||
    Object.keys(temporaryRoles).length > 64 ||
    !Number.isInteger(reviewDays) ||
    reviewDays < 0 ||
    reviewDays > 90
  )
    invalid();
  const result = new Map(),
    visiting = new Set();
  function visit(key) {
    if (
      !valid(name, key) ||
      !Object.hasOwn(temporaryRoles, key) ||
      visiting.has(key) ||
      Object.hasOwn(Object.prototype, key)
    )
      invalid();
    if (result.has(key)) return result.get(key);
    const role = temporaryRoles[key];
    if (!object(role) || Object.keys(role).some((k) => k !== "permissions" && k !== "inherits")) invalid();
    const { permissions = [], inherits = [] } = role;
    if (
      !Array.isArray(permissions) ||
      permissions.length > 128 ||
      !Array.isArray(inherits) ||
      inherits.length > 64
    )
      invalid();
    visiting.add(key);
    const grants = new Set();
    for (const parent of inherits) for (const value of visit(parent)) grants.add(value);
    for (const value of permissions) {
      if (!valid(permission, value) || protectedGrant.test(value)) invalid();
      grants.add(value);
    }
    visiting.delete(key);
    if (!grants.size || grants.size > 128) invalid();
    result.set(key, Object.freeze([...grants].sort()));
    return result.get(key);
  }
  for (const key of Object.keys(temporaryRoles)) visit(key);
  return result;
}

function timestamp(text) {
  if (!valid(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/, text)) return NaN;
  const ms = Date.parse(text);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 19) === text.slice(0, 19) ? ms : NaN;
}
function scope(grants) {
  return createHash("sha256")
    .update(JSON.stringify([process.env.TENANT_ID || "", process.env.SERVICE_PURPOSE || "", grants]))
    .digest("hex");
}
function deadline(entry, reviewDays) {
  if (!reviewDays || entry.state !== "approved") return Infinity;
  return timestamp(entry.reviewedAt || entry.approvedAt) + reviewDays * day;
}

// The caller supplies the authentication repository bound to its current
// transaction. Never resolve a delegator through temporary grants.
function assignmentService(
  policy,
  { allows, ordinary, account, saveAccount, current, audit, findUser, validUser },
) {
  const roles = resolveRoles(policy || {});
  const denied = { status: 403 };
  const ok = (data) => ({ status: 200, data });
  async function mayDelegate(tx, userId, grants) {
    if (!valid(identifier, userId) || !grants) return false;
    const user = await findUser(tx, { userId });
    if (!validUser(user)) return false;
    const held = await ordinary(tx, user);
    return allows(held, grantOperations.delegate) && grants.every((p) => allows(held, p));
  }
  async function effective(tx, user, state) {
    const permissions = await ordinary(tx, user);
    if (!roles.size) return permissions;
    const now = Date.now();
    const grants = new Set(permissions);
    for (const entry of Object.values(state.assignments || {})) {
      const permitted = roles.get(entry.role);
      if (
        entry.state !== "approved" ||
        !permitted ||
        entry.scope !== scope(permitted) ||
        !(
          timestamp(entry.from) <= now &&
          now < timestamp(entry.until) &&
          now < deadline(entry, policy.reviewDays)
        ) ||
        !(await mayDelegate(tx, entry.requestedBy, permitted))
      )
        continue;
      for (const grant of permitted) grants.add(grant);
    }
    return [...grants].sort();
  }
  async function manage(tx, action, actor, sid, input) {
    if (
      !roles.size ||
      !Object.hasOwn(grantOperations, action) ||
      !object(input) ||
      !valid(identifier, actor.userId) ||
      !valid(identifier, input.userId)
    )
      return denied;
    const required = grantOperations[action];
    if (!allows(actor.permissions, required)) return denied;
    const operator = await findUser(tx, { userId: actor.userId });
    if (
      !validUser(operator) ||
      !(await current(tx, operator, await account(tx, operator), sid)) ||
      !allows(await ordinary(tx, operator), required)
    )
      return denied;
    const userId = input.userId;
    const user = await findUser(tx, { userId });
    if (!validUser(user)) return denied;
    const state = await account(tx, user);
    const now = Date.now();
    const entries = Object.fromEntries(
      Object.entries(state.assignments || {}).filter(([, e]) => timestamp(e.until) > now),
    );
    let key = input.assignmentId;
    let entry = valid(identifier, key) && Object.hasOwn(entries, key) ? entries[key] : null;
    if (action === "review-access") {
      const assignments = Object.entries(entries).map(([assignmentId, item]) => {
        const { scope, ...row } = item;
        const due = deadline(item, policy.reviewDays);
        if (due < timestamp(item.until)) {
          row.reviewBy = new Date(due).toISOString();
          row.reviewDue = now >= due;
        }
        return { assignmentId, ...row };
      });
      await audit(tx, userId, "ACCESS_REVIEWED", actor.userId, { count: assignments.length });
      return ok({ assignments });
    }
    if (action === "delegate") {
      const { role, reason, from, until } = input;
      const grants = roles.get(role);
      const start = timestamp(from),
        end = timestamp(until);
      if (
        actor.userId === userId ||
        !valid(reference, reason) ||
        Object.keys(entries).length >= 64 ||
        !(end > start && end > now && end <= now + 90 * day) ||
        !grants ||
        !grants.every((p) => allows(actor.permissions, p)) ||
        !(await mayDelegate(tx, actor.userId, grants))
      )
        return denied;
      key = randomUUID();
      entry = entries[key] = {
        state: "pending",
        requestedBy: actor.userId,
        role,
        reason,
        from,
        until,
        scope: scope(grants),
        emergency: false,
      };
    } else if (!entry) return denied;
    else if (action === "revoke-grant") delete entries[key];
    else {
      const grants = roles.get(entry.role);
      if (
        actor.userId === userId ||
        actor.userId === entry.requestedBy ||
        !grants ||
        entry.scope !== scope(grants) ||
        !(await mayDelegate(tx, entry.requestedBy, grants))
      )
        return denied;
      if (action === "approve-grant" && entry.state === "pending") {
        Object.assign(entry, {
          approvedBy: actor.userId,
          approvedAt: new Date(now).toISOString(),
          state: "approved",
        });
      } else if (
        action === "renew-grant" &&
        entry.state === "approved" &&
        policy.reviewDays &&
        valid(reference, input.reason)
      ) {
        Object.assign(entry, {
          reviewedAt: new Date(now).toISOString(),
          reviewedBy: actor.userId,
          reviewReason: input.reason,
        });
      } else return denied;
    }
    state.assignments = entries;
    await saveAccount(tx, state);
    await audit(
      tx,
      userId,
      "ACCESS_" + action.replaceAll("-", "_").toUpperCase(),
      actor.userId,
      {
        assignmentId: key,
        role: entry.role,
        requestedBy: entry.requestedBy,
        until: entry.until,
      },
      action === "renew-grant" ? input.reason : entry.reason,
    );
    return ok({ assignmentId: key });
  }
  return { manage, effective };
}

module.exports = { resolveRoles, grantOperations, assignmentService };
