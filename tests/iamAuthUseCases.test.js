const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const {
  hashPassword,
  hashRefreshToken,
  verifyAccessToken,
} = require("../templates/core/iam");
const {
  AuthenticationError,
  ConflictError,
  NotFoundError,
  ValidationError,
} = require("../templates/core/builders/errors/types");
const buildMakeEntity = require("../templates/core/builders/buildMakeEntity");
const { ID } = require("../templates/core/utils/ID");
const clock = require("../templates/core/utils/clock");
const { buildLoadRoleCatalogue } = require("../templates/presets/iam/auth/roleCatalogue");
const { generateFieldRules } = require("../generators/fieldRules");
const { normalizeSpec } = require("../utils/spec");
const { withPaths } = require("../utils/modulePaths");
const sessionSpecRaw = require("../templates/presets/iam/sessions.spec");

const LOGIN_TEMPLATE = path.join(
  __dirname,
  "..",
  "templates",
  "presets",
  "iam",
  "auth",
  "use-cases",
  "login.js"
);
const REFRESH_TEMPLATE = path.join(
  __dirname,
  "..",
  "templates",
  "presets",
  "iam",
  "auth",
  "use-cases",
  "refreshSession.js"
);
const LOGOUT_TEMPLATE = path.join(
  __dirname,
  "..",
  "templates",
  "presets",
  "iam",
  "auth",
  "use-cases",
  "logout.js"
);

/**
 * Loads a shipped use-case file's real source with its `../../../core` and
 * `../../../core/iam` requires swapped for the real (mongoose-free) modules
 * they resolve to once this file is copied into a generated project at
 * src/modules/auth/use-cases/. Those relative paths only resolve correctly
 * from that deployed location, not from this repo's own template tree —
 * the same situation `tests/iamPresetOverrides.test.js` already solves for
 * the users/sessions repository overrides.
 *
 * Unlike that helper, this one runs the source via `vm.runInThisContext`
 * rather than `vm.createContext`: a fresh context gets its own realm — its
 * own Date, Array, Error constructors — so a `new Date()` produced inside a
 * `vm.createContext` sandbox fails `instanceof Date` against this test
 * file's own Date. `runInThisContext` compiles and runs in the SAME realm,
 * so only `require` is substituted; every built-in stays the one this file
 * already has.
 */
function loadUseCase(templateFile) {
  const source = fs.readFileSync(templateFile, "utf8");
  const wrapper = vm.runInThisContext(
    `(function (module, exports, require) {\n${source}\n})`,
    { filename: templateFile }
  );
  const moduleObj = { exports: {} };
  function fakeRequire(id) {
    if (id === "crypto") return require("crypto");
    if (id === "../../../core/iam") return require("../templates/core/iam");
    if (id === "../../../core") {
      // Real, mongoose-free core surface these files actually touch: the
      // error taxonomy plus makeActorSnapshot (CLAUDE.md §7.2 — the single
      // derivation login.js/refreshSession.js must use for event actors).
      return {
        ...require("../templates/core/builders/errors/types"),
        ...require("../templates/core/utils/actorSnapshot"),
      };
    }
    throw new Error(`Unexpected require("${id}") from ${templateFile}`);
  }
  wrapper(moduleObj, moduleObj.exports, fakeRequire);
  return moduleObj.exports;
}

const buildLogin = loadUseCase(LOGIN_TEMPLATE);
const buildRefresh = loadUseCase(REFRESH_TEMPLATE);
const buildLogout = loadUseCase(LOGOUT_TEMPLATE);

const PASSWORD = "correct horse battery staple";
const CONFIG = { auth: { jwtSecret: "test-secret", jwtIssuer: "kimepop-test" } };

/**
 * The real generated field-rules function for the session entity — built via
 * `generateFieldRules` over the normalized `sessions.spec.js`, the same
 * derivation `templates/module/entities/<entity>.js.ejs` wires into every
 * generated entity (`_generated/fieldRules.js`). The generated source
 * `require`s `<corePath>/builders/errors`; only `ValidationError` is stubbed
 * back in below, since that is all these rules actually throw (sessions.spec
 * has no enum fields, so `BusinessRuleError` is never reached).
 */
function loadSessionFieldRules() {
  const spec = withPaths(normalizeSpec(sessionSpecRaw));
  const source = generateFieldRules(spec);
  const moduleObj = { exports: {} };
  vm.runInNewContext(source, {
    module: moduleObj,
    exports: moduleObj.exports,
    require: (id) => {
      if (id.endsWith("builders/errors")) return { ValidationError };
      throw new Error(`Unexpected require("${id}") from generated session field rules`);
    },
  });
  return moduleObj.exports.sessionFieldRules;
}

/**
 * The real session entity factory, built the same way
 * templates/module/entities/<entity>.js.ejs builds every generated entity —
 * ID and clock are mongoose-free core utilities, safe to use directly here.
 * session.spec.js's actions (find/list/archive) do not include create, but
 * §4.1's authored scaffold still generates entities/ unconditionally, so a
 * real makeSession is exactly what login.js/refreshSession.js receive by
 * injection in a generated project. Used here — rather than a hand-rolled
 * fake — so the test exercises the actual reason a sessionId exists at all:
 * baseFields declares sessionId required with no schema default (§7.4); only
 * the entity mints one, via ID.createID(). fieldRules is the real generated
 * one too (see loadSessionFieldRules above), not omitted as an earlier
 * version of this fake did — the real generated entity always carries one.
 */
