// Public release policies come only from the operator's launch environment.
// An explicitly configured but invalid approval authority must never fall
// through to the artifact key.
const { createHash, createPublicKey } = require("node:crypto");
const { UserError } = require("../utils/project");

function authority(value) {
  const bytes = Buffer.from(value || "", "base64");
  if (bytes.length !== 32 || bytes.toString("base64") !== value)
    throw new UserError("Check the configured release public keys.");
  return {
    value,
    fingerprint: createHash("sha256").update(bytes).digest("hex"),
    publicKey: createPublicKey({
      key: { kty: "OKP", crv: "Ed25519", x: bytes.toString("base64url") },
      format: "jwk",
    }),
  };
}
function approval() {
  const artifact = authority(process.env.KIMEPOP_RELEASE_KEY);
  const value = process.env.KIMEPOP_RELEASE_APPROVAL_KEY;
  if (value === undefined) return { artifact, approver: artifact, separate: false };
  const approver = authority(value);
  if (value === artifact.value || value === process.env.KIMEPOP_RELEASE_RESULT_KEY)
    throw new UserError("Use a separate approval key for deployment and rollback.");
  return { artifact, approver, separate: true };
}
function policy() {
  try {
    return approval().separate ? "separate" : "shared";
  } catch {
    return "unavailable";
  }
}
function result() {
  const { artifact, approver } = approval();
  const signer = authority(process.env.KIMEPOP_RELEASE_RESULT_KEY);
  if (signer.value === artifact.value || signer.value === approver.value)
    throw new UserError("Configure a separate operator result key.");
  return { publicKey: signer.publicKey, authority: signer.fingerprint };
}
module.exports = { approval, policy, result };
