/**
 * Revoke one refresh session. The public projections deliberately omit the
 * required digest. Only hydrate it privately, after the record policy check,
 * for entity validation. Never put it in an event or a write payload.
 */
module.exports = function buildArchiveSession({
  sessionRepository,
  makeSession,
  eventsHandler,
  SessionEvents,
  makeEvent,
  assertCanAccessSession,
  enforcePolicy,
  handleServiceError,
}) {
  return async function archiveSession({ sessionId, actor, reason, correlationId = null }) {
    try {
      const previous = await sessionRepository.findById(sessionId);
      await enforcePolicy(assertCanAccessSession(actor, previous), "You may not access this session.");
      const { refreshTokenHash } = await sessionRepository.findById(sessionId, {
        projection: { refreshTokenHash: 1, _id: 0 },
      });
      const record = makeSession({ ...previous, refreshTokenHash }).archive(actor, reason).toObject();
      const { version, isArchived, archivedAt, archivedBy, archiveReason, lastModifiedAt, lastModifiedBy } = record;
      const archived = await sessionRepository.archiveById(
        sessionId,
        {
          version, isArchived, archivedAt, archivedBy, archiveReason, lastModifiedAt, lastModifiedBy,
          revokedAt: archivedAt, revokedReason: "administrator",
        },
        { expectedVersion: previous.version, previous }
      );

      eventsHandler.publish(
        SessionEvents.ARCHIVED,
        makeEvent({
          eventName: SessionEvents.ARCHIVED,
          actor,
          entity: archived,
          previous,
          reason,
          correlationId,
        })
      );

      return archived;
    } catch (error) {
      return handleServiceError(error, "Could not archive the session");
    }
  };
};
