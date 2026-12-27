const test = require("node:test");
const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");

const {
  hashPassword,
  verifyPassword,
  MIN_PASSWORD_LENGTH,
  isPowerOfTwo,
} = require("../templates/core/iam/passwords");

const GOOD = "correct horse battery staple";

test("a hash verifies against its own password", async () => {
  const stored = await hashPassword(GOOD);
  assert.equal(await verifyPassword(GOOD, stored), true);
});

test("a wrong password does not verify", async () => {
  const stored = await hashPassword(GOOD);
  assert.equal(await verifyPassword("wrong horse battery staple", stored), false);
  assert.equal(await verifyPassword("", stored), false);
});

test("the same password hashes differently every time", async () => {
  const a = await hashPassword(GOOD);
  const b = await hashPassword(GOOD);
  assert.notEqual(a, b, "a per-hash salt must be used");
  assert.equal(await verifyPassword(GOOD, a), true);
  assert.equal(await verifyPassword(GOOD, b), true);
});

test("the stored form names its algorithm and parameters", async () => {
  const stored = await hashPassword(GOOD);
  const [algorithm, ...rest] = stored.split("$");
  assert.equal(algorithm, "scrypt");
  assert.equal(rest.length, 5, "N, r, p, salt, key");
  assert.ok(!stored.includes(GOOD), "the plaintext must not appear in the hash");
});

test("a password shorter than the minimum is refused", async () => {
  await assert.rejects(() => hashPassword("short"), /at least 12/);
  assert.equal(MIN_PASSWORD_LENGTH, 12);
});

test("a non-string password is refused", async () => {
  for (const bad of [null, undefined, 12345678901234, {}, []]) {
    await assert.rejects(() => hashPassword(bad), /must be a string/);
  }
});

test("verify returns false rather than throwing on a malformed stored hash", async () => {
  for (const bad of ["", "not-a-hash", "scrypt$1$2", "bcrypt$a$b$c$d", null, undefined]) {
    assert.equal(await verifyPassword(GOOD, bad), false, JSON.stringify(bad));
  }
});

test("unicode passwords are normalised so equivalent forms match", async () => {
  // The same string composed two ways must verify — otherwise a user who
  // sets a password on one OS cannot sign in from another.
  const composed = "paßwort-café-123";
  const decomposed = "paßwort-café-123";
  const stored = await hashPassword(composed);
  assert.equal(await verifyPassword(decomposed, stored), true);
});

test("a stored hash with an absurd cost fails fast instead of exhausting memory", async () => {
  // N=2^31 implies a multi-terabyte scrypt buffer. Without an upper bound on
  // the parsed cost, verifyPassword would hand this straight to scrypt and
  // the process would hang (and eventually get OOM-killed) rather than
  // rejecting the malformed input the way every other bad-input path does.
  const hostile = ["scrypt", 2147483648, 8, 1, "AAAAAAAAAAAAAAAA", "AAAAAAAA"].join("$");
  const start = Date.now();
  const result = await verifyPassword(GOOD, hostile);
  const elapsedMs = Date.now() - start;
  assert.equal(result, false);
  assert.ok(
    elapsedMs < 500,
    `expected a fast rejection, took ${elapsedMs}ms — looks like scrypt was actually invoked`
  );
});

test("the minimum length is enforced on the canonicalised password, not the raw input", async () => {
  // NFKC composes a base letter + combining accent into one code point, so a
  // 13-UTF-16-unit input can canonicalise down to something far shorter. If
  // the length gate runs on the raw string, a password that hashes to only a
  // few characters can sneak past the 12-character minimum.
  const raw = "P" + "á".repeat(6); // "P" + 6x (a + combining acute) = 13 units, canonicalises to 7 chars
  assert.equal(raw.length, 13);
  assert.equal(raw.normalize("NFKC").length, 7);
  await assert.rejects(() => hashPassword(raw), /at least 12/);
});

