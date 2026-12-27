const { randomUUID } = require("crypto");

const {
  hashPassword,
  verifyPassword,
  signAccessToken,
  mintRefreshToken,
  resolvePermissions,
} = require("../../../core/iam");
const { AuthenticationError, makeActorSnapshot } = require("../../../core");

const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MINUTES = 15;

// Verified against this when no user matches, so both paths do real work.
// Hoisted to module scope (not inside buildLogin) so the derivation happens
// once per process no matter how often the composition root rebuilds the
// login closure — index.js rebuilds it on every call so a role edit takes
// effect without a restart, and a per-closure memo would be discarded on
// every one of those rebuilds, silently reintroducing the timing oracle this
// exists to close. Stays lazy: nothing here runs scrypt at require time.
let decoyHashPromise = null;
const decoyHash = () => {
  if (!decoyHashPromise) {
    decoyHashPromise = hashPassword("decoy-password-for-constant-time");
  }
  return decoyHashPromise;
};

/**
 * Exchanges credentials for an access token and a refresh session.
 *
 * Generated once and then yours to edit.
 *
 * Three properties are load-bearing and easy to break:
 *
 * 1. Unknown email and wrong password must be indistinguishable — same
 *    message, same code, and comparable timing. The dummy verification on
 *    the unknown-user path exists solely so an attacker cannot enumerate
 *    accounts by measuring how fast the rejection comes back.
 * 2. A wrong password must fail with the SAME generic message regardless of
 *    whether the account is locked, suspended or archived. Checking lock or
 *    status before the password is verified would let an unauthenticated
 *    caller learn an account's state — locked vs merely a wrong guess —
 *    without ever knowing the password. Suspended/archived status is
 *    disclosed once the password has already been proven correct; a lock
 *    never is disclosed to the caller at all, correct password or not — see
 *    the lock check below for why.
 * 3. The plaintext password is consumed here and never stored, logged or
 *    published.
 */
