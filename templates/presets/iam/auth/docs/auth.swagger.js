/**
 * OpenAPI documentation for the auth module's five routes (§22.1).
 *
 * Hand-written, not generated: unlike every spec-driven module (whose
 * `_generated/<entity>.swagger.js` comes out of `generators/swagger.js`),
 * there is no `auth.spec.js` for a generator to read (see this module's own
 * `index.js` and README for why). This file follows §22.1's recommended
 * authored layout instead — `docs/<entity>.swagger.js` plus `docs/index.js`
 * — rather than the `_generated/` convention spec-driven modules use, since
 * nothing here is ever regenerated or could drift from a spec that does not
 * exist.
 *
 * `swagger.config.js`'s `apis` glob (`**\/*.swagger.js`) picks this file up
 * from any depth, so no further wiring is needed for `/docs` and
 * `/docs.json` to include it — swagger-jsdoc reads the `@swagger` block
 * comments below directly from this file's source, the same way it reads
 * every generated module's.
 *
 * Every schema below was written by reading the actual validator
 * (`../validators/index.js`, plus the users module's own
 * `validateChangePassword`) and the actual controller/use-case return
 * shape (`../controllers/`, `../use-cases/`) — not invented. In particular:
 *
 *   - `passwordHash` is never documented anywhere in this file. The
 *     `AuthenticatedUser` schema below is deliberately its own schema, not
 *     `$ref: '#/components/schemas/User'` — the generated `User` schema
 *     (from `users.spec.js`) currently includes `passwordHash` as a
 *     property (a pre-existing gap in `generators/swagger.js`, which reads
 *     the full field list rather than excluding fields no projection ever
 *     returns; out of scope for this file to fix). Referencing it here
 *     would have re-published that leak on two more routes. What login and
 *     refresh actually return is `const { passwordHash, ...safeUser } =
 *     user` — every field except the hash — so `AuthenticatedUser` lists
 *     that shape directly instead.
 *   - No refresh-token hash is documented either: `refreshToken` in every
 *     request/response schema below is the opaque bearer value a client
 *     holds, never `refreshTokenHash` (which never leaves
 *     `sessions/repositories`).
 */

