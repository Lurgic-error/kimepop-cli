const { verifyAccessToken } = require("../core/iam/tokens");
const { config } = require("../config");
const { logger } = require("../core/logging/logger");
const { ACTOR_FIELDS } = require("../core/_generated/actorSnapshot");

// OIDC claim aliases for core actor fields. Keycloak, Entra ID, Auth0, and
// other identity providers use `sub` for the subject and `name` for display
// name. Projects that declare custom fields (employeeId, etc.) must provide
// those claims with matching field names.
const OIDC_CLAIM_ALIASES = {
  userId: ["userId", "sub"],
  fullName: ["fullName", "name"],
};

/**
 * Populates `req.user` for downstream authorize() checks.
 *
 * Replace `toUser` with your identity provider's claim mapping. It reads
 * each of ACTOR_FIELDS (core/_generated/actorSnapshot, derived from the
 * `actor` block in kimepop.config.js). Core fields (userId, fullName, email)
 * accept their standard OIDC claim names as fallbacks (see OIDC_CLAIM_ALIASES
 * above). Declared fields must map from identically-named claims. `permissions`
 * is authorization data, not part of the actor snapshot, so it is carried
 * separately. The shape this returns is reduced to an actor snapshot before
 * any controller sees it (core/utils/actorSnapshot), so extra claims never
 * reach the domain.
 */
function toUser(claims) {
  const user = {};
  for (const field of ACTOR_FIELDS) {
    const claimNames = OIDC_CLAIM_ALIASES[field] || [field];
    let value;
    for (const claimName of claimNames) {
      if (Object.prototype.hasOwnProperty.call(claims, claimName)) {
        value = claims[claimName];
        break;
      }
    }
    user[field] = value ?? null;
  }
  user.permissions = Array.isArray(claims.permissions) ? claims.permissions : [];
  return user;
}

function unauthenticated(res, message) {
  return res.status(401).json({
    success: false,
    message,
    error: { code: "AUTHENTICATION_ERROR", details: [] },
  });
}

if (config.auth.mode === "dev" && config.app.isProduction) {
  throw new Error(
    "AUTH_MODE=dev is refused when NODE_ENV=production. Set AUTH_MODE=jwt."
  );
}

if (config.auth.mode === "dev") {
  logger.warn(
    "AUTH_MODE=dev — every request runs as a local user with all permissions. Never use this outside development."
  );
}

function authenticate(req, res, next) {
  if (config.auth.mode === "dev") {
    req.user = { ...config.auth.devUser };
    return next();
  }

  const header = req.get("authorization") || "";
  const [scheme, token] = header.split(" ");

  if (scheme !== "Bearer" || !token) {
    return unauthenticated(res, "Authentication required.");
  }

  try {
    const claims = verifyAccessToken(token, {
      secret: config.auth.jwtSecret,
      issuer: config.auth.jwtIssuer,
      audience: config.auth.jwtAudience,
    });
    req.user = toUser(claims);
    return next();
  } catch (error) {
    return unauthenticated(
      res,
      error.name === "TokenExpiredError"
        ? "Session expired. Please sign in again."
        : "Invalid authentication token."
    );
  }
}

module.exports = { authenticate };
