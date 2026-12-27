const jwt = require("jsonwebtoken");
const { randomBytes, createHash, timingSafeEqual } = require("crypto");
const { RESERVED_CLAIMS } = require("./reservedClaims");

/**
 * Token minting and verification (CLAUDE.md §15).
 *
 * Two very different kinds of token live here.
 *
 * The access token is a short-lived signed JWT carrying the caller's resolved
 * permissions, so the common path costs no database read. The cost of that is
 * latency on revocation: a permission change lands at the next refresh, up to
 * ACCESS_TOKEN_TTL late. An application needing instant revocation should
 * resolve permissions per request instead — permissionResolver is kept
 * separate from this module precisely so that swap is a one-line change in
 * the authenticate middleware.
 *
 * The refresh token is not a JWT at all. It is 256 bits of randomness, stored
 * hashed, single-use, and rotated on every refresh. Because it is
 * high-entropy rather than human-chosen there is nothing to brute-force, so
 * SHA-256 is the right hash here — a slow KDF would add latency to every
 * refresh and buy nothing.
 *
 * Since Task 7's fix for the missing-actor-fields defect, the access token's
 * claims are the caller's full actor snapshot (`makeActorSnapshot(user)`) —
 * `fullName`, `email` and every field a project declares in
 * `kimepop.config.js` — plus `permissions`. That is what lets `authenticate`
 * reconstruct the actor without a database read, but it also means whatever
 * a project declares becomes base64-readable in an `Authorization` header:
 * proxy access logs, browser storage, and error-tracking payloads can all
 * see it. Declaring a national ID, a salary band or similar in
 * `kimepop.config.js`'s `actor` block is a considered choice, not a free
 * one — see CLAUDE.md §19.3.
 */

const ACCESS_TOKEN_TTL = "15m";
const REFRESH_TOKEN_TTL_DAYS = 30;
const REFRESH_TOKEN_BYTES = 32;

// Pinned so a token claiming alg:"none" or a weaker algorithm is rejected
// rather than trusted.
const ALGORITHM = "HS256";

// Legitimate access tokens are ~500 bytes; 8192 is a generous ceiling, shared
// between signAccessToken (fails fast, at mint time) and verifyAccessToken
// (fails fast, before spending any verification work on unbounded input).
const MAX_TOKEN_LENGTH = 8192;