const makeSession = buildMakeEntity({
  ID,
  clock,
  entityName: "Session",
  fieldRules: loadSessionFieldRules(),
});

/** In-memory stand-ins with just the surface the use cases touch. */
function makeFakes({ user } = {}) {
  const sessions = [];
  const published = [];

  const userRepository = {
    stored: user,
    // Mirrors the real userRepository.findForAuthentication's query-level
    // filter (isArchived: { $ne: true }, see the environment facts): an
    // archived user is invisible here, exactly like an unknown email, not
    // returned for login.js's own isArchived check to catch further down.
    async findForAuthentication(email) {
      if (!this.stored || this.stored.email !== email || this.stored.isArchived) {
        return null;
      }
      return { ...this.stored };
    },
    // The built repository's real findById applies { passwordHash: 0 } and
    // throws NotFoundError rather than returning null (see the environment
    // facts) — modelled here so refreshSession.js's inactive/missing-account
    // handling is exercised against the same contract it runs against for
    // real.
    async findById(userId) {
      if (!this.stored || this.stored.userId !== userId) {
        throw new NotFoundError("User not found");
      }
      const { passwordHash, ...safe } = this.stored;
      return { ...safe };
    },
    async updateById(id, changes) {
      Object.assign(this.stored, changes);
      return { ...this.stored };
    },
  };

  const sessionRepository = {
    // Real mongoose rejects an insert with no value for a required field
    // that carries no schema default (§7.4) — sessionId is exactly that
    // field (baseFields.js declares it required, with no default). This
    // fake must reject the same way, or a use case that hands it a
    // hand-built payload with no sessionId would pass here and fail for
    // real in a generated project.
    async create(data) {
      if (!data.sessionId) {
        throw Object.assign(
          new Error("Session validation failed: sessionId: Path `sessionId` is required."),
          { code: "VALIDATION_ERROR" }
        );
      }
      const row = { version: 1, ...data };
      sessions.push(row);
      return { ...row };
    },
    async findOne(filter) {
      const found = sessions.find(
        (s) => s.refreshTokenHash === filter.refreshTokenHash
      );
      if (!found) throw Object.assign(new Error("not found"), { code: "NOT_FOUND" });
      return { ...found };
    },
    // The documented path for looking a session up BY its hashed refresh
    // token (see the environment facts): unlike findOne above it returns
    // null rather than throwing, which is what refreshSession.js/logout.js
    // are written against.
    async findByRefreshTokenHash(refreshTokenHash) {
      const found = sessions.find((s) => s.refreshTokenHash === refreshTokenHash);
      return found ? { ...found } : null;
    },
    // Mirrors buildMakeRepository's real updateById (templates/core/
    // builders/buildMakeRepository.js): it issues `{ $set: changes }` and
    // never increments `version` itself — the entity owns version and hands
    // back the already-incremented value, which the caller must include in
    // `changes` for the bump to happen at all. Auto-incrementing version
    // here (as an earlier version of this fake did) would silently hide a
    // caller that forgets to pass it, since expectedVersion would still
    // advance on its own and mask a non-atomic rotation.
    async updateById(id, changes, { expectedVersion } = {}) {
      const row = sessions.find((s) => s.sessionId === id);
      if (!row) throw Object.assign(new Error("not found"), { code: "NOT_FOUND" });
      if (expectedVersion != null && row.version !== expectedVersion) {
        throw new ConflictError("The session was modified by another request.");
      }
      Object.assign(row, changes);
      return { ...row };
    },
    // Mirrors the real sessionRepository.revokeFamily's $inc: { version: 1 }
    // (see the environment facts): a write racing behind this revoke must
    // find its expectedVersion filter no longer matches, not silently land
    // on a row this call just revoked.
    async revokeFamily(familyId, reason) {
      let count = 0;
      for (const s of sessions) {
        if (s.familyId === familyId && !s.revokedAt) {
          s.revokedAt = new Date();
          s.revokedReason = reason;
          s.version += 1;
          count += 1;
        }
      }
      return count;
    },
  };

  const deps = {
    userRepository,
    sessionRepository,
    makeSession,
    roleCatalogue: { clerk: ["asset:read"] },
    eventsHandler: { publish: (name, payload) => published.push({ name, payload }) },
    AuthEvents: {
      LOGIN_SUCCEEDED: "IAM_AUTH_LOGIN_SUCCEEDED",
      LOGIN_FAILED: "IAM_AUTH_LOGIN_FAILED",
      REFRESHED: "IAM_AUTH_REFRESHED",
      LOGGED_OUT: "IAM_AUTH_LOGGED_OUT",
      SESSION_REUSE_DETECTED: "IAM_AUTH_SESSION_REUSE_DETECTED",
    },
    makeEvent: (e) => e,
    handleServiceError: (error) => {
      throw error;
    },
    config: CONFIG,
  };

  return { deps, sessions, published };
}

