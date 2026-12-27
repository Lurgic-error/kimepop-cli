/**
 * Changes the acting user's own password.
 *
 * Not derived from user.spec.js — password change is not a CRUD action, so
 * this use case and its wiring in use-cases/index.js are hand-written.
 *
 * The current password is verified against the stored hash before anything
 * is written. `hashPassword` enforces the minimum length on the new
 * password independently of the validator, so this holds even if the use
 * case is called directly. No password material of any kind — plaintext or
 * hash — ever reaches the event payload or the return value: a caller only
 * ever learns whether the change succeeded.
 *
 * Looks the account up by `actor.userId`, via
 * `userRepository.findForAuthenticationById`, not by `actor.email`. `email`
 * is unique-indexed but mutable: a token minted before an email change
 * still carries the stale address, and because the index is unique, that
 * stale address can later belong to a *different* account — an auth-
 * critical lookup must not key on it. `userId` is what the token actually
 * authenticates and cannot go stale this way.
 *
 * Revoking the user's other sessions is the auth module's job (Task 7),
 * specifically its own `changePassword` use case, which calls this one and
 * then revokes sessions after it succeeds — see
 * templates/presets/iam/auth/use-cases/changePassword.js.
 */
module.exports = function buildChangePassword({
  userRepository,
  hashPassword,
  verifyPassword,
  eventsHandler,
  UserEvents,
  makeEvent,
  handleServiceError,
  AuthenticationError,
}) {
  return async function changePassword({
    actor,
    currentPassword,
    newPassword,
    correlationId = null,
  }) {
    try {
      // The only read that ever returns passwordHash, keyed by the stable
      // userId rather than the mutable email — see the doc comment above.
      const existing = await userRepository.findForAuthenticationById(actor.userId);

      const currentIsValid =
        existing && (await verifyPassword(currentPassword, existing.passwordHash));
      if (!currentIsValid) {
        throw new AuthenticationError("Your current password is incorrect.");
      }

      const passwordHash = await hashPassword(newPassword);

      await userRepository.updateById(existing.userId, {
        passwordHash,
        mustChangePassword: false,
      });

      eventsHandler.publish(
        UserEvents.PASSWORD_CHANGED,
        makeEvent({
          eventName: UserEvents.PASSWORD_CHANGED,
          actor,
          entity: { userId: existing.userId },
          correlationId,
        })
      );

      // Never the user record: a hash must not be able to leak through the
      // response, even by accident.
      return { changed: true };
    } catch (error) {
      return handleServiceError(error, "Could not change the password");
    }
  };
};
