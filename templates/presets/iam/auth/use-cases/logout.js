const { hashRefreshToken } = require("../../../core/iam");
const { ConflictError, makeActorSnapshot } = require("../../../core");

/**
 * Revokes a refresh session.
 *
 * Generated once and then yours to edit.
 *
 * Idempotent by design: a client clearing a token that is already gone (or
 * was never real) gets a success, because there is nothing useful it could
 * do with an error. Looks the session up the same way refreshSession.js
 * does — by the hashed token, via findByRefreshTokenHash — rather than
 * findOne, so a missing token is a plain `null`, not a thrown NotFoundError
 * to catch.
 *
 * The revoking write carries the entity's incremented `version` and an
 * `expectedVersion` filter, exactly like refreshSession.js's own retiring
 * write. Without that, a refresh that read this session moments before
 * logout completes would still match its own (stale) expectedVersion and
 * rotate through — the caller sees "logged out" while a live refresh token
 * survives underneath it. A ConflictError here means someone else (another
 * logout, or a concurrent rotation) already moved the session past the
 * version this call read; that is still "logged out", so it is treated as
 * success rather than an error the caller needs to see.
 *
 * Ownership: when an actor is present, the session must actually belong to
 * them. Without this, an authenticated caller who somehow holds a raw
 * refresh token issued to someone else (a leaked value, a shared machine,
 * a logging mistake upstream) could revoke that OTHER user's session
 * through this endpoint — the route only checks that the CALLER has a
 * valid access token, never that the token in the body is theirs. A
 * mismatch is treated exactly like "no such session": a quiet no-op
 * success, not a distinct error, so this endpoint discloses nothing about
 * whether a token it does not act on belongs to someone else or does not
 * exist at all. Only checked when an actor is present — a call with no
 * actor (actor === null) has no identity to compare against, so it keeps
 * behaving exactly as it did before this check existed: logging out with
 * only the refresh token and no access token is a legitimate call this
 * must not start refusing — possessing the token is the only proof
 * available in that case, the same as it always was.
 *
 * `ipAddress`/`userAgent` (Minor review fix): `LOGGED_OUT` used to publish
 * neither, so its audit record was the one auth row missing both §16.2
 * fields every other auth event already carries. Forwarded unchanged from
 * the controller into `metadata`, the same shape `login`/`refreshSession`
 * already use — `makeAuditHandler` reads `payload.metadata.ipAddress`/
 * `.userAgent` directly.
 */
module.exports = function buildLogout({
  sessionRepository,
  eventsHandler,
  AuthEvents,
  makeEvent,
  handleServiceError,
}) {
  return async function logout({
    refreshToken,
    actor = null,
    ipAddress = null,
    userAgent = null,
    correlationId = null,
  }) {
    try {
      if (typeof refreshToken !== "string" || !refreshToken) {
        return { revoked: true };
      }

      const session = await sessionRepository.findByRefreshTokenHash(
        hashRefreshToken(refreshToken)
      );
      if (!session) return { revoked: true };

      if (actor && session.userId !== actor.userId) {
        return { revoked: true };
      }

      if (!session.revokedAt) {
        try {
          await sessionRepository.updateById(
            session.sessionId,
            {
              revokedAt: new Date(),
              revokedReason: "logout",
              version: session.version + 1,
            },
            { expectedVersion: session.version }
          );
        } catch (error) {
          if (!(error instanceof ConflictError)) throw error;
          // Already revoked by a concurrent request between our read and
          // our write — logging out something already gone is a no-op.
        }
      }

      eventsHandler.publish(
        AuthEvents.LOGGED_OUT,
        makeEvent({
          eventName: AuthEvents.LOGGED_OUT,
          actor: makeActorSnapshot(actor),
          entity: { userId: session.userId },
          metadata: { familyId: session.familyId, ipAddress, userAgent },
          correlationId,
        })
      );

      return { revoked: true };
    } catch (error) {
      return handleServiceError(error, "Could not sign out");
    }
  };
};
