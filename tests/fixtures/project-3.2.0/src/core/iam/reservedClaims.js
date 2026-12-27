/**
 * JWT claim names owned by token minting/verification, never by the caller
 * or by a project's declared actor fields (CLAUDE.md §7.2, §15).
 *
 * Deliberately dependency-free (no `jsonwebtoken`, no anything) so it can be
 * required from BOTH sides of the generator boundary:
 *
 * - `templates/core/iam/tokens.js` (runs inside a generated project, may
 *   depend on `jsonwebtoken`) rejects a caller-supplied claim with this name
 *   at sign time.
 * - `utils/projectConfig.js` (the generator itself, which must never require
 *   `mongoose`, `jsonwebtoken` or `express` — CLAUDE.md) rejects a declared
 *   actor field with this name at config-parse time, so a project that would
 *   collide with a reserved claim fails `kimepop doctor`/`kimepop generate`
 *   instead of failing every login in production with a generic 500.
 *
 * One derivation, one place: this array must not be restated in either
 * caller.
 *
 * `permissions` belongs here too, even though it is not a standard JWT
 * registered claim: `signAccessToken`'s own signature is
 * `({ userId, permissions = [], ...rest }, ...)`, so an actor field
 * literally named "permissions" would be silently split off the actor
 * snapshot before minting and overwritten by the resolved permission
 * array at the call site (`{ ...makeActorSnapshot(user), permissions }` in
 * login.js/refreshSession.js — the object-literal spread order means the
 * real permission list always wins), and `authenticate.js.ejs`'s `toUser`
 * has its own unconditional `user.permissions = claims.permissions`
 * afterward for good measure. The declared value would never reach the
 * claims, and every downstream actor snapshot would silently write an
 * array into what is supposed to be a `String`-typed field. Rejecting the
 * name here, at config-parse time, closes it exactly where every other
 * name collision in this array already closes.
 */
const RESERVED_CLAIMS = Object.freeze([
  "iat",
  "exp",
  "nbf",
  "iss",
  "aud",
  "sub",
  "jti",
  "permissions",
]);

module.exports = { RESERVED_CLAIMS };
