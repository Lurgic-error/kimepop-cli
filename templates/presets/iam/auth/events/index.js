const { makeEventName } = require("../../../core/events/eventEnvelope");

/**
 * Domain events published by the auth module (§5.4, §12.5).
 *
 * Not derived from a spec — auth's use cases are hand-written (Task 6), so
 * this file is too. The names still go through `makeEventName`, the same
 * single derivation every generated module's events.js uses, rather than
 * being typed out as literal strings a second time — that duplication is
 * exactly what CLAUDE.md's "one derivation, one place" invariant exists to
 * prevent.
 *
 * The KEYS below (LOGIN_SUCCEEDED, LOGIN_FAILED, REFRESHED, LOGGED_OUT,
 * SESSION_REUSE_DETECTED, SESSION_REVOCATION_FAILED) are load-bearing:
 * use-cases/index.js, login.js, refreshSession.js, logout.js and
 * changePassword.js all reference these exact property names on
 * `AuthEvents`. Renaming a key here breaks every one of them silently —
 * `eventsHandler.publish` on an undefined event name is not an error.
 */
const domain = "iam";
const entity = "auth";

const AuthEvents = Object.freeze({
  LOGIN_SUCCEEDED: makeEventName({ domain, entity, action: "LOGIN_SUCCEEDED" }),
  LOGIN_FAILED: makeEventName({ domain, entity, action: "LOGIN_FAILED" }),
  REFRESHED: makeEventName({ domain, entity, action: "REFRESHED" }),
  LOGGED_OUT: makeEventName({ domain, entity, action: "LOGGED_OUT" }),
  SESSION_REUSE_DETECTED: makeEventName({
    domain,
    entity,
    action: "SESSION_REUSE_DETECTED",
  }),
  // Published by changePassword.js when the password write succeeds but the
  // follow-up revocation of the user's other sessions fails (Task 7 review
  // fix 3). Distinct from LOGIN_FAILED/SESSION_REUSE_DETECTED because it is
  // not a caller-facing failure — the caller's password DID change — it is
  // an operator-facing signal that a security control (session revocation)
  // did not run and may need to be applied manually.
  SESSION_REVOCATION_FAILED: makeEventName({
    domain,
    entity,
    action: "SESSION_REVOCATION_FAILED",
  }),
});

module.exports = { AuthEvents };
