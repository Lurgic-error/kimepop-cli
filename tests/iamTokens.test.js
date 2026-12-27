const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

const {
  signAccessToken,
  verifyAccessToken,
  mintRefreshToken,
  hashRefreshToken,
  refreshTokenMatches,
  ACCESS_TOKEN_TTL,
  REFRESH_TOKEN_TTL_DAYS,
} = require("../templates/core/iam/tokens");

const OPTS = { secret: "test-secret-not-used-anywhere-real", issuer: "kimepop-test" };
const CLAIMS = { userId: "u-1", permissions: ["asset:read"] };

test("an access token round-trips its claims", () => {
  const token = verifyAccessToken(signAccessToken(CLAIMS, OPTS), OPTS);
  assert.equal(token.userId, "u-1");
  assert.deepEqual(token.permissions, ["asset:read"]);
});

test("a tampered token is rejected", () => {
  const token = signAccessToken(CLAIMS, OPTS);
  const [header, payload, signature] = token.split(".");
  const forged = Buffer.from(
    JSON.stringify({ userId: "attacker", permissions: ["*"] })
  ).toString("base64url");

  assert.throws(() => verifyAccessToken(`${header}.${forged}.${signature}`, OPTS));
});

test("a token signed with another secret is rejected", () => {
  const token = signAccessToken(CLAIMS, { ...OPTS, secret: "someone-elses-secret" });
  assert.throws(() => verifyAccessToken(token, OPTS));
});

test("an expired token is rejected", () => {
  const token = signAccessToken(CLAIMS, { ...OPTS, expiresIn: "-1s" });
  assert.throws(() => verifyAccessToken(token, OPTS), /expired/i);
});

test("a token from another issuer is rejected", () => {
  const token = signAccessToken(CLAIMS, { ...OPTS, issuer: "somewhere-else" });
  assert.throws(() => verifyAccessToken(token, OPTS));
});

test("the algorithm is pinned so 'none' cannot be forced", () => {
  const forged = [
    Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url"),
    Buffer.from(JSON.stringify({ userId: "attacker" })).toString("base64url"),
    "",
  ].join(".");

  assert.throws(() => verifyAccessToken(forged, OPTS));
});

test("access tokens are short-lived by default", () => {
  assert.equal(ACCESS_TOKEN_TTL, "15m");
});

test("a minted refresh token is high entropy and its hash is stored, not the token", () => {
  const { token, tokenHash, expiresAt } = mintRefreshToken();

  assert.equal(typeof token, "string");
  assert.ok(token.length >= 43, "at least 256 bits base64url-encoded");
  assert.notEqual(token, tokenHash);
  assert.ok(!tokenHash.includes(token));
  assert.ok(expiresAt instanceof Date);
  assert.ok(expiresAt > new Date(), "expiry is in the future");
});

test("two minted refresh tokens never collide", () => {
  const seen = new Set();
  for (let i = 0; i < 200; i += 1) seen.add(mintRefreshToken().token);
  assert.equal(seen.size, 200);
});

test("a refresh token matches its own hash and nothing else", () => {
  const { token, tokenHash } = mintRefreshToken();

  assert.equal(refreshTokenMatches(token, tokenHash), true);
  assert.equal(refreshTokenMatches(mintRefreshToken().token, tokenHash), false);
  assert.equal(hashRefreshToken(token), tokenHash, "hashing is deterministic");
});

test("refresh token matching never throws on junk input", () => {
  const { tokenHash } = mintRefreshToken();
  for (const bad of [null, undefined, "", "short", 42, {}]) {
    assert.equal(refreshTokenMatches(bad, tokenHash), false, JSON.stringify(bad));
    assert.equal(refreshTokenMatches("whatever", bad), false, JSON.stringify(bad));
  }
});

test("refresh tokens expire far enough out to be useful", () => {
  assert.equal(REFRESH_TOKEN_TTL_DAYS, 30);
});

test("the auth middleware verifies through the pinned core helper", () => {
  const source = fs.readFileSync(
    "templates/project/src/middleware/authenticate.js.ejs",
    "utf8"
  );
  assert.doesNotMatch(
    source,
    /jwt\.verify\(/,
    "verification must go through core/iam/tokens so the algorithm stays pinned"
  );
  assert.match(source, /verifyAccessToken/);
});

test("reserved JWT claims (iat, exp, nbf, iss, aud, sub, jti) are rejected", () => {
  const reserved = ["iat", "exp", "nbf", "iss", "aud", "sub", "jti"];
  for (const claim of reserved) {
    assert.throws(
      () => signAccessToken({ userId: "u-1", permissions: [], [claim]: "attacker" }, OPTS),
      (err) => err.name === "TypeError" && err.message.includes(claim),
      `claim ${claim} must be rejected with TypeError naming the claim`
    );
  }
});

test("a token with injected far-future iat is rejected", () => {
  const tenYearsFromNow = Math.floor(Date.now() / 1000) + 10 * 365 * 24 * 60 * 60;
  assert.throws(
    () => signAccessToken({ userId: "u-1", permissions: [], iat: tenYearsFromNow }, OPTS),
    /TypeError/,
    "caller-supplied iat must be rejected"
  );
});

test("a normally-minted token expires about 15 minutes from now", () => {
  const token = signAccessToken(CLAIMS, OPTS);
  const decoded = verifyAccessToken(token, OPTS);
  const nowSeconds = Math.floor(Date.now() / 1000);
  const expectedExpSeconds = nowSeconds + 15 * 60;
  const expiryDriftSeconds = Math.abs(decoded.exp - expectedExpSeconds);
  assert.ok(
    expiryDriftSeconds < 5,
    `exp should be ~15 minutes away, got drift of ${expiryDriftSeconds}s`
  );
});

test("tokens longer than 8192 characters are rejected promptly", () => {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString(
    "base64url"
  );
  const payload = Buffer.from(JSON.stringify({ userId: "u-1", data: "x".repeat(10000) })).toString(
    "base64url"
  );
  const oversizedToken = `${header}.${payload}.signature`;

  const start = Date.now();
  assert.throws(() => verifyAccessToken(oversizedToken, OPTS), /token.*too.*long/i);
  const elapsed = Date.now() - start;
  assert.ok(elapsed < 100, `rejection should be prompt, got ${elapsed}ms`);
});

test("signAccessToken itself rejects a claim set that would sign into an oversized token, naming the largest claim", () => {
  // Fix 1d (Task 7 review): since login/refreshSession now sign the full
  // actor snapshot rather than just { userId, permissions }, token size is
  // a function of what a project declares in kimepop.config.js. Left
  // unchecked, login would happily mint a token that authenticate's
  // verifyAccessToken then rejects as "too long" on the very next request —
  // an unrecoverable 401 loop with a message pointing nowhere near the real
  // cause. signAccessToken must catch this itself, at mint time.
  assert.throws(
    () =>
      signAccessToken(
        { userId: "u-1", permissions: [], bio: "x".repeat(9000) },
        OPTS
      ),
    (err) => /character/i.test(err.message) && err.message.includes("bio"),
    "must name the offending claim and mention size"
  );
});

test("other extra claims (not reserved) are allowed", () => {
  const token = signAccessToken(
    { userId: "u-1", permissions: [], tenantId: "tenant-123", customField: "value" },
    OPTS
  );
  const decoded = verifyAccessToken(token, OPTS);
  assert.equal(decoded.tenantId, "tenant-123");
  assert.equal(decoded.customField, "value");
});