test("a hash made under the old N=2^15,r=8,p=1 parameters still verifies under the current cost", async () => {
  // The stored form is self-describing: it carries the N/r/p it was made
  // with, so raising COST (defect 3) must never break existing credentials.
  // This also covers defect 4 -- nothing else in the suite builds a stored
  // value whose embedded cost differs from the module's current constants,
  // so a regression that made verifyPassword ignore the embedded parameters
  // in favor of the current ones would otherwise pass unnoticed.
  const { scrypt, randomBytes } = require("node:crypto");
  const { promisify } = require("node:util");
  const derive = promisify(scrypt);

  const oldCost = { N: 32768, r: 8, p: 1 }; // the module's previous, weaker COST
  const salt = randomBytes(16);
  const key = await derive(GOOD.normalize("NFKC"), salt, 64, {
    ...oldCost,
    maxmem: 128 * oldCost.N * oldCost.r * 2,
  });
  const oldStyleStored = [
    "scrypt",
    oldCost.N,
    oldCost.r,
    oldCost.p,
    salt.toString("base64"),
    key.toString("base64"),
  ].join("$");

  assert.equal(await verifyPassword(GOOD, oldStyleStored), true);
  assert.equal(await verifyPassword("wrong horse battery staple", oldStyleStored), false);
});

test("a fresh hash embeds the current, OWASP-listed cost parameters", async () => {
  const stored = await hashPassword(GOOD);
  const [, n, r, p] = stored.split("$");
  assert.equal(Number(n), 32768, "N=2^15");
  assert.equal(Number(r), 8);
  assert.equal(Number(p), 3, "p=3 keeps the 32 MiB footprint at OWASP strength");
});

// --- Fix pass 2: every value parsed from an untrusted stored hash must be
// bounded before it reaches a Buffer allocation or a scrypt derivation. ---

test("a stored hash with an implausibly long key is rejected without invoking scrypt", async () => {
  // saltB64/keyB64 were decoded with no length check, and expected.length
  // (the decoded key length) was then handed to scrypt as keylen. A
  // 22.5 MB-decoding key forces both a large Buffer.from and a
  // keylen-proportional derivation -- benchmarking the real derive() call
  // with a keylen this size (with valid, in-range N/r/p) took well over a
  // second, growing roughly linearly with keylen. The salt and cost here
  // are otherwise valid so only the oversized key is under test.
  const salt = randomBytes(16).toString("base64");
  const oversizedKey = "A".repeat(30_000_000); // decodes to ~22.5 MB
  const hostile = ["scrypt", 32768, 8, 3, salt, oversizedKey].join("$");

  const start = Date.now();
  const result = await verifyPassword(GOOD, hostile);
  const elapsedMs = Date.now() - start;

  assert.equal(result, false);
  assert.ok(
    elapsedMs < 500,
    `expected a fast rejection, took ${elapsedMs}ms -- looks like scrypt was actually invoked`
  );
});

test("a stored hash with an implausibly long salt is rejected without invoking scrypt", async () => {
  // Symmetric case: an unbounded saltB64 forces a large Buffer.from and
  // (benchmarked directly against scrypt) measurably slows the derive
  // call too, even though the key here is a normal, in-band size.
  const oversizedSalt = "A".repeat(30_000_000); // decodes to ~22.5 MB
  const key = randomBytes(64).toString("base64");
  const hostile = ["scrypt", 32768, 8, 3, oversizedSalt, key].join("$");

  const start = Date.now();
  const result = await verifyPassword(GOOD, hostile);
  const elapsedMs = Date.now() - start;

  assert.equal(result, false);
  assert.ok(
    elapsedMs < 500,
    `expected a fast rejection, took ${elapsedMs}ms -- looks like scrypt was actually invoked`
  );
});

test("decoded salt/key lengths outside the plausible band are rejected even at modest sizes", async () => {
  // Distinct from the two tests above: this exercises the *post-decode*
  // byte-length bound, not the pre-decode encoded-length gate -- these
  // sizes are far too small to be slow either way, so only correctness is
  // asserted here.
  const validSalt = randomBytes(16).toString("base64");
  const validKey = randomBytes(64).toString("base64");
  const tooShortSalt = randomBytes(4).toString("base64"); // below the 8-byte floor
  const tooLongKey = randomBytes(200).toString("base64"); // above the 128-byte ceiling

  assert.equal(
    await verifyPassword(
      GOOD,
      ["scrypt", 32768, 8, 3, tooShortSalt, validKey].join("$")
    ),
    false
  );
  assert.equal(
    await verifyPassword(
      GOOD,
      ["scrypt", 32768, 8, 3, validSalt, tooLongKey].join("$")
    ),
    false
  );
});

