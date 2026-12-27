const { buildMakeHandlers, makeAuditHandler } = require("../../../core");
const { logger } = require("../../../core/logging/logger");
const { AuthEvents } = require("../events");

/**
 * Side effects for auth events (§12.3, §16.1, §16.3).
 *
 * `buildMakeHandlers`'s `subscribers` map only ever wires up entries from
 * its fixed CRUD vocabulary (CREATED/UPDATED/ARCHIVED/RESTORED/DELETED and
 * their bulk forms) — none of the five auth events are one of those, so
 * every subscription here goes through the `custom` escape hatch instead.
 * `middleware` still runs before every one of them, exactly as it would for
 * a lifecycle event, which is what makes one line of audit wiring cover the
 * whole module.
 *
 * `SESSION_REUSE_DETECTED` additionally gets a logged warning: a retired
 * refresh token being replayed is either theft or a client bug, and either
 * way an operator should be alerted, not just have it land quietly in the
 * audit trail alongside every ordinary login.
 *
 * `SESSION_REVOCATION_FAILED` gets the same treatment for the same reason:
 * a password change whose follow-up session revocation failed is a
 * security control that did not run, and an operator needs to know so the
 * remaining sessions can be revoked by hand — see
 * use-cases/changePassword.js for where this is published. The use case
 * itself already logs the failure at the moment it happens; this handler's
 * warning is what makes it visible through the same channel every other
 * auth anomaly (SESSION_REUSE_DETECTED) uses, on top of the audit record
 * every subscription here still gets via `middleware`.
 *
 * `idField: "userId"` is passed to `makeAuditHandler` explicitly, for the
 * same reason `events: AuthEvents` is (see below): `buildMakeHandlers`
 * derives a default `context.idField` from `entityName` via
 * `normalizeEntityName("auth")`, which yields `"authId"` — a field nothing
 * on an auth event's `entity` payload has ever carried. Left to that
 * default, `makeAuditHandler` would resolve `entity["authId"]` on every
 * event, always `undefined`, so every audit row's `entityId` came back
 * `null` regardless of what the use cases published on `entity` (Task 7
 * review fix: an operator investigating a brute-force run against
 * IAM_AUTH_LOGIN_FAILED could not tell which account was targeted). Every
 * auth use case now publishes `entity: { userId }` (or, on the
 * unknown-email branch of login.js — where no account exists to name —
 * the submitted email standing in for it, never a fabricated userId), and
 * this is the one place that tells `makeAuditHandler` which key to read
 * off it. That is "one derivation, one place" for entityId resolution:
 * the shape of `entity` and the key used to read it are decided together,
 * here and in the use cases, not re-guessed per event.
 *
 * `events: AuthEvents` is passed explicitly rather than omitted. Omitting it
 * leaves buildMakeHandlers' default (`events = null`) in effect, and its
 * LIFECYCLE loop reads that as "no event map was given, so derive
 * convention-based names from entityPrefix instead" — it would then quietly
 * subscribe to fabricated names like `AUTH_CREATED`, `AUTH_UPDATED`, ...
 * that nothing ever publishes. Passing the real (truthy) `AuthEvents` object
 * makes every LIFECYCLE lookup miss cleanly instead (none of its keys are
 * CREATED/UPDATED/...), so only the five subscriptions in `custom` below are
 * ever registered.
 */
module.exports = function makeAuthHandlers({ eventsHandler }) {
  return buildMakeHandlers({
    entityName: "auth",
    eventsHandler,
    events: AuthEvents,
    middleware: [makeAuditHandler({ entityType: "Auth", idField: "userId" })],
    custom: ({ subscribe }) => {
      subscribe(AuthEvents.LOGIN_SUCCEEDED);
      subscribe(AuthEvents.LOGIN_FAILED);
      subscribe(AuthEvents.REFRESHED);
      subscribe(AuthEvents.LOGGED_OUT);
      subscribe(AuthEvents.SESSION_REUSE_DETECTED, async (payload) => {
        logger.warn(
          {
            userId: payload?.metadata?.userId,
            familyId: payload?.metadata?.familyId,
            ipAddress: payload?.metadata?.ipAddress,
            correlationId: payload?.correlationId,
          },
          "Refresh-token reuse detected — a retired refresh token was presented. Possible session theft."
        );
      });
      subscribe(AuthEvents.SESSION_REVOCATION_FAILED, async (payload) => {
        logger.warn(
          {
            userId: payload?.actor?.userId,
            reason: payload?.reason,
            correlationId: payload?.correlationId,
          },
          "A password change succeeded but revoking the user's other sessions failed. Manual revocation may be needed."
        );
      });
    },
  });
};