module.exports = function buildLogin({
  userRepository,
  sessionRepository,
  makeSession,
  roleCatalogue = {},
  eventsHandler,
  AuthEvents,
  makeEvent,
  handleServiceError,
  config,
}) {
  const invalid = () =>
    new AuthenticationError("Email or password is incorrect.");

  return async function login({
    email,
    password,
    userAgent = null,
    ipAddress = null,
    correlationId = null,
  }) {
    try {
      const normalizedEmail = String(email || "").toLowerCase().trim();
      const user = await userRepository.findForAuthentication(normalizedEmail);

      if (!user) {
        // Do the work anyway; then fail exactly as a wrong password does.
        await verifyPassword(String(password || ""), await decoyHash());
        eventsHandler.publish(
          AuthEvents.LOGIN_FAILED,
          makeEvent({
            eventName: AuthEvents.LOGIN_FAILED,
            actor: null,
            // No account exists to derive a real userId from — never
            // invent one. The submitted email is already recorded in
            // metadata below, so using that same value as the audit
            // record's entity identifier (via handlers/authHandlers.js's
            // `idField: "userId"`) discloses nothing new; it is only what
            // lets an operator searching the audit trail see which
            // (nonexistent) account a brute-force run was aimed at.
            entity: { userId: normalizedEmail },
            reason: "unknown-email",
            metadata: { email: normalizedEmail, ipAddress, userAgent },
            correlationId,
          })
        );
        throw invalid();
      }

      // Password first, regardless of lock/status — see property 2 above.
      const correct = await verifyPassword(
        String(password || ""),
        user.passwordHash || (await decoyHash())
      );

      if (!correct) {
        const attempts = (user.failedLoginAttempts || 0) + 1;
        await userRepository.updateById(user.userId, {
          failedLoginAttempts: attempts,
          ...(attempts >= MAX_FAILED_ATTEMPTS
            ? { lockedUntil: new Date(Date.now() + LOCKOUT_MINUTES * 60_000) }
            : {}),
        });

        eventsHandler.publish(
          AuthEvents.LOGIN_FAILED,
          makeEvent({
            eventName: AuthEvents.LOGIN_FAILED,
            actor: null,
            // The real account is known here — it must identify the audit
            // record (§16.2's entityId), not leave it null the way this
            // used to.
            entity: { userId: user.userId },
            reason: "wrong-password",
            metadata: { userId: user.userId, attempts, ipAddress, userAgent },
            correlationId,
          })
        );
        throw invalid();
      }

      // A locked account gets the SAME generic message a wrong guess would,
      // never the specific "temporarily locked" one — even though the
      // password just verified as correct. Disclosing the lock here would
      // hand an attacker a guess-and-check oracle: keep trying passwords,
      // and the moment the message changes you know you found the right
      // one. LOGIN_FAILED is still published with reason "locked" so the
      // lock stays visible to operators, just not to the caller. This looks
      // like a UX bug — a user who knows their own password gets turned
      // away with no explanation — but it is deliberate; do not "fix" it by
      // reinstating the specific message.
      if (user.lockedUntil && new Date(user.lockedUntil) > new Date()) {
        eventsHandler.publish(
          AuthEvents.LOGIN_FAILED,
          makeEvent({
            eventName: AuthEvents.LOGIN_FAILED,
            actor: null,
            entity: { userId: user.userId },
            reason: "locked",
            metadata: { userId: user.userId, ipAddress, userAgent },
            correlationId,
          })
        );
        throw invalid();
      }

      // Suspension is not attacker-inducible the way a lock is — a caller
      // cannot cause an account to become suspended by guessing — so there
      // is no oracle to close here, and a real user is owed the specific
      // reason. The isArchived half of this check is defence-in-depth: the
      // real userRepository.findForAuthentication already filters archived
      // users out at the query level (isArchived: { $ne: true }), so an
      // archived user cannot reach this line in a generated project — it
      // looks exactly like an unknown email instead, at the `if (!user)`
      // branch above. Kept anyway in case that repository filter is ever
      // loosened.
      if (user.isArchived || (user.status && user.status !== "active")) {
        throw new AuthenticationError("This account is not active.");
      }

      const permissions = resolvePermissions({
        roles: user.roles,
        directPermissions: user.directPermissions,
        roleCatalogue,
      });

      // The full actor snapshot rides on the token, not just userId — see
      // core/iam/tokens.js's doc comment. makeActorSnapshot is the single
      // reducer that decides what an actor is (it already strips
      // passwordHash and every other credential), and authenticate's
      // toUser reads the claims back by these exact field names, so a
      // project that declares e.g. `office` in kimepop.config.js gets it
      // end to end with no further wiring here.
      const accessToken = signAccessToken(
        { ...makeActorSnapshot(user), permissions },
        {
          secret: config.auth.jwtSecret,
          issuer: config.auth.jwtIssuer,
          audience: config.auth.jwtAudience,
        }
      );

      const refresh = mintRefreshToken();
      // Session rows go through the entity, not a hand-built object: the
      // session model's idField has no schema default (§7.4), so sessionId
      // only exists because makeSession() mints one via ID.createID(). A
      // literal object here would fail persistence on every login.
      const session = makeSession({
        userId: user.userId,
        refreshTokenHash: refresh.tokenHash,
        familyId: randomUUID(),
        userAgent,
        ipAddress,
        expiresAt: refresh.expiresAt,
      });
      await sessionRepository.create(session.toObject());

      await userRepository.updateById(user.userId, {
        failedLoginAttempts: 0,
        lockedUntil: null,
        lastLoginAt: new Date(),
      });

      // findForAuthentication is a raw .lean() read with NO projection
      // (it needs passwordHash, so it cannot use the repository's
      // WITHOUT_SECRETS default) — meaning _id/__v reach here too, unlike
      // every other read in this module. Strip them alongside passwordHash
      // (Minor review fix) so the response matches the documented
      // AuthenticatedUser shape (§22.5), not persistence internals.
      const { passwordHash, _id, __v, ...safeUser } = user;

      eventsHandler.publish(
        AuthEvents.LOGIN_SUCCEEDED,
        makeEvent({
          eventName: AuthEvents.LOGIN_SUCCEEDED,
          actor: makeActorSnapshot(user),
          entity: { userId: user.userId },
          metadata: { ipAddress, userAgent },
          correlationId,
        })
      );

      return { accessToken, refreshToken: refresh.token, user: safeUser };
    } catch (error) {
      return handleServiceError(error, "Sign-in failed");
    }
  };
};
