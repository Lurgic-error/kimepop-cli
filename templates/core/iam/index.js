const {
  hashPassword,
  verifyPassword,
  MIN_PASSWORD_LENGTH,
} = require("./passwords");

const {
  signAccessToken,
  verifyAccessToken,
  mintRefreshToken,
  hashRefreshToken,
  refreshTokenMatches,
  ACCESS_TOKEN_TTL,
  REFRESH_TOKEN_TTL_DAYS,
} = require("./tokens");

const {
  resolvePermissions,
  expandPermissions,
} = require("./permissionResolver");

module.exports = {
  hashPassword,
  verifyPassword,
  MIN_PASSWORD_LENGTH,
  signAccessToken,
  verifyAccessToken,
  mintRefreshToken,
  hashRefreshToken,
  refreshTokenMatches,
  ACCESS_TOKEN_TTL,
  REFRESH_TOKEN_TTL_DAYS,
  resolvePermissions,
  expandPermissions,
};
