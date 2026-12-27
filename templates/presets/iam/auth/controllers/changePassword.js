/**
 * POST /auth/change-password — changes the caller's own password and ends
 * every other session they hold.
 *
 * §10.1: a controller maps HTTP in and out and calls exactly one use case —
 * it must never reach into a repository itself. The password write and the
 * session-revocation write are ordered and owned together by
 * `authServices.changePassword` (`use-cases/changePassword.js`); this
 * controller's only job is turning that use case's result into an HTTP
 * response.
 *
 * On success every REFRESH session for this user is revoked, including the
 * one the caller is using right now — there is no way to spare it. Sparing
 * the caller's own session would need its token family id, and the access
 * token does not carry one; inventing that is Task 3 work (see the sessions
 * repository's `revokeAllForUser` doc comment for the same limitation from
 * the other side).
 *
 * Minor review fix: "every session ... has been signed out" overstated what
 * revocation actually does. `revokeAllForUser` revokes refresh SESSIONS —
 * the rows this module's own tokens.js doc comment describes as what a
 * refresh call consumes — not the already-issued ACCESS token. That token
 * is a self-contained, unrevocable JWT (see tokens.js's own module
 * comment): it stays valid for up to `ACCESS_TOKEN_TTL` after this call,
 * for the caller AND for anyone else who holds a copy of it. For the one
 * flow whose entire premise is "my account may be compromised", that
 * residual window is exactly the number the caller needs, not an
 * unqualified "signed out". Both success messages below say so explicitly.
 *
 * If the password changed but the follow-up revocation failed
 * (`sessionsRevoked: false`), the response still succeeds — the password
 * genuinely did change — but says so plainly rather than pretending every
 * session was ended. `AuthEvents.SESSION_REVOCATION_FAILED` (published by
 * the use case) is what lets an operator notice and revoke the remaining
 * sessions by hand.
 *
 * `accessTokenTtlMinutes` is injected rather than derived here (§10.1 —
 * a controller receives its dependencies via factory injection; it does
 * not reach into `core/iam` itself the way a use case might). `../controllers/index.js`
 * wires in the real number, parsed from `core/iam`'s own `ACCESS_TOKEN_TTL`
 * constant — the same value `tokens.js` actually signs access tokens
 * with — so this message can never drift from what the token's real TTL
 * is without both changing together.
 */
module.exports = function buildChangePasswordController({
  authServices,
  validate,
  handleControllerError,
  accessTokenTtlMinutes,
}) {
  return async function changePassword(httpRequest) {
    try {
      const { currentPassword, newPassword } = validate(httpRequest.body);
      const actor = httpRequest.user;

      const result = await authServices.changePassword({
        actor,
        currentPassword,
        newPassword,
        ipAddress: httpRequest.ip,
        userAgent: httpRequest.headers["user-agent"],
        correlationId: httpRequest.correlationId,
      });

      if (result.sessionsRevoked === false) {
        return {
          statusCode: 200,
          body: {
            success: true,
            message:
              `Password changed successfully, but signing out your other sessions failed — please revoke them manually or contact an administrator. Your current access token also stays valid for up to ${accessTokenTtlMinutes} more minutes regardless.`,
            data: { changed: true, sessionsRevoked: false },
          },
        };
      }

      return {
        statusCode: 200,
        body: {
          success: true,
          message:
            `Password changed successfully. Every other session has been signed out — please sign in again there. Your current access token cannot be revoked and stays valid for up to ${accessTokenTtlMinutes} more minutes regardless — if your account may be compromised, treat it as live until then.`,
          data: { changed: true, sessionsRevoked: true },
        },
      };
    } catch (error) {
      return handleControllerError(error, {
        log: httpRequest.log,
        correlationId: httpRequest.correlationId,
      });
    }
  };
};
