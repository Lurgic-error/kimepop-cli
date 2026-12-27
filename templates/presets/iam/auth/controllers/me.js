/**
 * GET /auth/me — returns the caller's own actor snapshot and resolved
 * permissions.
 *
 * No use case: `makeControllerCallback` already reduces the authenticated
 * request to an actor snapshot (`httpRequest.user`) and carries the
 * permissions the access token was signed with (`httpRequest.permissions`)
 * separately (core/utils/controllerCallback.js). There is nothing to fetch
 * and nothing to orchestrate — this controller only shapes the response,
 * from two properties already resolved onto the request. Nothing here can
 * throw, so there is no `handleControllerError` to route through and no
 * try/catch around a plain object literal.
 */
module.exports = function buildMeController() {
  return async function me(httpRequest) {
    return {
      statusCode: 200,
      body: {
        success: true,
        message: "Current session retrieved successfully.",
        data: {
          user: httpRequest.user,
          permissions: httpRequest.permissions,
        },
      },
    };
  };
};
