/**
 * POST /auth/logout — revokes one refresh session.
 *
 * Requires a bearer access token (see ../routes/authRoutes.js) purely to
 * attribute the action to an actor for the audit trail; the refresh token
 * being revoked is read from the body, the same way refreshSession.js reads
 * it. `authServices.logout` is itself idempotent (a missing or already-
 * revoked token is a success, not an error — see use-cases/logout.js), so
 * this controller does not special-case that. It also refuses to revoke a
 * session that is not the caller's own (see use-cases/logout.js), which is
 * folded into that same idempotent-success shape rather than surfaced as a
 * distinct error.
 *
 * `ipAddress`/`userAgent` are forwarded the same way `login`/`refresh`
 * already do, so the `LOGGED_OUT` audit record carries them too (§16.2) —
 * this used to be the one auth audit row missing both (Minor review fix).
 */
module.exports = function buildLogoutController({
  authServices,
  validate,
  handleControllerError,
}) {
  return async function logout(httpRequest) {
    try {
      const { refreshToken } = validate(httpRequest.body);

      const result = await authServices.logout({
        refreshToken,
        actor: httpRequest.user,
        ipAddress: httpRequest.ip,
        userAgent: httpRequest.headers["user-agent"],
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Signed out successfully.",
          data: result,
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
