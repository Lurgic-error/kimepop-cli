/**
 * Permission middleware (CLAUDE.md §15.2).
 *
 * Returns 401 when no user is attached (authentication middleware did not
 * run, or rejected), 403 when the user lacks the permission. The envelope
 * matches handleControllerError so clients see one error shape from the
 * whole API.
 *
 * Grants are matched three ways, most specific first:
 *   "asset:create"  an exact grant
 *   "asset:*"       every action on one resource
 *   "*"             every permission — a superuser role, and what
 *                   AUTH_MODE=dev attaches locally
 */
function hasPermission(granted, required) {
  if (!Array.isArray(granted)) return false;
  if (granted.includes(required)) return true;
  if (granted.includes("*")) return true;

  const [resource] = String(required).split(":");
  return granted.includes(`${resource}:*`);
}

function authorize(permission) {
  return function authorizeMiddleware(req, res, next) {
    if (!req.user) {
      return res.status(401).json({
        success: false,
        message: "Authentication required.",
        error: { code: "AUTHENTICATION_ERROR", details: [] },
      });
    }

    if (!hasPermission(req.user.permissions, permission)) {
      return res.status(403).json({
        success: false,
        message: `You do not have permission to perform this action.`,
        error: { code: "AUTHORIZATION_ERROR", details: [permission] },
      });
    }

    return next();
  };
}

module.exports = { authorize, hasPermission };
