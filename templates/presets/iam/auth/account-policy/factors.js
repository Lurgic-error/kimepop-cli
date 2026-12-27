const { randomBytes, createCipheriv, createDecipheriv, createHash } = require("node:crypto");
const { policy } = require("./config");

const expires = (minutes) => Date.now() + minutes * 60000;
const digest = (code) => createHash("sha256").update(code).digest("hex");
const handle = (user) => Buffer.from(user.userId).toString("base64url");

function seal(secret, id) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(policy.mfaKey, "base64"), iv);
  cipher.setAAD(Buffer.from(id));
  const text = Buffer.concat([cipher.update(secret), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), text]).toString("base64");
}
function unseal(text, id) {
  const bytes = Buffer.from(text, "base64");
  const cipher = createDecipheriv("aes-256-gcm", Buffer.from(policy.mfaKey, "base64"), bytes.subarray(0, 12));
  cipher.setAAD(Buffer.from(id));
  cipher.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString("utf8");
}
function checkTotp(state, sealed, code) {
  if (typeof code !== "string" || !/^\d{6}$/.test(code)) return false;
  const { TOTP } = require("otpauth");
  const now = Date.now();
  const delta = new TOTP({ secret: unseal(sealed, state._id) }).validate({
    token: code,
    timestamp: now,
    window: 1,
  });
  if (delta === null) return false;
  const step = Math.floor(now / 30000) + delta;
  if (step <= (state.lastStep ?? -1)) return false;
  state.lastStep = step;
  return true;
}
function startTotp(state, sid) {
  const secret = new (require("otpauth").Secret)({ size: 20 }).base32;
  state.setup = { sealed: seal(secret, state._id), expires: expires(5), sid, replacing: Boolean(state.totp) };
  return { secret };
}
function confirmTotp(state, sid, code) {
  const pending = state.setup;
  // The current authenticator remains valid until the new secret is proven.
  // Step counters belong to a specific secret, never to the wall-clock alone.
  const fresh = { _id: state._id };
  if (
    !pending ||
    pending.replacing !== Boolean(state.totp) ||
    pending.sid !== sid ||
    pending.expires <= Date.now() ||
    !checkTotp(fresh, pending.sealed, code)
  )
    return null;
  state.totp = pending.sealed;
  state.lastStep = fresh.lastStep;
  delete state.setup;
  const { Secret } = require("otpauth");
  const recoveryCodes = Array.from({ length: 10 }, () => new Secret({ size: 16 }).base32);
  state.recovery = recoveryCodes.map(digest);
  return { recoveryCodes };
}
// All changes, including consuming a code, are persisted in the same MongoDB
// transaction as token issuance or the requested security operation.
function verifyFactor(state, code) {
  if (!state.totp) return true;
  if (typeof code !== "string" || !policy.mfaKey) return false;
  if (/^[A-Z2-7]{26}$/.test(code)) {
    const index = state.recovery.indexOf(digest(code));
    if (index < 0) return false;
    state.recovery.splice(index, 1);
    return true;
  }
  return checkTotp(state, state.totp, code);
}

const relyingParty = () => new URL(policy.passkeyOrigin).hostname;
async function beginRegistration(state, user, sid) {
  const publicKey = await require("@simplewebauthn/server").generateRegistrationOptions({
    rpName: relyingParty(),
    rpID: relyingParty(),
    userID: Buffer.from(user.userId),
    userName: user.email,
    timeout: 120000,
    attestationType: "none",
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
  });
  state.registration = { challenge: publicKey.challenge, expires: expires(2), sid };
  return { publicKey };
}
async function beginAuthentication(state) {
  const publicKey = await require("@simplewebauthn/server").generateAuthenticationOptions({
    rpID: relyingParty(),
    timeout: 120000,
    userVerification: "required",
  });
  if (state) state.assertion = { challenge: publicKey.challenge, expires: expires(2) };
  return { publicKey };
}
async function verifyCredential(state, user, sid, response) {
  const register = !!sid;
  const pending = register ? state.registration : state.assertion;
  if (register) delete state.registration;
  else delete state.assertion;
  if (
    !pending ||
    pending.expires <= Date.now() ||
    (register && pending.sid !== sid) ||
    !response ||
    response.type !== "public-key" ||
    typeof response.id !== "string" ||
    !response.response ||
    response.rawId !== response.id ||
    JSON.stringify(response).length > 131072
  )
    return false;
  const webauthn = require("@simplewebauthn/server");
  const params = {
    response,
    expectedChallenge: pending.challenge,
    expectedOrigin: policy.passkeyOrigin,
    expectedRPID: relyingParty(),
    requireUserVerification: true,
  };
  try {
    const client = JSON.parse(Buffer.from(response.response.clientDataJSON, "base64url").toString("utf8"));
    if (client.crossOrigin || client.topOrigin) return false;
    if (register) {
      const verified = await webauthn.verifyRegistrationResponse(params);
      if (!verified.verified || !verified.registrationInfo?.userVerified) return false;
      const { id, publicKey, counter } = verified.registrationInfo.credential;
      if (id !== response.id) return false;
      state.passkey = { id, publicKey: Buffer.from(publicKey).toString("base64url"), counter };
      delete state.assertion;
    } else {
      const key = state.passkey;
      if (!key || key.id !== response.id || response.response.userHandle !== handle(user)) return false;
      const verified = await webauthn.verifyAuthenticationResponse({
        ...params,
        credential: { ...key, publicKey: Buffer.from(key.publicKey, "base64url") },
      });
      if (!verified.verified || !verified.authenticationInfo.userVerified) return false;
      key.counter = verified.authenticationInfo.newCounter;
    }
    return true;
  } catch {
    // Never put authenticator, key or client data into an error or audit event.
    return false;
  }
}
module.exports = {
  startTotp,
  confirmTotp,
  verifyFactor,
  beginRegistration,
  beginAuthentication,
  verifyCredential,
};
