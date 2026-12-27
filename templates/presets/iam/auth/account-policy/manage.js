const { randomUUID } = require("node:crypto");
const { hashRefreshToken, mintRefreshToken } = require("../../../core/iam");
const { policy } = require("./config");
const factors = require("./factors");
const {
  findUser,
  history: readHistory,
  valid,
  current,
  sessions,
  account,
  saveAccount,
  revoke,
  audit,
  transaction,
} = require("./store");
const { ok, bad, denied, changePassword, passwordMatches } = require("./auth");

const forbidden = Object.freeze({ status: 403 });

async function manage(action, userId, sid, input) {
  return transaction(async (tx) => {
    const user = await findUser(tx, { userId });
    if (!valid(user)) return denied;
    const state = await account(tx, user);
    const row = await current(tx, user, state, sid);
    if (!row) return denied;

    // A GUI confirmation can race another sign-in. When it includes the
    // reviewed IDs, compare them again under the same transaction as revoke.
    if (Object.hasOwn(input, "expectedSessions")) {
      const ids = (await sessions(tx, state)).map((row) => row.sessionId).sort();
      if (
        !Array.isArray(input.expectedSessions) ||
        input.expectedSessions.length !== ids.length ||
        input.expectedSessions.some((id) => typeof id !== "string") ||
        [...input.expectedSessions].sort().some((id, i) => id !== ids[i])
      )
        return { status: 409 };
    }
    const devices = (state.devices || []).filter((d) => d.expiresAt > new Date());
    const confirm = async (event, data) => {
      await saveAccount(tx, state);
      await audit(tx, userId, event);
      return ok(data);
    };
    const recheck = async () =>
      (await passwordMatches(user, input.currentPassword)) && factors.verifyFactor(state, input.code);
    switch (action) {
      case "security":
        return ok({
          minLength: policy.passwordLength,
          authenticatorEnabled: Boolean(state.totp),
          registeredKey: Boolean(state.passkey),
          codesRemaining: state.recovery?.length || 0,
        });
      case "login-history": {
        const history = await readHistory(tx, userId);
        return ok({ history: history.map((r) => ({ event: r.action, at: r.occurredAt })) });
      }
      case "sessions":
        return ok({
          sessions: (await sessions(tx, state)).map(
            ({ sessionId, createdAt, lastModifiedAt, expiresAt }) => ({
              sessionId,
              createdAt,
              lastActiveAt: lastModifiedAt,
              expiresAt,
            }),
          ),
        });
      case "logout":
        if (
          typeof input.refreshToken === "string" &&
          input.refreshToken &&
          row.refreshTokenHash !== hashRefreshToken(input.refreshToken)
        )
          return denied;
        await revoke(tx, state, "logout", { sessionId: sid });
        return confirm("LOGGED_OUT", { revoked: true });
      case "logout-all":
        await revoke(tx, state, "all-devices");
        return confirm("SESSIONS_REVOKED", { revoked: true });
      case "end-session": {
        const id = input.sessionId;
        if (typeof id !== "string" || !(await current(tx, user, state, id))) return forbidden;
        await revoke(tx, state, "user-request", { sessionId: id });
        return confirm("SESSION_REVOKED", { revoked: true });
      }
      case "change-password": {
        const result = await changePassword(tx, state, user, input);
        if (result.status === 200) {
          delete state.devices;
          await saveAccount(tx, state);
        }
        return result;
      }
      case "totp-start":
        if (!(await passwordMatches(user, input.password))) return denied;
        if (state.totp) return forbidden;
        return confirm("TOTP_STARTED", factors.startTotp(state, sid));
      case "totp-replace":
        if (!state.totp) return forbidden;
        if (!(await passwordMatches(user, input.password)) || !factors.verifyFactor(state, input.code))
          return denied;
        return confirm("TOTP_REPLACEMENT_STARTED", factors.startTotp(state, sid));
      case "totp-confirm": {
        if (Object.hasOwn(input, "expectedCodes") && input.expectedCodes !== (state.recovery?.length || 0))
          return { status: 409 };
        const result = factors.confirmTotp(state, sid, input.code);
        if (!result) return denied;
        await revoke(tx, state, "factor-changed");
        delete state.devices;
        delete state.assertion;
        return confirm("TOTP_ENABLED", result);
      }
      case "passkey-enroll":
        if (!(await recheck())) return denied;
        return confirm("PASSKEY_STARTED", await factors.beginRegistration(state, user, sid));
      case "passkey-confirm": {
        const verified = await factors.verifyCredential(state, user, sid, input.credential);
        if (!verified) {
          await saveAccount(tx, state);
          return denied;
        }
        delete state.devices;
        return confirm("PASSKEY_REGISTERED", { registered: true });
      }
      case "passkey-remove":
        if (!state.passkey && !state.registration) return forbidden;
        if (!(await recheck())) return denied;
        delete state.passkey;
        delete state.registration;
        delete state.assertion;
        delete state.devices;
        await revoke(tx, state, "passkey-removed");
        return confirm("PASSKEY_REMOVED", { removed: true });
      case "devices":
        return ok({
          devices: devices.map(({ deviceId, expiresAt, registeredAt }) => ({
            deviceId,
            expiresAt,
            registeredAt,
          })),
        });
      case "register-device": {
        if (!(await recheck())) return denied;
        if (devices.length >= 20) return bad;
        const deviceId = randomUUID(),
          { token, tokenHash, expiresAt } = mintRefreshToken();
        state.devices = [...devices, { deviceId, digest: tokenHash, registeredAt: new Date(), expiresAt }];
        return confirm("DEVICE_REGISTERED", { deviceId, deviceToken: token, expiresAt });
      }
      case "forget-device":
        state.devices = devices.filter((d) => d.deviceId !== input.deviceId);
        if (state.devices.length === devices.length) return forbidden;
        return confirm("DEVICE_REMOVED", { removed: true });
      default:
        return forbidden;
    }
  });
}

module.exports = { manage };
