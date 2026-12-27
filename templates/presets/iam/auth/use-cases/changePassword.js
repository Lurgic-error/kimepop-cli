/**
 * Changes the caller's own password and then revokes every other session
 * they hold — both writes owned by one use case, in this order, so their
 * ordering and failure handling live in exactly one place (§9, §10.1).
 *
 * Generated once and then yours to edit.
 *
 * Revocation must run AFTER the password write, never before: revoking
 * first would sign a user out just for mistyping their current password,
 * before the change was ever confirmed to be theirs to make.
 *
 * `userServices.changePassword` (Task 5) is called as-is, not reimplemented
 * here — it already owns the account lookup (by `actor.userId`, not the
 * mutable `actor.email` — see that file's own doc comment), the current-
 * password check, the hash, and publishing `UserEvents.PASSWORD_CHANGED`.
 * If it throws, that error already went through `handleServiceError`
 * (§14), so it is left to propagate untouched — this use case adds nothing
 * on that path.
 *
 * The revocation step is different on purpose: it is NOT wrapped in the
 * same try/catch as the password write, and its failure is NOT routed
 * through `handleServiceError` (which always throws). By the time this
 * runs, the password has already changed — successfully, durably. If
 * `sessionRepository.revokeAllForUser` then throws (a transient database
 * error, say), turning that into a 500 would be the worst possible
 * outcome: the client sees a failure, retries with what is now the WRONG
 * "current" password, gets "incorrect", and gives up — while every
 * refresh token this revocation exists to invalidate stays live
 * indefinitely. So a revocation failure is logged, published as its own
 * event so operators can see and act on it, and reported back to the
 * caller as a partial success they can act on too (see the auth module's
 * changePassword controller for the response wording) — never swallowed,
 * and never a bare 500 that hides which half of the operation actually
 * failed.
 *
 * `ipAddress`/`userAgent` (Minor review fix): `SESSION_REVOCATION_FAILED`
 * used to publish no `metadata` at all, so its audit record was the only
 * auth row with neither §16.2 field. Forwarded from the controller, the
 * same shape every other auth event uses.
 */
module.exports = function buildChangePassword({
  userServices,
  sessionRepository,
  eventsHandler,
  AuthEvents,
  makeEvent,
  logger,
}) {
  return async function changePassword({
    actor,
    currentPassword,
    newPassword,
    ipAddress = null,
    userAgent = null,
    correlationId = null,
  }) {
    // Any failure here (wrong current password, validation, a repository
    // error) is already a typed AppError from userServices.changePassword's
    // own handleServiceError — nothing to add, so it is not caught here.
    await userServices.changePassword({
      actor,
      currentPassword,
      newPassword,
      correlationId,
    });

    try {
      const { revokedCount } = await sessionRepository.revokeAllForUser(actor.userId);
      return { changed: true, sessionsRevoked: true, revokedCount };
    } catch (error) {
      // Deliberately not handleServiceError: that always throws, and
      // throwing here would report the password change itself as failed
      // when it did not. See the doc comment above for why this is logged
      // and published instead of swallowed or turned into a 500.
      logger.error(
        {
          err: error?.stack || error?.message,
          userId: actor?.userId,
          correlationId,
        },
        "Password changed successfully, but revoking the user's other sessions failed"
      );

      eventsHandler.publish(
        AuthEvents.SESSION_REVOCATION_FAILED,
        makeEvent({
          eventName: AuthEvents.SESSION_REVOCATION_FAILED,
          actor,
          entity: { userId: actor.userId },
          reason: error?.message || "Unknown error while revoking sessions",
          metadata: { ipAddress, userAgent },
          correlationId,
        })
      );

      return { changed: true, sessionsRevoked: false };
    }
  };
};
