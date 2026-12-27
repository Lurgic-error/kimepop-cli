/**
 * Module spec — issued refresh sessions.
 *
 * Every field is internal: sessions are created and rotated by the auth
 * flow, never by a client. The routes exist so an administrator can see
 * active sessions and revoke one.
 */
module.exports = {
  name: "session",
  domain: "iam",
  basePath: "sessions",
  description: "Refresh sessions issued at login, revocable before expiry.",
  fields: {
    userId: { type: "string", required: true, index: true, internal: true },
    refreshTokenHash: { type: "string", required: true, internal: true },
    // Rotation keeps the family id; replaying a retired token revokes it all.
    familyId: { type: "string", required: true, index: true, internal: true },
    userAgent: { type: "string", internal: true },
    ipAddress: { type: "string", internal: true },
    expiresAt: { type: "date", required: true, index: true, internal: true },
    revokedAt: { type: "date", internal: true },
    revokedReason: { type: "string", internal: true },
  },
  // No create/update route — the auth flow owns a session's lifecycle.
  actions: ["find", "list", "archive"],
  bulk: false,
};
