const { randomBytes } = require("node:crypto");
const { hashPassword, verifyPassword, hashRefreshToken } = require("../../../core/iam");
const { policy } = require("./config");
const factors = require("./factors");
const {
  findUser,
  updateUser,
  refreshSession,
  valid,
  stamp,
  account,
  saveAccount,
  transaction,
  audit,
  issue,
  revoke,
  current,
} = require("./store");

const denied = Object.freeze({ status: 401 });
const bad = Object.freeze({ status: 400 });
const ok = (data) => ({ status: 200, data });
let dummy;
async function passwordMatches(user, value) {
  if (typeof value !== "string" || !value || value.length > 4096) return false;
  if (!user?.passwordHash) {
    dummy ||= hashPassword(randomBytes(32).toString("base64url"));
    await verifyPassword(value, await dummy);
    return false;
  }
  return verifyPassword(value, user.passwordHash);
}

async function signin(action, input) {
  const email = typeof input.email === "string" ? input.email.toLowerCase().trim() : "";
  if (!email || email.length > 254) return bad;
  return transaction(async (tx) => {
    const user = await findUser(tx, { email, isArchived: { $ne: true } });
    const passkey = action === "passkey-login";
    const state = valid(user) ? await account(tx, user) : null;
    if (action === "passkey-start") {
      // Discoverable credentials only. Do not expose account existence, a
      // credential ID, the user's MFA state or previous challenge to callers.
      const data = await factors.beginAuthentication(state);
      if (state) await saveAccount(tx, state);
      return ok(data);
    }
    const verified = passkey
      ? state && (await factors.verifyCredential(state, user, null, input.credential))
      : await passwordMatches(user, input.password);
    const locked = user?.lockedUntil > new Date();
    if (!verified || !state || locked || !factors.verifyFactor(state, input.code)) {
      if (user && !locked && !passkey) {
        const failedLoginAttempts = (user.failedLoginAttempts || 0) + 1;
        await updateUser(tx, user, {
          failedLoginAttempts,
          ...(failedLoginAttempts >= 5 ? { lockedUntil: new Date(Date.now() + 900000) } : {}),
        });
      }
      if (passkey && state) await saveAccount(tx, state);
      await audit(tx, user?.userId, "LOGIN_FAILED");
      return denied;
    }
    await updateUser(tx, user, { failedLoginAttempts: 0, lockedUntil: null, lastLoginAt: new Date() });
    const pair = await issue(tx, state, user);
    await saveAccount(tx, state);
    await audit(tx, user.userId, "LOGIN_SUCCEEDED");
    return ok(pair);
  });
}

async function rotate(input) {
  if (typeof input.refreshToken !== "string" || !input.refreshToken || input.refreshToken.length > 512)
    return bad;
  return transaction(async (tx) => {
    const prior = await refreshSession(tx, hashRefreshToken(input.refreshToken));
    if (!prior) return denied;
    const user = await findUser(tx, { userId: prior.userId });
    if (!user) return denied;
    const state = await account(tx, user);
    if (!(await current(tx, user, state, prior.sessionId))) {
      await revoke(tx, state, "retired-token", { familyId: prior.familyId });
      await saveAccount(tx, state);
      await audit(tx, user.userId, "SESSION_REUSE_DETECTED");
      return denied;
    }
    await revoke(tx, state, "rotated", { sessionId: prior.sessionId });
    const pair = await issue(tx, state, user, prior.familyId);
    await saveAccount(tx, state);
    await audit(tx, user.userId, "REFRESHED");
    return ok(pair);
  });
}

async function changePassword(tx, state, user, input) {
  if (!(await passwordMatches(user, input.currentPassword)) || !factors.verifyFactor(state, input.code))
    return denied;
  const next = input.newPassword;
  if (
    typeof next !== "string" ||
    next.length > 4096 ||
    [...next].length < policy.passwordLength ||
    next === input.currentPassword
  )
    return bad;
  for (const old of state.history || []) if (await verifyPassword(next, old)) return bad;
  state.history = [user.passwordHash, ...(state.history || [])].slice(0, policy.passwordHistory);
  user.passwordHash = await hashPassword(next);
  await updateUser(tx, user, { passwordHash: user.passwordHash, mustChangePassword: false }, true);
  state.stamp = stamp(user);
  delete state.assertion;
  await revoke(tx, state, "password-changed");
  await audit(tx, user.userId, "PASSWORD_CHANGED");
  return ok({ changed: true, sessionsRevoked: true });
}

module.exports = { signin, rotate, changePassword, passwordMatches, ok, bad, denied };