/**
 * @swagger
 * tags:
 *   - name: Identity and Access - Authentication
 *     description: Sign in, refresh a session, sign out, read the caller's own identity, and change the caller's own password. The one hand-written router in the framework (see routes/authRoutes.js) — login and refresh are the two endpoints every other route sits behind.
 *
 * components:
 *   schemas:
 *     AuthenticatedUser:
 *       type: object
 *       description: >
 *         The signed-in account, as returned by /login and /refresh —
 *         every field the user document carries except `passwordHash`,
 *         which never leaves the server (userRepository.js's
 *         WITHOUT_SECRETS projection strips it from every read except the
 *         two auth-only lookups that need it internally).
 *       properties:
 *         userId: { type: string, example: "3f1c8b0e-9d2a-4f7e-8c11-2b6a5d4e7c90" }
 *         email: { type: string, format: email, example: "grace@example.org" }
 *         fullName: { type: string, example: "Grace Mushi" }
 *         roles:
 *           type: array
 *           items: { type: string }
 *           example: ["clerk"]
 *         directPermissions:
 *           type: array
 *           items: { type: string }
 *           example: []
 *         mustChangePassword: { type: boolean, example: false }
 *         status: { type: string, enum: [active, suspended, archived], example: active }
 *         isArchived: { type: boolean, example: false }
 *         lastLoginAt: { type: string, format: date-time, nullable: true }
 *         failedLoginAttempts: { type: integer, example: 0 }
 *         lockedUntil: { type: string, format: date-time, nullable: true }
 *         version: { type: integer, example: 1 }
 *         createdAt: { type: string, format: date-time }
 *         lastModifiedAt: { type: string, format: date-time }
 *
 *     LoginRequest:
 *       type: object
 *       required: [email, password]
 *       properties:
 *         email: { type: string, format: email, example: "grace@example.org" }
 *         password: { type: string, format: password, minLength: 12, example: "correct horse battery staple" }
 *
 *     RefreshRequest:
 *       type: object
 *       required: [refreshToken]
 *       properties:
 *         refreshToken:
 *           type: string
 *           description: The opaque refresh token returned by a previous /login or /refresh call.
 *
 *     LogoutRequest:
 *       type: object
 *       description: >
 *         The refresh token is optional and deliberately lenient to
 *         validate: a missing or already-invalid token is a no-op success
 *         (see use-cases/logout.js), not a 400, so a client retrying a
 *         logout it already completed never gets an error it cannot act
 *         on.
 *       properties:
 *         refreshToken:
 *           type: string
 *           description: The session to revoke. Omitting it, or presenting one that does not resolve to a live session (or to a session belonging to someone else), still succeeds.
 *
 *     ChangePasswordRequest:
 *       type: object
 *       required: [currentPassword, newPassword]
 *       properties:
 *         currentPassword: { type: string, format: password }
 *         newPassword:
 *           type: string
 *           format: password
 *           minLength: 12
 *           description: Must be at least 12 characters and must differ from currentPassword.
 *
 *     TokenPair:
 *       type: object
 *       properties:
 *         accessToken:
 *           type: string
 *           description: A short-lived JWT carrying the caller's full actor snapshot (userId, fullName, email, and any field a project declares in kimepop.config.js) plus resolved permissions. Send it as "Authorization Bearer <accessToken>".
 *         refreshToken:
 *           type: string
 *           description: A single-use opaque token. Presenting it to /refresh rotates it for a new pair; presenting an already-rotated one revokes the whole session family (see use-cases/refreshSession.js).
 *         user:
 *           $ref: '#/components/schemas/AuthenticatedUser'
 *
 *   responses:
 *     TooManyRequests:
 *       description: >
 *         Rate-limited by rateLimit.js's per-(IP, email) or per-IP counter
 *         before the request ever reaches login.js. Not the same envelope
 *         shape as ErrorEnvelope's typical AppError responses — this one
 *         is written directly by the rate-limiting middleware.
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               success: { type: boolean, example: false }
 *               message: { type: string, example: "Too many sign-in attempts. Please try again later." }
 *               error:
 *                 type: object
 *                 properties:
 *                   code: { type: string, example: "RATE_LIMITED" }
 *                   details: { type: array, items: {} }
 */

/**
 * @swagger
 * /api/v1/auth/login:
 *   post:
 *     summary: Sign in with email and password
 *     description: >
 *       Exchanges credentials for an access token and a refresh session.
 *       Anonymous — this is one of the two endpoints every other route in
 *       the framework sits behind. Unknown email, wrong password, and a
 *       locked account all fail with the exact same generic message and
 *       comparable timing (see use-cases/login.js) so a caller cannot
 *       enumerate accounts or learn an account's lock state. Rate-limited
 *       per (client IP, submitted email) and per client IP alone — see
 *       rateLimit.js.
 *     tags: [Identity and Access - Authentication]
 *     security: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/LoginRequest' }
 *     responses:
 *       200:
 *         description: Signed in successfully.
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data: { $ref: '#/components/schemas/TokenPair' }
 *       400:
 *         $ref: '#/components/responses/ValidationError'
 *       401:
 *         description: Email or password is incorrect, or the account is not active. The same generic message covers an unknown email, a wrong password, and a locked account — see use-cases/login.js for why the lock is never disclosed to the caller.
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/ErrorEnvelope' }
 *       429:
 *         $ref: '#/components/responses/TooManyRequests'
 */

