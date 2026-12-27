const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const Module = require("node:module");

/**
 * The headline regression test for the Task 7 review-fix defect: an access
 * token signed by login.js/refreshSession.js used to carry only
 * `{ userId, permissions }`, so every actor snapshot built downstream of a
 * JWT-authenticated request (createdBy, lastModifiedBy, archivedBy, every
 * audit record) silently lost fullName, email and any project-declared
 * field to null.
 *
 * This exercises the real, unmodified code across the whole path a
 * production request actually takes:
 *
 *   makeActorSnapshot(user)              // what login.js now signs
 *     -> signAccessToken                 // templates/core/iam/tokens.js
 *     -> verifyAccessToken               // templates/core/iam/tokens.js
 *     -> authenticate's toUser           // templates/project/.../authenticate.js.ejs
 *     -> makeActorSnapshot(req.user)     // what every controller/use case sees
 *
 * and asserts the snapshot to sign and the snapshot rebuilt from the token
 * are equal — including a `date`-typed declared field, which is the one
 * case that round-trips asymmetrically (a Date serialises to an ISO string
 * inside a JWT) unless the reducer coerces it back.
 */

const AUTHENTICATE_FILE = path.join(
  __dirname,
  "..",
  "templates",
  "project",
  "src",
  "middleware",
  "authenticate.js.ejs"
);

/** A project that has declared one string field and one date field. */
const DECLARED_FIELDS = Object.freeze({
  office: { type: "String", index: true, example: "HQ" },
  contractExpiresOn: { type: "Date", index: false, example: "2026-01-01T00:00:00.000Z" },
});
const CORE_FIELDS = Object.freeze(["userId", "fullName", "email"]);
const ACTOR_FIELDS = Object.freeze([...CORE_FIELDS, ...Object.keys(DECLARED_FIELDS)]);

/**
 * Loads the real templates/core/utils/actorSnapshot.js with its
 * "../_generated/actorSnapshot" require swapped for the fixture above,
 * exactly the technique tests/core.test.js already uses for
 * actorSnapshot.schema.js — scoped to this one caller so it never leaks
 * into any other module's require of the same relative path.
 */
function loadMakeActorSnapshot() {
  const originalRequire = Module.prototype.require;
  const modulePath = require.resolve(
    "../templates/core/utils/actorSnapshot"
  );
  delete require.cache[modulePath];
  Module.prototype.require = function (id) {
    if (
      id === "../_generated/actorSnapshot" &&
      typeof this.filename === "string" &&
      this.filename.endsWith(path.join("utils", "actorSnapshot.js"))
    ) {
      return { ACTOR_FIELDS, CORE_FIELDS, DECLARED_FIELDS };
    }
    return originalRequire.apply(this, arguments);
  };
  try {
    // eslint-disable-next-line global-require, import/no-dynamic-require
    const { makeActorSnapshot } = require(modulePath);
    return makeActorSnapshot;
  } finally {
    Module.prototype.require = originalRequire;
    delete require.cache[modulePath];
  }
}

/**
 * Runs authenticate.js.ejs's real source (it is plain JS despite the .ejs
 * extension — templates/presets is the tree that forbids EJS tags, this is
 * templates/project, which uses them elsewhere but not here, confirmed by
 * tests/iamTokens.test.js's own doesNotMatch check) with every require it
 * makes stubbed to the real, mongoose-free modules those paths resolve to
 * once copied into a generated project.
 */
function loadAuthenticate({ config }) {
  const source = fs.readFileSync(AUTHENTICATE_FILE, "utf8");
  const wrapper = vm.runInThisContext(
    `(function (module, exports, require) {\n${source}\n})`,
    { filename: AUTHENTICATE_FILE }
  );
  const moduleObj = { exports: {} };
  function fakeRequire(id) {
    if (id === "../core/iam/tokens") return require("../templates/core/iam/tokens");
    if (id === "../config") return { config };
    if (id === "../core/logging/logger") {
      return { logger: { warn() {}, error() {}, info() {} } };
    }
    if (id === "../core/_generated/actorSnapshot") {
      return { ACTOR_FIELDS };
    }
    throw new Error(`Unexpected require("${id}") from authenticate.js.ejs`);
  }
  wrapper(moduleObj, moduleObj.exports, fakeRequire);
  return moduleObj.exports.authenticate;
}

function fakeReqRes(token) {
  const req = { get: (h) => (h.toLowerCase() === "authorization" ? `Bearer ${token}` : undefined) };
  let statusCode = null;
  let body = null;
  const res = {
    status(code) {
      statusCode = code;
      return this;
    },
    json(payload) {
      body = payload;
      return this;
    },
  };
  return { req, res, result: () => ({ statusCode, body }) };
}

test("an actor snapshot round-trips through sign -> verify -> toUser -> makeActorSnapshot unchanged, including a date-typed declared field", async () => {
  const { signAccessToken, verifyAccessToken } = require("../templates/core/iam/tokens");
  const makeActorSnapshot = loadMakeActorSnapshot();

  const contractExpiresOn = new Date("2027-06-30T00:00:00.000Z");
  const user = {
    userId: "u-42",
    fullName: "Amina Juma",
    email: "amina@example.org",
    office: "HQ",
    contractExpiresOn,
    passwordHash: "scrypt$should-never-appear",
    roles: ["clerk"],
  };

  const signedSnapshot = makeActorSnapshot(user);
  assert.deepEqual(Object.keys(signedSnapshot).sort(), Array.from(ACTOR_FIELDS).sort());
  assert.ok(signedSnapshot.contractExpiresOn instanceof Date, "sanity: signed with a real Date");

  const OPTS = { secret: "round-trip-secret", issuer: "kimepop-test", audience: "kimepop-test-aud" };
  const accessToken = signAccessToken({ ...signedSnapshot, permissions: ["asset:read"] }, OPTS);

  assert.ok(!accessToken.includes("scrypt$"), "the password hash must never reach the token");

  // Independently confirm the claims carry an ISO string, not a Date — this
  // is the asymmetry Fix 1b exists to close, so the test would be
  // vacuously true without it.
  const rawClaims = verifyAccessToken(accessToken, OPTS);
  assert.equal(typeof rawClaims.contractExpiresOn, "string");

  const config = {
    auth: {
      mode: "jwt",
      jwtSecret: OPTS.secret,
      jwtIssuer: OPTS.issuer,
      jwtAudience: OPTS.audience,
    },
    app: { isProduction: false },
  };
  const authenticate = loadAuthenticate({ config });
  const { req, res, result } = fakeReqRes(accessToken);

  let nextCalled = false;
  authenticate(req, res, () => {
    nextCalled = true;
  });

  assert.equal(nextCalled, true, `authenticate must call next(); got ${JSON.stringify(result())}`);
  assert.ok(req.user, "authenticate must populate req.user");

  const rebuiltSnapshot = makeActorSnapshot(req.user);

  assert.deepEqual(
    rebuiltSnapshot,
    signedSnapshot,
    "the snapshot rebuilt after a full token round trip must equal the one login started from"
  );
  assert.ok(
    rebuiltSnapshot.contractExpiresOn instanceof Date,
    "the date-typed field must be a Date again, not the ISO string the JWT carried"
  );
  assert.equal(
    rebuiltSnapshot.contractExpiresOn.getTime(),
    contractExpiresOn.getTime()
  );
});
