const { ValidationError } = require("../../../core");
const { requirePassword } = require("../../users/validators");

/**
 * Request validators for the auth module (§13.2).
 *
 * `requirePassword` is imported from the users module's own validators
 * rather than re-derived here — it already enforces `MIN_PASSWORD_LENGTH`
 * (core/iam), and duplicating that rule is exactly what CLAUDE.md's "one
 * derivation, one place" invariant warns against.
 *
 * `changePassword` has no validator of its own here: the users module
 * already exports `validateChangePassword` (Task 5) with the right shape
 * (`{ currentPassword, newPassword }`, new must differ from current), so
 * the auth module's controller barrel imports that one directly instead of
 * restating it.
 */

function validateLogin(input = {}) {
  const email = typeof input.email === "string" ? input.email.trim() : "";
  if (!email) {
    throw new ValidationError("Email is required.", ["email"]);
  }
  return { email, password: requirePassword(input.password) };
}

/**
 * Refresh tokens are opaque, high-entropy strings, not passwords — there is
 * no length policy to enforce, only "a string was actually sent".
 */
function validateRefresh(input = {}) {
  if (typeof input.refreshToken !== "string" || !input.refreshToken) {
    throw new ValidationError("A refresh token is required.", ["refreshToken"]);
  }
  return { refreshToken: input.refreshToken };
}

/**
 * Deliberately lenient: use-cases/logout.js treats a missing or already-
 * invalid refresh token as a no-op success, not an error (logout must stay
 * idempotent for a client that has already cleared its own token). Refusing
 * a missing token here would contradict that and turn a harmless retry into
 * a 400.
 */
function validateLogout(input = {}) {
  return {
    refreshToken: typeof input.refreshToken === "string" ? input.refreshToken : undefined,
  };
}

module.exports = { validateLogin, validateRefresh, validateLogout };
