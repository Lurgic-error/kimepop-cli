const { buildMakeRepository } = require("../../../core");

/**
 * §8 — persistence only.
 *
 * `refreshTokenHash` is excluded by both projections, so an administrator
 * listing or reading sessions through `find`/`list` (session.spec.js's only
 * client-facing actions) never sees a hashed refresh token. The auth flow
 * reads it deliberately through `findByRefreshTokenHash` below, which is the
 * only path that ever sees it.
 *
 * The auth flow also needs two queries the built repository does not
 * provide: revoking every session in a token family (a detected
 * refresh-token replay turns into a full logout for that family) and
 * revoking every session for a user (used after a password change). Both
 * are single `updateMany` calls and neither throws when nothing matches —
 * revoking an already-revoked session is a no-op, not an error.
 *
 * Both `updateMany` calls also `$inc` `version`. This looks gratuitous for a
 * bulk revoke — nothing reads `version` back here — but it closes a real
 * hole: `refreshSession.js`'s rotation is atomic only because its retiring
 * `updateById` filters on `expectedVersion`. If a revoke here left `version`
 * untouched, a refresh that had already read one of these sessions (still
 * showing `revokedAt` unset) could complete its own write moments later —
 * same version, filter still matches — and mint a fresh token from a
 * session this call just revoked, defeating the revocation replay detection
 * and password-change revocation exist to enforce. Bumping `version` here
 * means that write's `expectedVersion` filter no longer matches, so it loses
 * with a `ConflictError` instead.
 */
const WITHOUT_SECRETS = { refreshTokenHash: 0 };

module.exports = function makeSessionRepository({ model, handleRepositoryError }) {
  const repository = buildMakeRepository({
    model,
    idField: "sessionId",
    handleRepositoryError,
    defaultProjection: WITHOUT_SECRETS,
    listProjection: WITHOUT_SECRETS,
  });

  return Object.freeze({
    ...repository,

    /**
     * The only read that returns the refresh-token hash. The auth flow uses
     * this to look a session up BY the hash it is presented (rotation,
     * replay detection) — every other caller goes through
     * findById/findOne/findAll, which never see it.
     */
    async findByRefreshTokenHash(refreshTokenHash) {
      try {
        return await model
          .findOne({ refreshTokenHash, isArchived: { $ne: true } })
          .lean()
          .exec();
      } catch (error) {
        return handleRepositoryError(error, "Failed to load the session");
      }
    },

    /**
     * Revokes every un-revoked session sharing `familyId`. Returns how many
     * rows were touched so the caller can tell a real revocation from a
     * no-op.
     */
    async revokeFamily(familyId, reason) {
      try {
        const result = await model
          .updateMany(
            { familyId, revokedAt: { $exists: false } },
            {
              $set: { revokedAt: new Date(), revokedReason: reason },
              $inc: { version: 1 },
            }
          )
          .exec();
        return { revokedCount: result.modifiedCount || 0 };
      } catch (error) {
        return handleRepositoryError(error, "Failed to revoke the session family");
      }
    },

    /**
     * Revokes every un-revoked session for a user, optionally sparing one
     * family (the caller's own, so a password change does not log the actor
     * themselves out).
     */
    async revokeAllForUser(userId, { exceptFamilyId = null } = {}) {
      try {
        const filter = { userId, revokedAt: { $exists: false } };
        if (exceptFamilyId) filter.familyId = { $ne: exceptFamilyId };

        const result = await model
          .updateMany(filter, {
            $set: { revokedAt: new Date(), revokedReason: "password_changed" },
            $inc: { version: 1 },
          })
          .exec();
        return { revokedCount: result.modifiedCount || 0 };
      } catch (error) {
        return handleRepositoryError(error, "Failed to revoke the user's sessions");
      }
    },
  });
};