test("a cost triple within every individual bound but with excessive total work is rejected promptly", async () => {
  // N=2^17,r=8 is the heaviest OWASP-listed configuration on its own
  // (128 MiB, under both the per-field ranges and the memory cap). p does
  // not factor into Node's memory formula, so pushing p to its individual
  // max (16) leaves the memory cap unmoved while multiplying CPU time by
  // roughly 16x -- benchmarking N=131072,r=8 directly showed cost scaling
  // almost linearly with p (p=1 ~300ms, p=4 ~1.2s), so p=16 would run
  // several seconds if actually attempted. A memory-only cap lets this
  // triple through; a total-work cap must not.
  const salt = randomBytes(16).toString("base64");
  const key = randomBytes(64).toString("base64");
  const hostile = ["scrypt", 131072, 8, 16, salt, key].join("$");

  const start = Date.now();
  const result = await verifyPassword(GOOD, hostile);
  const elapsedMs = Date.now() - start;

  assert.equal(result, false);
  assert.ok(
    elapsedMs < 500,
    `expected a fast rejection, took ${elapsedMs}ms -- looks like scrypt was actually invoked`
  );
});

test("a cost triple within the old 1 GiB memory cap but over the tightened 256 MiB cap is rejected promptly", async () => {
  // N=2^20,r=3,p=1 needs ~384 MiB (128*N*r): comfortably under the
  // previous 1 GiB ceiling, over the tightened 256 MiB one, and (at
  // N*r*p=3,145,728) well under the total-work cap from the test above --
  // isolating this assertion to the memory bound specifically. The return
  // value alone can't distinguish before/after here (a mismatched
  // password already legitimately returns false), so promptness is the
  // signal: today this cost is "safe" enough to actually run scrypt with,
  // which takes on the order of a second.
  const salt = randomBytes(16).toString("base64");
  const key = randomBytes(64).toString("base64");
  const hostile = ["scrypt", 2 ** 20, 3, 1, salt, key].join("$");

  const start = Date.now();
  const result = await verifyPassword(GOOD, hostile);
  const elapsedMs = Date.now() - start;

  assert.equal(result, false);
  assert.ok(
    elapsedMs < 500,
    `expected a fast rejection, took ${elapsedMs}ms -- looks like scrypt was actually invoked`
  );
});

test("isPowerOfTwo is correct beyond the 32-bit range the bitwise trick silently breaks on", () => {
  // (value & (value - 1)) === 0 coerces both operands to int32. 3 * 2**31
  // = 6,442,450,944 is not a power of two, but the bitwise trick reports
  // it as one. It is harmless today only because the separate N range
  // check (N <= 2^20) rejects any such N regardless of this helper's
  // answer -- but the helper itself must be correct so a future rise in
  // MAX_COST_N does not silently inherit a broken power-of-two check.
  assert.equal(isPowerOfTwo(3 * 2 ** 31), false);
  assert.equal(isPowerOfTwo(2 ** 20), true);
  assert.equal(isPowerOfTwo(2 ** 31), true);
  assert.equal(isPowerOfTwo(0), false);
  assert.equal(isPowerOfTwo(-8), false);
  assert.equal(isPowerOfTwo(1.5), false);
});

test("users.spec.js's password minLength cannot drift from MIN_PASSWORD_LENGTH", () => {
  // users.spec.js declares `password` with a literal minLength rather than
  // importing this module: a module spec is loaded both from the preset
  // directory (by `add-iam`) and from inside a generated project (by
  // `kimepop generate`), and no relative path resolves in both places. That
  // literal has no compiler to keep it honest, so a test does the job
  // instead — the same "kept in step by a test, not by hope" pattern
  // commands/doctor.js uses for the wildcard permission rule it shares with
  // core/utils/authorize.js.
  const userSpec = require("../templates/presets/iam/users.spec.js");
  assert.equal(userSpec.fields.password.minLength, MIN_PASSWORD_LENGTH);
  assert.equal(userSpec.fields.password.inputOnly, true);
  assert.equal(userSpec.fields.password.required, true);
});