async function activeUser(overrides = {}) {
  return {
    // A real Mongoose document's .lean() output always carries _id/__v
    // regardless of what the schema declares — they are Mongo/Mongoose
    // bookkeeping, not application fields (see buildMakeRepository.js's
    // own DRIVER_FIELDS). Included here so the _id/__v-stripping tests
    // below exercise a fixture that actually has them to strip, rather
    // than passing vacuously against a fake that never carried them.
    _id: "507f1f77bcf86cd799439011",
    __v: 0,
    userId: "u-1",
    email: "grace@example.org",
    fullName: "Grace Mushi",
    passwordHash: await hashPassword(PASSWORD),
    roles: ["clerk"],
    directPermissions: [],
    status: "active",
    isArchived: false,
    failedLoginAttempts: 0,
    lockedUntil: null,
    version: 1,
    ...overrides,
  };
}

test("a correct password returns tokens and the user", async () => {
  const { deps, sessions } = makeFakes({ user: await activeUser() });
  const login = buildLogin(deps);

  const result = await login({ email: "grace@example.org", password: PASSWORD });

  assert.ok(result.accessToken, "an access token is issued");
  assert.ok(result.refreshToken, "a refresh token is issued");
  assert.equal(result.user.email, "grace@example.org");
  assert.equal(sessions.length, 1, "a session row is created");
  assert.equal(
    sessions[0].refreshTokenHash,
    hashRefreshToken(result.refreshToken),
    "only the hash is stored"
  );
  assert.ok(!("refreshToken" in sessions[0]), "the raw token is never stored");
});

test("no return value or event carries the password hash", async () => {
  const { deps, published } = makeFakes({ user: await activeUser() });
  const result = await login_(deps);

  assert.ok(!JSON.stringify(result).includes("scrypt$"), "hash leaked in the response");
  assert.ok(
    !JSON.stringify(published).includes("scrypt$"),
    "hash leaked in an event payload"
  );

  async function login_(d) {
    return buildLogin(d)({ email: "grace@example.org", password: PASSWORD });
  }
});

test("an unknown email and a wrong password fail identically", async () => {
  const { deps } = makeFakes({ user: await activeUser() });
  const login = buildLogin(deps);

  const unknown = await login({ email: "nobody@example.org", password: PASSWORD })
    .then(() => null)
    .catch((e) => e);
  const wrong = await login({ email: "grace@example.org", password: "wrong password here" })
    .then(() => null)
    .catch((e) => e);

  assert.ok(unknown && wrong, "both must fail");
  assert.equal(unknown.message, wrong.message, "the messages must not differ");
  assert.equal(unknown.code, wrong.code);
});

test("an unknown email and a wrong password take comparable time to fail, so neither leaks which accounts exist", async () => {
  // A dummy verification on the unknown-user path keeps the two branches
  // comparable. Without it, a fast rejection reveals which emails exist.
  //
  // Deliberately rebuilds `buildLogin(deps)` on every timed call, the way
  // use-cases/index.js composes login() fresh per request — a `login`
  // built once up front, as this test used to do, keeps decoyHash's memo
  // warm for the whole test and hides exactly the bug this test exists to
  // catch: a per-closure memo that index.js's per-call rebuild throws away.
  const { deps } = makeFakes({ user: await activeUser() });

  // Warm up the one-time decoy-hash derivation and the JIT before timing,
  // so both measurements reflect steady-state cost rather than whichever
  // branch happens to run first.
  await buildLogin(deps)({ email: "nobody@example.org", password: PASSWORD }).catch(() => {});
  await buildLogin(deps)({ email: "grace@example.org", password: "wrong password here" }).catch(
    () => {}
  );

  const time = async (email, password) => {
    const started = process.hrtime.bigint();
    await buildLogin(deps)({ email, password }).catch(() => {});
    return Number(process.hrtime.bigint() - started) / 1e6;
  };

  // Take the minimum of several samples per branch rather than one each: a
  // single sample is at the mercy of scheduler noise (observed 3 of 25 runs
  // spuriously exceeding the threshold under CPU oversubscription), and the
  // minimum is the least-noise-corrupted estimate of the branch's real cost.
  // The bug this guards against is a 2x effect, so taking the min costs no
  // sensitivity to it — noise only ever pushes a sample up, never down.
  const minOf = async (email, password) => {
    let best = Infinity;
    for (let i = 0; i < 3; i += 1) {
      best = Math.min(best, await time(email, password));
    }
    return best;
  };

  const unknown = await minOf("nobody@example.org", PASSWORD);
  const wrongPassword = await minOf("grace@example.org", "wrong password here");
  const ratio = Math.max(unknown, wrongPassword) / Math.max(1, Math.min(unknown, wrongPassword));

  // The bug this guards against is a real 2x (measured ~150ms vs ~304ms):
  // the unknown-email path re-deriving the decoy hash on every call because
  // the memo lives on a closure index.js discards per request. A threshold
  // of 5 tolerated that; 1.5 does not, while leaving headroom above the
  // ~1.0-1.2x noise a fixed, module-scoped memo actually produces.
  assert.ok(
    ratio < 1.5,
    `timing differed too much: unknown-email=${unknown}ms wrong-password=${wrongPassword}ms`
  );
});

