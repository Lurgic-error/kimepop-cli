const {
  hashRefreshToken,
  signAccessToken,
  mintRefreshToken,
  resolvePermissions,
} = require("../../../core/iam");
const {
  AuthenticationError,
  ConflictError,
  NotFoundError,
  makeActorSnapshot,
} = require("../../../core");

/**
 * Exchanges a refresh token for a fresh pair, rotating the old one out.
 *
 * Generated once and then yours to edit.
 *
 * Refresh tokens are single-use. Presenting one that has already been
 * rotated away means either a replay or a stolen token, and there is no way
 * to tell which — so the whole family is revoked and an event is published
 * for alerting. That is the entire reason sessions carry a familyId.
 *
 * Rotation itself must be atomic: two concurrent refreshes presenting the
 * SAME still-valid token could otherwise both pass the revokedAt check and
 * both mint a new pair. The retiring updateById below passes
 * `expectedVersion`, so only the request that still sees the version it
 * read wins; the loser gets a ConflictError, which is treated exactly like
 * any other invalid refresh — it mints nothing.
 */
module.exports = function buildRefreshSession({
  userRepository,
  sessionRepository,
  makeSession,
  roleCatalogue = {},
  eventsHandler,
  AuthEvents,
  makeEvent,
  handleServiceError,
  config,
}) {
  const invalid = () => new AuthenticationError("Your session has expired. Sign in again.");

  return async function refreshSession({
    refreshToken,
    userAgent = null,
    ipAddress = null,
    correlationId = null,
  }) {
    try {
      if (typeof refreshToken !== "string" || !refreshToken) throw invalid();

      const session = await sessionRepository.findByRefreshTokenHash(
        hashRefreshToken(refreshToken)
      );
      if (!session) throw invalid();

      if (session.revokedAt) {
        // Already rotated away — replay or theft. Revoke everything.
        await sessionRepository.revokeFamily(session.familyId, "refresh-token-reuse");
        eventsHandler.publish(
          AuthEvents.SESSION_REUSE_DETECTED,
          makeEvent({
            eventName: AuthEvents.SESSION_REUSE_DETECTED,
            actor: null,
            // The retired session already names the account — carry it so
            // the audit record identifies who was targeted, same as every
            // other auth event (§16.2).
            entity: { userId: session.userId },
            reason: "A retired refresh token was presented.",
            metadata: { userId: session.userId, familyId: session.familyId, ipAddress, userAgent },
            correlationId,
          })
        );
        throw invalid();
      }

      if (new Date(session.expiresAt) <= new Date()) throw invalid();

      // A plain findById — it projects passwordHash away, which is exactly
      // right here: refresh never needs it. It throws instead of returning
      // null when the account is gone, so that is folded into the same
      // "inactive account" handling as a suspended/archived user below.
      // Only a NotFoundError is treated as "the account is gone" — any other
      // failure (a transient database error, for instance) must not be
      // silently read as "revoke this user's whole session family" and is
      // left to propagate to the outer catch / handleServiceError instead.
      let account = null;
      try {
        account = await userRepository.findById(session.userId);
      } catch (error) {
        if (!(error instanceof NotFoundError)) throw error;
        account = null;
      }

      if (!account || account.isArchived || (account.status && account.status !== "active")) {
        await sessionRepository.revokeFamily(session.familyId, "account-inactive");
        throw invalid();
      }

      try {
        // The entity, not the repository, owns `version` (§9.1): it is the
        // incremented value passed here — not anything the repository
        // derives on its own — that expectedVersion is compared against, so
        // this $set must carry the bump itself or the filter matches every
        // concurrent writer and rotation stops being atomic.
        await sessionRepository.updateById(
          session.sessionId,
          {
            revokedAt: new Date(),
            revokedReason: "rotated",
            version: session.version + 1,
          },
          { expectedVersion: session.version }
        );
      } catch (error) {
        if (error instanceof ConflictError) throw invalid();
        throw error;
      }

      const next = mintRefreshToken();
      // Same reasoning as login.js: sessionId has no schema default, so the
      // new row must come from the entity, which mints one.
      const nextSession = makeSession({
        userId: account.userId,
        refreshTokenHash: next.tokenHash,
        familyId: session.familyId,
        userAgent,
        ipAddress,
        expiresAt: next.expiresAt,
      });
      await sessionRepository.create(nextSession.toObject());

      const permissions = resolvePermissions({
        roles: account.roles,
        directPermissions: account.directPermissions,
        roleCatalogue,
      });

      // Same reasoning as login.js: the full actor snapshot rides on the
      // token, not just userId, so a stale claim set from before this
      // refresh never survives — every refresh re-derives it from the
      // current account record.
      const accessToken = signAccessToken(
        { ...makeActorSnapshot(account), permissions },
        {
          secret: config.auth.jwtSecret,
          issuer: config.auth.jwtIssuer,
          audience: config.auth.jwtAudience,
        }
      );

      // findById applies the WITHOUT_SECRETS projection (strips
      // passwordHash at the query level), but Mongoose's lean() still
      // includes _id/__v unless a projection explicitly excludes them too
      // (Minor review fix) — strip them here so the response matches the
      // documented AuthenticatedUser shape (§22.5), not persistence
      // internals.
      const { passwordHash, _id, __v, ...safeUser } = account;

      eventsHandler.publish(
        AuthEvents.REFRESHED,
        makeEvent({
          eventName: AuthEvents.REFRESHED,
          actor: makeActorSnapshot(account),
          entity: { userId: account.userId },
          metadata: { familyId: session.familyId, ipAddress, userAgent },
          correlationId,
        })
      );

      return { accessToken, refreshToken: next.token, user: safeUser };
    } catch (error) {
      return handleServiceError(error, "Could not refresh the session");
    }
  };
};