/**
 * @swagger
 * /api/v1/auth/refresh:
 *   post:
 *     summary: Exchange a refresh token for a fresh token pair
 *     description: >
 *       Rotates the presented refresh token out and mints a new
 *       access/refresh pair in the same session family. Anonymous — the
 *       refresh token itself is the credential, so no bearer access token
 *       is required. Presenting a token that has already been rotated away
 *       revokes the whole session family and is treated as theft/replay
 *       (see use-cases/refreshSession.js).
 *     tags: [Identity and Access - Authentication]
 *     security: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/RefreshRequest' }
 *     responses:
 *       200:
 *         description: Session refreshed successfully.
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data: { $ref: '#/components/schemas/TokenPair' }
 *       400:
 *         $ref: '#/components/responses/ValidationError'
 *       401:
 *         description: The refresh token is missing, unknown, expired, already rotated away, or the account it belongs to is no longer active. Always the same generic "session expired" message — see use-cases/refreshSession.js.
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/ErrorEnvelope' }
 */

/**
 * @swagger
 * /api/v1/auth/logout:
 *   post:
 *     summary: Revoke a refresh session
 *     description: >
 *       Revokes one refresh session. Requires a bearer access token purely
 *       to attribute the action to an actor for the audit trail — the
 *       session to revoke is identified by the refresh token in the body,
 *       not by the caller's identity. Idempotent: a missing or
 *       already-revoked token is a success, not an error. Also refuses to
 *       revoke a session that does not belong to the acting user, folded
 *       into that same idempotent-success shape rather than surfaced as a
 *       distinct error (see use-cases/logout.js).
 *     tags: [Identity and Access - Authentication]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/LogoutRequest' }
 *     responses:
 *       200:
 *         description: Signed out successfully (always, whether or not a live session existed to revoke).
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: object
 *                       properties:
 *                         revoked: { type: boolean, example: true }
 *       401:
 *         $ref: '#/components/responses/AuthenticationError'
 */

/**
 * @swagger
 * /api/v1/auth/me:
 *   get:
 *     summary: Get the caller's own identity and permissions
 *     description: >
 *       Returns the actor snapshot and resolved permissions already
 *       attached to the request by the access token — no database read.
 *     tags: [Identity and Access - Authentication]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Current session retrieved successfully.
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: object
 *                       properties:
 *                         user: { $ref: '#/components/schemas/ActorSnapshot' }
 *                         permissions:
 *                           type: array
 *                           items: { type: string }
 *                           example: ["asset:read", "asset:archive"]
 *       401:
 *         $ref: '#/components/responses/AuthenticationError'
 */

/**
 * @swagger
 * /api/v1/auth/change-password:
 *   post:
 *     summary: Change the caller's own password
 *     description: >
 *       Verifies the current password, writes the new one, then revokes
 *       every REFRESH session belonging to the caller — including the one
 *       making this request; there is no way to spare it (see
 *       use-cases/changePassword.js). This does NOT revoke the caller's
 *       current ACCESS token: it is a self-contained JWT with no
 *       revocation mechanism, and stays valid for up to 15 minutes after
 *       this call regardless of the response below — for the caller and
 *       for anyone else holding a copy of it. If the account may be
 *       compromised, treat that token as live for the rest of its natural
 *       lifetime, not signed out. If the password write succeeds but the
 *       follow-up session revocation fails, the response still succeeds
 *       (the password DID change) but reports `sessionsRevoked: false`
 *       and says so plainly rather than pretending every session was
 *       ended — this is the partial-success response, not a 500.
 *     tags: [Identity and Access - Authentication]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/ChangePasswordRequest' }
 *     responses:
 *       200:
 *         description: >
 *           Password changed successfully. `data.sessionsRevoked` is
 *           `true` when every other session was also ended, or `false`
 *           for the partial-success case described above — both are HTTP
 *           200, distinguished only by this field and the message text.
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: object
 *                       properties:
 *                         changed: { type: boolean, example: true }
 *                         sessionsRevoked: { type: boolean, example: true }
 *       400:
 *         $ref: '#/components/responses/ValidationError'
 *       401:
 *         description: No valid access token, or the submitted currentPassword is incorrect.
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/ErrorEnvelope' }
 */

// This file exists only to carry @swagger annotations; swagger-jsdoc reads
// them from the comments above, the same way it reads every generated
// module's _generated/<entity>.swagger.js.
module.exports = {};