// Review finding (Important 1): every auth audit row had entityId: null,
// because every LOGIN_FAILED (and every other auth event) published
// `entity: null`. An operator investigating a brute-force run could not
// tell which account was targeted. login.js must publish enough on the
// `entity` payload for makeAuditHandler (wired with `idField: "userId"` in
// handlers/authHandlers.js) to resolve a real entityId.
test("a wrong-password LOGIN_FAILED identifies the targeted account by userId", async () => {
  const { deps, published } = makeFakes({ user: await activeUser() });
  await buildLogin(deps)({
    email: "grace@example.org",
    password: "wrong password here",
  }).catch(() => {});

  const failure = published.find(
    (e) => e.name === deps.AuthEvents.LOGIN_FAILED && e.payload.reason === "wrong-password"
  );
  assert.ok(failure, "a LOGIN_FAILED event must be published");
  assert.equal(
    failure.payload.entity?.userId,
    "u-1",
    "the real account's userId must be on the event's entity, not left null"
  );
});

// The unknown-email branch has no real account to identify. The submitted
// email is already recorded in metadata (no new disclosure), so it is what
// stands in as the entity identifier — a fabricated userId must never be
// invented for an account that does not exist.
test("an unknown-email LOGIN_FAILED identifies the targeted (nonexistent) account by the submitted email, not a fabricated userId", async () => {
  const { deps, published } = makeFakes({ user: await activeUser() });
  await buildLogin(deps)({
    email: "Nobody@Example.ORG",
    password: PASSWORD,
  }).catch(() => {});

  const failure = published.find(
    (e) => e.name === deps.AuthEvents.LOGIN_FAILED && e.payload.reason === "unknown-email"
  );
  assert.ok(failure, "a LOGIN_FAILED event must be published");
  assert.equal(
    failure.payload.entity?.userId,
    "nobody@example.org",
    "the normalized submitted email stands in as the identifier — no account exists to derive a real userId from"
  );
});

test("a locked-account LOGIN_FAILED identifies the targeted account by userId", async () => {
  const locked = await activeUser({ lockedUntil: new Date(Date.now() + 60_000) });
  const { deps, published } = makeFakes({ user: locked });
  await buildLogin(deps)({ email: "grace@example.org", password: PASSWORD }).catch(() => {});

  const failure = published.find(
    (e) => e.name === deps.AuthEvents.LOGIN_FAILED && e.payload.reason === "locked"
  );
  assert.ok(failure);
  assert.equal(failure.payload.entity?.userId, "u-1");
});

test("a suspended user cannot log in", async () => {
  const { deps } = makeFakes({ user: await activeUser({ status: "suspended" }) });
  await assert.rejects(
    () => buildLogin(deps)({ email: "grace@example.org", password: PASSWORD }),
    /not active/i,
    "a suspended account is disclosed specifically once the password is proven correct"
  );
});

test("an archived user cannot log in, and looks exactly like an unknown email (finding 3)", async () => {
  // The real userRepository.findForAuthentication filters isArchived out at
  // the query level, so a generated project's login.js never reaches its
  // own isArchived check for this account — it takes the unknown-email
  // branch instead. Asserting /not active/i here (as this test used to)
  // pinned a message the real repository can never actually produce.
  const { deps } = makeFakes({ user: await activeUser({ isArchived: true }) });
  await assert.rejects(
    () => buildLogin(deps)({ email: "grace@example.org", password: PASSWORD }),
    /incorrect/i,
    "an archived account must be indistinguishable from an unknown email"
  );
});

test("a locked account is refused until the lock expires", async () => {
  const locked = await activeUser({ lockedUntil: new Date(Date.now() + 60_000) });
  const { deps, sessions } = makeFakes({ user: locked });
  // The message is the same generic one an unknown email or wrong password
  // gets — see finding 5 / the resolution-4 test below for why a locked
  // account must never say "locked" back to the caller, even with the
  // correct password.
  await assert.rejects(
    () => buildLogin(deps)({ email: "grace@example.org", password: PASSWORD }),
    /incorrect/i
  );
  assert.equal(sessions.length, 0, "a locked account must not mint a session");

  const expired = await activeUser({ lockedUntil: new Date(Date.now() - 60_000) });
  const other = makeFakes({ user: expired });
  await assert.doesNotReject(
    () => buildLogin(other.deps)({ email: "grace@example.org", password: PASSWORD })
  );
});

test("repeated failures lock the account", async () => {
  const { deps } = makeFakes({ user: await activeUser() });
  const login = buildLogin(deps);

  for (let i = 0; i < 5; i += 1) {
    await login({ email: "grace@example.org", password: "wrong password here" }).catch(
      () => {}
    );
  }

  assert.ok(deps.userRepository.stored.lockedUntil, "should be locked after 5 failures");
  assert.ok(deps.userRepository.stored.lockedUntil > new Date());
});

test("a successful login clears the failure counter", async () => {
  const { deps } = makeFakes({ user: await activeUser({ failedLoginAttempts: 3 }) });
  await buildLogin(deps)({ email: "grace@example.org", password: PASSWORD });

  assert.equal(deps.userRepository.stored.failedLoginAttempts, 0);
  assert.ok(deps.userRepository.stored.lastLoginAt);
});

test("the access token carries the user's resolved permissions", async () => {
  const { deps } = makeFakes({ user: await activeUser() });
  const { accessToken } = await buildLogin(deps)({
    email: "grace@example.org",
    password: PASSWORD,
  });

  const claims = verifyAccessToken(accessToken, {
    secret: CONFIG.auth.jwtSecret,
    issuer: CONFIG.auth.jwtIssuer,
  });

  assert.equal(claims.userId, "u-1");
  assert.deepEqual(claims.permissions, ["asset:read"], "from the clerk role");
});