function validActorId(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function validPermissions(value) {
  if (!Array.isArray(value)) return false;
  for (const grant of value) if (typeof grant !== "string") return false;
  return true;
}

function signAccessToken(
  { userId, permissions = [], ...rest },
  { secret, expiresIn = ACCESS_TOKEN_TTL, issuer, audience } = {}
) {
  if (!secret) throw new Error("signAccessToken requires a secret");
  if (!validActorId(userId)) throw new Error("signAccessToken requires a userId");
  if (!validPermissions(permissions)) throw new Error("signAccessToken requires an array of string permissions");

  // Reject any caller-supplied reserved claims that could compromise token lifetime.
  for (const claim of RESERVED_CLAIMS) {
    if (claim in rest) {
      throw new TypeError(
        `Cannot override reserved JWT claim: ${claim}. Caller-supplied reserved claims defeat token lifetime.`
      );
    }
  }

  if (process.env.KIMEPOP_TENANT_MODE !== undefined) {
    const { isolatedClaims, scopeMatches } = require("./tenantScope");
    const scope = isolatedClaims(process.env);
    if (issuer !== process.env.JWT_ISSUER || audience !== process.env.JWT_AUDIENCE ||
        !scopeMatches({ ...scope, ...rest }, scope)) throw Error("Invalid tenant token scope.");
    Object.assign(rest, scope);
  }
  const token = jwt.sign({ userId, permissions, ...rest }, secret, {
    algorithm: ALGORITHM,
    expiresIn,
    ...(issuer ? { issuer } : {}),
    ...(audience ? { audience } : {}),
  });

  // A project's declared actor fields (kimepop.config.js) now ride on every
  // access token (see the module doc comment above). Catching an oversized
  // result here, at mint time, is the only place the failure can be
  // actionable: left unchecked, login would happily hand back a token that
  // authenticate's verifyAccessToken then rejects as "too long" on the very
  // next request — an unrecoverable 401 loop with a message that points
  // nowhere near the real cause.
  if (token.length > MAX_TOKEN_LENGTH) {
    const claims = { userId, permissions, ...rest };
    const largest = Object.keys(claims)
      .map((key) => ({ key, size: JSON.stringify(claims[key] ?? null).length }))
      .sort((a, b) => b.size - a.size)[0];
    throw new Error(
      `Signed access token would be ${token.length} characters, over the ` +
        `${MAX_TOKEN_LENGTH}-character ceiling verifyAccessToken enforces.` +
        (largest
          ? ` The largest claim is "${largest.key}" (${largest.size} characters) — ` +
            `check the actor fields declared in kimepop.config.js and the ` +
            `resolved permission set for this user.`
          : "")
    );
  }

  return token;
}

/**
 * Throws on expiry, tampering, wrong issuer/audience, a wrong algorithm,
 * missing actor identity or malformed permissions.
 *
 * Token length is validated before verification to prevent unbounded input from
 * reaching jwt.verify. 8192 characters is far above any legitimate access token
 * (typical tokens ~500 bytes) and far below anything that costs real work.
 */
function verifyAccessToken(token, { secret, issuer, audience } = {}) {
  if (!secret) throw new Error("verifyAccessToken requires a secret");

  // Reject oversized tokens promptly before verification.
  // Legitimate access tokens are ~500 bytes; 8192 is a generous ceiling.
  if (typeof token === "string" && token.length > MAX_TOKEN_LENGTH) {
    throw new Error("Token is too long and likely malformed.");
  }

  const claims = jwt.verify(token, secret, {
    algorithms: [ALGORITHM],
    ...(issuer ? { issuer } : {}),
    ...(audience ? { audience } : {}),
  });
  // Use the same precedence as authenticate.toUser. An explicit but invalid
  // userId masks sub during projection and would leave a grant without an actor.
  if (!claims || typeof claims !== "object" ||
      !validActorId(Object.hasOwn(claims, "userId") ? claims.userId : claims.sub) ||
      (Object.hasOwn(claims, "permissions") && !validPermissions(claims.permissions))) {
    throw new Error("Invalid access token actor or permissions.");
  }
  // Actor projections may intentionally omit principalType. A contradictory
  // human attestation must never survive projection of a machine identity.
  if (claims && Object.hasOwn(claims, "principalType") && claims.principalType !== "human"
      && Array.isArray(claims.permissions)) {
    claims.permissions = claims.permissions.filter((grant) => grant !== "workflow:human");
  }
  return claims;
}

function hashRefreshToken(token) {
  return createHash("sha256").update(String(token)).digest("hex");
}

function mintRefreshToken({ ttlDays = REFRESH_TOKEN_TTL_DAYS } = {}) {
  const token = randomBytes(REFRESH_TOKEN_BYTES).toString("base64url");
  return {
    token,
    tokenHash: hashRefreshToken(token),
    expiresAt: new Date(Date.now() + ttlDays * 24 * 60 * 60 * 1000),
  };
}

/** Constant time, and false rather than throwing on anything unexpected. */
function refreshTokenMatches(token, storedHash) {
  if (typeof token !== "string" || typeof storedHash !== "string") return false;

  const actual = Buffer.from(hashRefreshToken(token), "utf8");
  const expected = Buffer.from(storedHash, "utf8");
  if (actual.length !== expected.length) return false;

  return timingSafeEqual(actual, expected);
}

module.exports = {
  signAccessToken,
  verifyAccessToken,
  mintRefreshToken,
  hashRefreshToken,
  refreshTokenMatches,
  ACCESS_TOKEN_TTL,
  REFRESH_TOKEN_TTL_DAYS,
};
