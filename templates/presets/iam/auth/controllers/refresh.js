/**
 * POST /auth/refresh — exchanges a still-valid refresh token for a fresh
 * access/refresh pair, rotating the old refresh token out.
 *
 * Anonymous by design (see ../routes/authRoutes.js): the refresh token
 * itself is the credential here, so no bearer access token is required.
 */
module.exports = function buildRefreshController({
  authServices,
  validate,
  handleControllerError,
}) {
  return async function refresh(httpRequest) {
    try {
      const { refreshToken } = validate(httpRequest.body);

      const result = await authServices.refreshSession({
        refreshToken,
        ipAddress: httpRequest.ip,
        userAgent: httpRequest.headers["user-agent"],
        correlationId: httpRequest.correlationId,
      });

      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Session refreshed successfully.",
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