// Task 7 review fix: the access token used to carry only
// { userId, permissions }, so every actor snapshot built downstream of a
// JWT-authenticated request (createdBy, lastModifiedBy, archivedBy) lost
// fullName and email to null. login.js must sign the full actor snapshot.
test("login signs the full actor snapshot into the access token, not just userId", async () => {
  const { deps } = makeFakes({ user: await activeUser() });
  const { accessToken } = await buildLogin(deps)({
    email: "grace@example.org",
    password: PASSWORD,
  });

  const claims = verifyAccessToken(accessToken, {
    secret: CONFIG.auth.jwtSecret,
    issuer: CONFIG.auth.jwtIssuer,
  });

  assert.equal(claims.userId, "u-1");
  assert.equal(claims.fullName, "Grace Mushi");
  assert.equal(claims.email, "grace@example.org");
  assert.ok(!("passwordHash" in claims), "a password hash must never reach a claim");
});

test("refreshing rotates the token and retires the old one", async () => {
  const { deps, sessions } = makeFakes({ user: await activeUser() });
  const first = await buildLogin(deps)({ email: "grace@example.org", password: PASSWORD });

  const second = await buildRefresh(deps)({ refreshToken: first.refreshToken });

  assert.notEqual(second.refreshToken, first.refreshToken, "must rotate");
  assert.ok(second.accessToken);
  assert.equal(sessions[0].revokedAt instanceof Date, true, "old row retired");
  assert.equal(sessions.length, 2, "a new row replaces it");
  assert.equal(sessions[1].familyId, sessions[0].familyId, "same family");
});

// Same regression, on the refresh path — refreshSession.js re-derives the
// token from the current account record, so a stale actor snapshot must
// never survive a refresh either.
test("refreshing also signs the full actor snapshot into the new access token", async () => {
  const { deps } = makeFakes({ user: await activeUser() });
  const first = await buildLogin(deps)({ email: "grace@example.org", password: PASSWORD });

  const second = await buildRefresh(deps)({ refreshToken: first.refreshToken });

  const claims = verifyAccessToken(second.accessToken, {
    secret: CONFIG.auth.jwtSecret,
    issuer: CONFIG.auth.jwtIssuer,
  });

  assert.equal(claims.userId, "u-1");
  assert.equal(claims.fullName, "Grace Mushi");
  assert.equal(claims.email, "grace@example.org");
});

test("replaying a retired refresh token revokes the whole family", async () => {
  const { deps, sessions, published } = makeFakes({ user: await activeUser() });
  const first = await buildLogin(deps)({ email: "grace@example.org", password: PASSWORD });
  await buildRefresh(deps)({ refreshToken: first.refreshToken });

  // The attacker replays the token that was already rotated away.
  await assert.rejects(
    () => buildRefresh(deps)({ refreshToken: first.refreshToken }),
    /expired/i
  );

  assert.ok(
    sessions.every((s) => s.revokedAt),
    "every session in the family must be revoked"
  );
  assert.ok(
    published.some((e) => e.name === deps.AuthEvents.SESSION_REUSE_DETECTED),
    "reuse must be announced so it can be alerted on"
  );

  // Review finding (Important 1): SESSION_REUSE_DETECTED used to publish
  // `entity: null` too, so an operator alerted by the handler's logged
  // warning had no entityId on the paired audit record either.
  const reuse = published.find((e) => e.name === deps.AuthEvents.SESSION_REUSE_DETECTED);
  assert.equal(reuse.payload.entity?.userId, "u-1");
});

test("a successful refresh identifies the account by userId, not entity: null", async () => {
  const { deps, published } = makeFakes({ user: await activeUser() });
  const { refreshToken } = await buildLogin(deps)({
    email: "grace@example.org",
    password: PASSWORD,
  });
  await buildRefresh(deps)({ refreshToken });

  const refreshed = published.find((e) => e.name === deps.AuthEvents.REFRESHED);
  assert.ok(refreshed);
  assert.equal(refreshed.payload.entity?.userId, "u-1");
});

// Minor review fix: REFRESHED's metadata carried ipAddress but not
// userAgent, even though the controller already forwards both — the one
// half of the pair silently dropped on the floor before it ever reached
// makeAuditHandler.
test("a successful refresh's metadata carries both ipAddress and userAgent, not just ipAddress", async () => {
  const { deps, published } = makeFakes({ user: await activeUser() });
  const { refreshToken } = await buildLogin(deps)({
    email: "grace@example.org",
    password: PASSWORD,
  });
  await buildRefresh(deps)({
    refreshToken,
    ipAddress: "203.0.113.9",
    userAgent: "test-agent",
  });

  const refreshed = published.find((e) => e.name === deps.AuthEvents.REFRESHED);
  assert.ok(refreshed);
  assert.equal(refreshed.payload.metadata.ipAddress, "203.0.113.9");
  assert.equal(refreshed.payload.metadata.userAgent, "test-agent");
});

