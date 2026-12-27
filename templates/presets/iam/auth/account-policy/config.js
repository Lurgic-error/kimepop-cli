// This profile never interprets a malformed or missing key as an MFA opt-out.
const { createHash } = require("node:crypto");
const { config } = require("../../../config");

const bounds = {
  sessionLimit: [1, 100, 5],
  idleMinutes: [1, 43200, 60],
  passwordLength: [12, 256, 12],
  passwordHistory: [0, 10, 0],
};

function parsePolicy(raw, auth) {
  if (raw === undefined) return null;
  if (auth.mode !== "jwt" || Buffer.byteLength(auth.jwtSecret || "") < 32)
    throw Error("Account policy requires JWT authentication and a signing key of at least 32 bytes.");
  const invalid = () => {
    throw Error("Invalid KIMEPOP_ACCOUNT_POLICY. Check limits, origin and keys.");
  };
  let settings;
  try {
    settings = JSON.parse(raw);
  } catch {
    invalid();
  }
  if (
    !settings ||
    Array.isArray(settings) ||
    typeof settings !== "object" ||
    Object.keys(settings).some((k) =>
      !Object.hasOwn(bounds, k) && !["mfaKey", "passkeyOrigin", "temporaryRoles", "reviewDays"].includes(k))
  )
    invalid();
  for (const [key, [min, max, fallback]] of Object.entries(bounds)) {
    if (!Object.hasOwn(settings, key)) settings[key] = fallback;
    if (!Number.isInteger(settings[key]) || settings[key] < min || settings[key] > max) invalid();
  }
  if (Object.hasOwn(settings, "mfaKey")) {
    const value = settings.mfaKey;
    if (
      typeof value !== "string" ||
      !/^[a-zA-Z0-9+/]{43}=$/.test(value) ||
      Buffer.from(value, "base64").toString("base64") !== value ||
      value === auth.jwtSecret ||
      Buffer.from(value, "base64").equals(Buffer.from(auth.jwtSecret))
    )
      invalid();
    require("otpauth");
  }
  if (Object.hasOwn(settings, "passkeyOrigin")) {
    const origin = settings.passkeyOrigin;
    if (
      typeof origin !== "string" ||
      !URL.canParse(origin) ||
      new URL(origin).protocol !== "https:" ||
      new URL(origin).origin !== origin
    )
      invalid();
    require("@simplewebauthn/server");
  }
  require("./assignments").resolveRoles(settings);
  return Object.freeze(settings);
}

const policy = parsePolicy(process.env.KIMEPOP_ACCOUNT_POLICY, config.auth);

// Activation pins a public, one-way identifier for the encryption key. Restart
// must fail closed if the operator accidentally removes policy or switches keys.
// A deliberate key migration must re-encrypt all authenticator records first.
async function checkInstallation(connection) {
  const markers = connection.db.collection("_kp_auth_policy");
  const current = await markers.findOne({ _id: "local" });
  if (!policy) {
    if (current) throw Error("Restore the account policy before starting this identity service.");
    return;
  }
  const server = await connection.db.admin().command({ hello: 1 });
  if (!server.setName && server.msg !== "isdbgrid")
    throw Error("IAM account policy requires MongoDB transactions.");
  const keyId = policy.mfaKey ? createHash("sha256").update(policy.mfaKey).digest("hex") : null;
  if ((current?.keyId && current.keyId !== keyId) || (current?.passkeys && !policy.passkeyOrigin))
    throw Error("Restore the original account policy and encryption key.");
  await connection.transaction(async (session) => {
    const old = await markers.findOne({ _id: "local" }, { session });
    if ((old?.keyId && old.keyId !== keyId) || (old?.passkeys && !policy.passkeyOrigin))
      throw Error("Incompatible account policy.");
    if (!old) {
      // Legacy refresh tokens are never eligible for a bound access token.
      const { sessionModel } = require("../../sessions/models/sessionModel");
      await sessionModel.updateMany(
        { revokedAt: null },
        { $set: { revokedAt: new Date(), revokedReason: "account-policy" }, $inc: { version: 1 } },
        { session },
      );
    }
    await markers.updateOne(
      { _id: "local" },
      { $set: { keyId, passkeys: Boolean(policy.passkeyOrigin) } },
      { session, upsert: true },
    );
  });
  await connection.db
    .collection("_kp_account_state")
    .createIndex({ "passkey.id": 1 }, { unique: true, sparse: true });
}
module.exports = { policy, parsePolicy, checkInstallation };
