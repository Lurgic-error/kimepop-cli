const generated = require("../_generated/validators");
const { ValidationError } = require("../../../core");
const { MIN_PASSWORD_LENGTH } = require("../../../core/iam");

/**
 * Request validators for users.
 *
 * `passwordHash` is internal (server-owned, persisted), so the generated
 * validators correctly refuse to accept it from a client. `password` is
 * declared `inputOnly` in user.spec.js instead — the generated
 * validateCreateUser already requires it and enforces its minLength (which
 * must equal MIN_PASSWORD_LENGTH; see the spec's comment and
 * tests/iamPasswords.test.js), so this file no longer needs its own
 * validateCreateUser wrapper. createUser.js consumes `password` and hashes
 * it — the plaintext never reaches the entity, the model or an event
 * payload.
 *
 * `requirePassword` stays: validateChangePassword still needs it for
 * `newPassword`, which is not a create field and so has no spec-derived
 * check of its own.
 */
function requirePassword(password) {
  if (typeof password !== "string" || password.length < MIN_PASSWORD_LENGTH) {
    throw new ValidationError(
      `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`,
      ["password"]
    );
  }
  return password;
}

function validateChangePassword({ currentPassword, newPassword } = {}) {
  if (typeof currentPassword !== "string" || !currentPassword) {
    throw new ValidationError("Your current password is required.", [
      "currentPassword",
    ]);
  }
  if (currentPassword === newPassword) {
    throw new ValidationError(
      "The new password must differ from the current one.",
      ["newPassword"]
    );
  }
  return { currentPassword, newPassword: requirePassword(newPassword) };
}

module.exports = { ...generated, validateChangePassword, requirePassword };