test("SESSION_REUSE_DETECTED's metadata also carries userAgent, not just ipAddress", async () => {
  const { deps, published } = makeFakes({ user: await activeUser() });
  const { refreshToken } = await buildLogin(deps)({
    email: "grace@example.org",
    password: PASSWORD,
  });
  await buildRefresh(deps)({ refreshToken, ipAddress: "203.0.113.9", userAgent: "test-agent" });

  // Replaying the now-retired original token triggers SESSION_REUSE_DETECTED.
  await assert.rejects(() =>
    buildRefresh(deps)({ refreshToken, ipAddress: "198.51.100.1", userAgent: "replay-agent" })
  );

  const reuse = published.find((e) => e.name === deps.AuthEvents.SESSION_REUSE_DETECTED);
  assert.ok(reuse);
  assert.equal(reuse.payload.metadata.ipAddress, "198.51.100.1");
  assert.equal(reuse.payload.metadata.userAgent, "replay-agent");
});

// Minor review fix: login/refresh's returned `user` used to leak Mongo's
// own `_id`/`__v` bookkeeping fields alongside the real user fields,
// because findForAuthentication (login) is an unprojected .lean() read and
// findById's own defaultProjection only ever excluded passwordHash.
test("login's returned user strips _id and __v, not just passwordHash", async () => {
  const { deps } = makeFakes({ user: await activeUser() });
  const { user } = await buildLogin(deps)({
    email: "grace@example.org",
    password: PASSWORD,
  });
  assert.ok(!("_id" in user), "_id must not reach the response");
  assert.ok(!("__v" in user), "__v must not reach the response");
  assert.ok(!("passwordHash" in user));
});

test("refresh's returned user strips _id and __v, not just passwordHash", async () => {
  const { deps } = makeFakes({ user: await activeUser() });
  const { refreshToken } = await buildLogin(deps)({
    email: "grace@example.org",
    password: PASSWORD,
  });
  const { user } = await buildRefresh(deps)({ refreshToken });
  assert.ok(!("_id" in user), "_id must not reach the response");
  assert.ok(!("__v" in user), "__v must not reach the response");
  assert.ok(!("passwordHash" in user));
});

test("an unknown or expired refresh token is refused", async () => {
  const { deps } = makeFakes({ user: await activeUser() });
  await assert.rejects(
    () => buildRefresh(deps)({ refreshToken: "not-a-real-token" }),
    /expired/i
  );

  const { refreshToken } = await buildLogin(deps)({
    email: "grace@example.org",
    password: PASSWORD,
  });
  // Force expiry on the stored row.
  const rows = deps.sessionRepository;
  const row = await rows.findOne({ refreshTokenHash: hashRefreshToken(refreshToken) });
  await rows.updateById(row.sessionId, { expiresAt: new Date(Date.now() - 1000) });

  await assert.rejects(() => buildRefresh(deps)({ refreshToken }), /expired|invalid/i);
});

test("logout revokes the session", async () => {
  const { deps, sessions } = makeFakes({ user: await activeUser() });
  const { refreshToken } = await buildLogin(deps)({
    email: "grace@example.org",
    password: PASSWORD,
  });

  const result = await buildLogout(deps)({ refreshToken, actor: { userId: "u-1" } });

  assert.equal(result.revoked, true);
  assert.ok(sessions[0].revokedAt);
  // A string second argument to assert.rejects is used as the failure
  // message, not an error matcher — it would pass even if refreshing
  // succeeded. /expired/i actually pins refreshSession.js's generic
  // rejection message against a revoked session.
  await assert.rejects(() => buildRefresh(deps)({ refreshToken }), /expired/i);
});

// Review finding (Important 1): LOGGED_OUT used to publish `entity: null`,
// leaving no entityId on the audit record for who was signed out.
test("logout identifies the account by userId, not entity: null", async () => {
  const { deps, published } = makeFakes({ user: await activeUser() });
  const { refreshToken } = await buildLogin(deps)({
    email: "grace@example.org",
    password: PASSWORD,
  });
  await buildLogout(deps)({ refreshToken, actor: { userId: "u-1" } });

  const loggedOut = published.find((e) => e.name === deps.AuthEvents.LOGGED_OUT);
  assert.ok(loggedOut);
  assert.equal(loggedOut.payload.entity?.userId, "u-1");
});

// Minor review fix: LOGGED_OUT used to publish no ipAddress/userAgent at
// all — the one auth audit row missing both §16.2 fields every other auth
// event already carries (login/refresh/change-password all forward them).
test("logout's metadata carries ipAddress and userAgent, the same as every other auth event", async () => {
  const { deps, published } = makeFakes({ user: await activeUser() });
  const { refreshToken } = await buildLogin(deps)({
    email: "grace@example.org",
    password: PASSWORD,
  });
  await buildLogout(deps)({
    refreshToken,
    actor: { userId: "u-1" },
    ipAddress: "203.0.113.9",
    userAgent: "test-agent",
  });

  const loggedOut = published.find((e) => e.name === deps.AuthEvents.LOGGED_OUT);
  assert.ok(loggedOut);
  assert.equal(loggedOut.payload.metadata.ipAddress, "203.0.113.9");
  assert.equal(loggedOut.payload.metadata.userAgent, "test-agent");
});

test("logging out with an unknown token succeeds quietly", async () => {
  // Logout must be idempotent: a client clearing a stale token should not
  // get an error it cannot act on.
  const { deps } = makeFakes({ user: await activeUser() });
  await assert.doesNotReject(() =>
    buildLogout(deps)({ refreshToken: "already-gone", actor: null })
  );
});

