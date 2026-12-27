const { buildMakeRepository } = require("../../../core");

/**
 * §8 — persistence only.
 *
 * `passwordHash` is excluded by both projections, so it cannot reach a
 * response, an event payload or a log line by accident. The auth flow reads
 * it deliberately through `findForAuthentication` / `findForAuthenticationById`
 * below — the only two paths that ever see it.
 */
const WITHOUT_SECRETS = { passwordHash: 0 };

module.exports = function makeUserRepository({ model, handleRepositoryError }) {
  const repository = buildMakeRepository({
    model,
    idField: "userId",
    handleRepositoryError,
    defaultProjection: WITHOUT_SECRETS,
    listProjection: WITHOUT_SECRETS,
  });

  return Object.freeze({
    ...repository,

    /**
     * The only read that returns the password hash keyed by email. Used by
     * login, which has nothing but a submitted email to look the account up
     * by. Not used by change-password (see findForAuthenticationById below)
     * — email is unique-indexed but mutable, so a token minted before an
     * email change would otherwise resolve to a *different* account after
     * one.
     */
    async findForAuthentication(email) {
      try {
        return await model
          .findOne({ email: String(email).toLowerCase().trim(), isArchived: { $ne: true } })
          .lean()
          .exec();
      } catch (error) {
        return handleRepositoryError(error, "Failed to load the user");
      }
    },

    /**
     * The password-hash-bearing lookup keyed by `userId` instead of email.
     * `userId` is what an access token actually authenticates — stable for
     * the life of the account, unlike `email` — so this is the correct read
     * for any auth-critical action taken on the caller's own account
     * (change-password) rather than re-deriving identity from a claim that
     * can go stale the moment a user's email changes.
     *
     * The built `findById` cannot serve this: it applies `defaultProjection`
     * (`{ passwordHash: 0 }`) deliberately, so the hash never reaches an
     * ordinary caller. The `isArchived: { $ne: true }` guard matches
     * `findForAuthentication`'s — an archived account must not regain the
     * ability to change its own password.
     */
    async findForAuthenticationById(userId) {
      try {
        return await model
          .findOne({ userId, isArchived: { $ne: true } })
          .lean()
          .exec();
      } catch (error) {
        return handleRepositoryError(error, "Failed to load the user");
      }
    },
  });
};