// Review finding (Minor): logout looked a session up by its hashed token
// alone and revoked it with no check that the session actually belongs to
// the acting user. An authenticated caller holding another user's raw
// refresh token (a leaked value, a shared machine, a logging mistake
// upstream) could end that OTHER user's session through this endpoint.
test("logout refuses to revoke a session that does not belong to the acting user", async () => {
  const { deps, sessions, published } = makeFakes({ user: await activeUser() });
  const { refreshToken } = await buildLogin(deps)({
    email: "grace@example.org",
    password: PASSWORD,
  });

  // A different authenticated caller presents u-1's raw refresh token.
  const result = await buildLogout(deps)({
    refreshToken,
    actor: { userId: "someone-else" },
  });

  // Idempotent-success shape is kept (no distinct error, no oracle for
  // "this token belongs to someone else" vs "this token doesn't exist"),
  // but the session itself must survive untouched.
  assert.equal(result.revoked, true);
  assert.ok(!sessions[0].revokedAt, "u-1's session must not be revoked by another actor");
  assert.ok(
    !published.some((e) => e.name === deps.AuthEvents.LOGGED_OUT),
    "no LOGGED_OUT event for a revocation that did not happen"
  );

  // The real owner can still log out normally afterwards.
  await assert.doesNotReject(() =>
    buildLogout(deps)({ refreshToken, actor: { userId: "u-1" } })
  );
  assert.ok(sessions[0].revokedAt, "the real owner's logout must still work");
});

// The no-actor path (a call with no acting user at all) must keep behaving
// exactly as it did before the ownership check existed — there is no
// identity to compare against, so nothing new is refused here.
test("logout with no actor still revokes the session, unaffected by the ownership check", async () => {
  const { deps, sessions } = makeFakes({ user: await activeUser() });
  const { refreshToken } = await buildLogin(deps)({
    email: "grace@example.org",
    password: PASSWORD,
  });

  const result = await buildLogout(deps)({ refreshToken, actor: null });

  assert.equal(result.revoked, true);
  assert.ok(sessions[0].revokedAt);
});

/*
 * ---- Additions beyond the brief's Step 1, per the task's resolutions ----
 */

test("a locked account never discloses the lock, whether or not the password is correct (finding 5)", async () => {
  // Verifying the password before checking the lock closes one oracle
  // (guessing passwords against a locked account for free) but opens a
  // worse one if the *specific* lock message is then returned on a correct
  // guess: the message changing from "incorrect" to "locked" tells an
  // attacker they found the right password. So the lock is never disclosed
  // to the caller at all, correct password or not — only LOGIN_FAILED's
  // reason: "locked" makes it visible, and only to whoever reads events.
  const locked = await activeUser({ lockedUntil: new Date(Date.now() + 60_000) });
  const { deps, sessions, published } = makeFakes({ user: locked });
  const login = buildLogin(deps);

  const unknown = await login({ email: "nobody@example.org", password: PASSWORD }).catch(
    (e) => e
  );
  const wrongOnLocked = await login({
    email: "grace@example.org",
    password: "wrong password here",
  }).catch((e) => e);
  const correctOnLocked = await login({
    email: "grace@example.org",
    password: PASSWORD,
  }).catch((e) => e);

  assert.equal(
    wrongOnLocked.message,
    unknown.message,
    "a wrong password against a locked account must not reveal the lock"
  );
  assert.equal(wrongOnLocked.code, unknown.code);
  assert.equal(
    correctOnLocked.message,
    unknown.message,
    "a CORRECT password against a locked account must not reveal the lock either"
  );
  assert.equal(correctOnLocked.code, unknown.code);

  assert.equal(
    sessions.length,
    0,
    "a locked account mints no session, correct password or not"
  );
  assert.ok(
    !("lastLoginAt" in deps.userRepository.stored),
    "a locked account's lastLoginAt must not be touched even on a correct password"
  );
  assert.ok(
    published.some(
      (e) => e.name === deps.AuthEvents.LOGIN_FAILED && e.payload.reason === "locked"
    ),
    "the lock is still visible to operators via LOGIN_FAILED, even though it is invisible to the caller"
  );
});

test("two concurrent refreshes of the same token produce exactly one success and one AuthenticationError (resolution 3)", async () => {
  const { deps, sessions } = makeFakes({ user: await activeUser() });
  const { refreshToken } = await buildLogin(deps)({
    email: "grace@example.org",
    password: PASSWORD,
  });

  const results = await Promise.allSettled([
    buildRefresh(deps)({ refreshToken }),
    buildRefresh(deps)({ refreshToken }),
  ]);

  const fulfilled = results.filter((r) => r.status === "fulfilled");
  const rejected = results.filter((r) => r.status === "rejected");

  assert.equal(fulfilled.length, 1, "exactly one refresh must succeed");
  assert.equal(rejected.length, 1, "exactly one refresh must fail");
  assert.ok(
    rejected[0].reason instanceof AuthenticationError,
    "the loser must fail with the generic authentication error, not a raw ConflictError"
  );
  assert.equal(
    sessions.filter((s) => !s.revokedAt).length,
    1,
    "only one live session must remain — the loser must not also mint a token"
  );
});

test("refreshing against a suspended or archived account revokes the family and fails generically", async () => {
  // A different code path from login's inactive-account check — it runs
  // against whatever findById returns mid-session, after a token was
  // already issued — and had no coverage of its own.
  for (const overrides of [{ status: "suspended" }, { isArchived: true }]) {
    const { deps, sessions } = makeFakes({ user: await activeUser() });
    const { refreshToken } = await buildLogin(deps)({
      email: "grace@example.org",
      password: PASSWORD,
    });

    // The account goes inactive some time after the session was issued.
    Object.assign(deps.userRepository.stored, overrides);

    const error = await buildRefresh(deps)({ refreshToken }).catch((e) => e);
    assert.ok(error instanceof AuthenticationError, JSON.stringify(overrides));
    assert.match(
      error.message,
      /expired/i,
      "the failure must be the same generic message as any other invalid refresh"
    );

    assert.ok(
      sessions.every((s) => s.revokedAt),
      "the whole family must be revoked once the account is found inactive"
    );
  }
});

test("a completed logout stops an in-flight refresh that read the session first (important 1)", async () => {
  // Reproduces the interleaving exactly: refreshSession reads the
  // still-live session, logout completes in the gap before refreshSession's
  // own write, and that write must not still land using the version it read
  // before the logout happened.
  const { deps, sessions } = makeFakes({ user: await activeUser() });
  const { refreshToken } = await buildLogin(deps)({
    email: "grace@example.org",
    password: PASSWORD,
  });

  const realFindByHash = deps.sessionRepository.findByRefreshTokenHash.bind(
    deps.sessionRepository
  );
  let triggered = false;
  // The first read is refreshSession's own lookup. It captures the
  // pre-logout snapshot (returned below) — exactly what refreshSession.js
  // holds in memory — but before returning control, a logout completes
  // behind its back. logout.js looks the session up the same way
  // (findByRefreshTokenHash), which re-enters this stub; the `triggered`
  // guard stops that from recursing into another logout.
  deps.sessionRepository.findByRefreshTokenHash = async (hash) => {
    const snapshot = await realFindByHash(hash);
    if (snapshot && !triggered) {
      triggered = true;
      await buildLogout(deps)({ refreshToken });
    }
    return snapshot;
  };

  await assert.rejects(
    () => buildRefresh(deps)({ refreshToken }),
    AuthenticationError,
    "a refresh racing behind a completed logout must lose, not mint a new pair"
  );

  assert.equal(sessions.length, 1, "no new session must be minted after logout wins the race");
  assert.ok(sessions[0].revokedAt, "the session must stay revoked");
  assert.equal(
    sessions[0].revokedReason,
    "logout",
    "the racing refresh must not overwrite the logout reason with 'rotated'"
  );
});

test("revokeFamily's version bump stops a refresh racing behind it (important 2)", async () => {
  // Mirrors the logout race above, but for the family-wide revoke that
  // replay detection (and, in a generated project, a password change) uses.
  // A refresh that read the still-live sibling session before the revoke
  // must not be able to complete its rotation using the version it read.
  const { deps, sessions } = makeFakes({ user: await activeUser() });
  const { refreshToken } = await buildLogin(deps)({
    email: "grace@example.org",
    password: PASSWORD,
  });

  const realFindByHash = deps.sessionRepository.findByRefreshTokenHash.bind(
    deps.sessionRepository
  );
  let triggered = false;
  // Simulates replay detection on a sibling (already-retired) token in the
  // same family landing in the instant between this refresh's read and its
  // write: the snapshot returned below is the pre-revocation state
  // refreshSession.js would have captured, but the real row has already
  // moved on by the time its own updateById runs.
  deps.sessionRepository.findByRefreshTokenHash = async (hash) => {
    const snapshot = await realFindByHash(hash);
    if (snapshot && !triggered) {
      triggered = true;
      await deps.sessionRepository.revokeFamily(snapshot.familyId, "refresh-token-reuse");
    }
    return snapshot;
  };

  await assert.rejects(
    () => buildRefresh(deps)({ refreshToken }),
    AuthenticationError,
    "a refresh racing behind a family revocation must lose, not mint a new pair"
  );

  assert.ok(
    sessions.every((s) => s.revokedAt),
    "the family must stay fully revoked — the racing refresh must not resurrect a session"
  );
});

test("roleCatalogue.js: a role change is visible again once the cache TTL lapses", async () => {
  let permissions = ["asset:read"];
  let calls = 0;
  const roleRepository = {
    async findAll() {
      calls += 1;
      return {
        data: [{ name: "clerk", permissions }],
        meta: { hasNext: false },
      };
    },
  };

  const loadRoleCatalogue = buildLoadRoleCatalogue({ roleRepository, ttlMs: 20 });

  const first = await loadRoleCatalogue();
  assert.deepEqual(first.clerk, ["asset:read"]);
  assert.equal(calls, 1);

  // A second call inside the TTL window must be served from cache.
  await loadRoleCatalogue();
  assert.equal(calls, 1, "still cached — no second read within the TTL");

  permissions = ["asset:read", "asset:archive"];
  await new Promise((resolve) => setTimeout(resolve, 30));

  const refreshed = await loadRoleCatalogue();
  assert.deepEqual(
    refreshed.clerk,
    ["asset:read", "asset:archive"],
    "a role change is visible once the TTL has lapsed"
  );
  assert.equal(calls, 2);
});
