const { scrypt, randomBytes, timingSafeEqual } = require("crypto");
const { promisify } = require("util");

const derive = promisify(scrypt);

/**
 * Password hashing (CLAUDE.md §15).
 *
 * Uses Node's built-in scrypt rather than argon2id. Argon2id is the stronger
 * recommendation, but it needs a native module — which means build failures on
 * some machines merely installing a scaffolder. scrypt is memory-hard, ships
 * with Node, and is an accepted choice. This is a deliberate trade of some
 * hashing strength for install reliability; revisit it if the project ever
 * takes on a native dependency for other reasons.
 *
 * The stored form carries its own parameters, so cost can be raised later
 * without invalidating existing hashes.
 */

const MIN_PASSWORD_LENGTH = 12;
const KEY_LENGTH = 64;
const SALT_LENGTH = 16;

// OWASP's password storage cheat sheet lists four equal-strength scrypt
// configurations that trade N against p: N=2^17,r=8,p=1 (128 MiB/hash);
// N=2^16,r=8,p=2 (64 MiB/hash); N=2^15,r=8,p=3 (32 MiB/hash); N=2^14,r=8,p=5
// (16 MiB/hash). We use N=2^15,r=8,p=3: it is OWASP-listed, and — unlike
// N=2^17,p=1 — it keeps the 32 MiB-per-hash memory footprint the previous
// (too weak) N=2^15,r=8,p=1 configuration already had. That matters because
// a server verifies many logins concurrently; N=2^17 would need 128 MiB per
// concurrent hash instead of 32 MiB for the same resistance to offline
// cracking.
const COST = Object.freeze({ N: 32768, r: 8, p: 3 });
// Node's memory requirement for scrypt is ~128 * N * r bytes (p does not
// factor in). maxmem must exceed that; the *2 leaves headroom.
const MAXMEM = 128 * COST.N * COST.r * 2;

// verifyPassword parses N/r/p/salt/key from the untrusted `stored` string —
// a value that can come from a compromised or corrupted credential store, a
// bad migration, or a seed script — so every one of those values must be
// bounded before it ever reaches scrypt or a Buffer allocation. scrypt's own
// maxmem guard only rejects a call when maxmem is smaller than 128*N*r; it
// does not stop a caller (like this one, which must honor whatever cost an
// old hash recorded) from scaling maxmem up to match an attacker-chosen N.
// Without an independent ceiling, a stored value such as N=2^31 asks scrypt
// to allocate multi-terabytes of memory: the process does not fail fast, it
// hangs while the allocation is paged in and is eventually SIGKILLed by the
// OS's OOM killer — taking every concurrent request down with it, not just
// the one hostile login attempt.
//
// The band below covers every OWASP-listed configuration above (including
// the historical N=2^15,r=8,p=1 this module used to write) with generous
// room to raise cost later, while still refusing anything that resembles a
// real cracking attempt.
const MIN_COST_N = 2 ** 12; // 4,096 — below the lightest OWASP option (2^14)
const MAX_COST_N = 2 ** 20; // 1,048,576 — above the heaviest OWASP option (2^17)
const MIN_COST_R = 1;
const MAX_COST_R = 32;
const MIN_COST_P = 1;
const MAX_COST_P = 16;
// Independent hard ceiling on the actual memory scrypt would need
// (~128 * N * r bytes), so a large-but-in-range N combined with a
// large-but-in-range r still cannot demand more than this. 256 MiB sits
// comfortably above the 128 MiB the heaviest OWASP-listed configuration
// (N=2^17,r=8,p=1) needs, while still refusing anything in the
// hundreds-of-megabytes range and up — the earlier 1 GiB ceiling let a
// config four times heavier than any legitimate one through.
const MAX_SCRYPT_MEMORY_BYTES = 256 * 1024 * 1024; // 256 MiB

// p multiplies scrypt's CPU time roughly linearly, but — unlike N and r —
// it does not factor into Node's own memory formula (128*N*r), so the
// memory cap above does nothing to bound it. A triple such as
// N=2^17,r=8,p=16 passes every individual range check above and the memory
// cap (128 MiB either way, since p is excluded from it) yet costs on the
// order of 16x the heaviest legitimate configuration in CPU time.
// crypto.scrypt runs on libuv's threadpool (four threads by default), so a
// few concurrent verifies against such a row stall every other threadpool
// operation in the process, not just the hostile login itself. Cap total
// work (N*r*p) at 4x the heaviest OWASP configuration
// (N=2^17,r=8,p=1 => N*r*p=1,048,576), leaving headroom for a future cost
// rise while refusing anything absurd.
const MAX_COST_WORK = 2 ** 17 * 8 * 1 * 4; // 4,194,304

// Real salts are SALT_LENGTH (16) bytes and real keys are KEY_LENGTH (64)
// bytes. These bands are generous but finite: wide enough to tolerate a
// future re-tune, narrow enough that nothing resembling an attacker-chosen
// size gets through.
const MIN_SALT_LENGTH = 8; // bytes
const MAX_SALT_LENGTH = 64; // bytes
const MIN_KEY_LENGTH = 16; // bytes
const MAX_KEY_LENGTH = 128; // bytes

// Base64 needs ceil(n/3)*4 characters to encode n bytes, padding included.
// These are deliberately checked against the *encoded* string — before
// Buffer.from ever allocates or scans it — because a decoded key length
// becomes scrypt's keylen: an unbounded keyB64 previously forced both a
// huge allocation and a keylen-proportional (i.e. also unbounded) key
// derivation. The +4 leaves slack for non-canonical padding.
const MAX_SALT_B64_LENGTH = Math.ceil(MAX_SALT_LENGTH / 3) * 4 + 4;
const MAX_KEY_B64_LENGTH = Math.ceil(MAX_KEY_LENGTH / 3) * 4 + 4;

// A correct power-of-two check for any safe integer. The tempting one-liner
// `(value & (value - 1)) === 0` coerces both operands to int32, so it is
// silently wrong above 2**31 (e.g. it reports 3*2**31 — not a power of two —
// as one). That is harmless today only because the N range check above
// (N <= MAX_COST_N) rejects any such N regardless of this helper's answer;
// raising MAX_COST_N later must not silently inherit a broken check.
function isPowerOfTwo(value) {
  if (!Number.isInteger(value) || value <= 0) return false;
  let remaining = value;
  while (remaining % 2 === 0) {
    remaining /= 2;
  }
  return remaining === 1;
}

/** Is this a cost triple scrypt should ever be asked to run with? */
function isSafeCost({ N, r, p }) {
  if (!isPowerOfTwo(N) || N < MIN_COST_N || N > MAX_COST_N) return false;
  if (!Number.isInteger(r) || r < MIN_COST_R || r > MAX_COST_R) return false;
  if (!Number.isInteger(p) || p < MIN_COST_P || p > MAX_COST_P) return false;
  if (128 * N * r > MAX_SCRYPT_MEMORY_BYTES) return false;
  if (N * r * p > MAX_COST_WORK) return false;
  return true;
}

/** Normalise so the same password typed on different platforms matches. */
const canonical = (plain) => plain.normalize("NFKC");

async function hashPassword(plain) {
  if (typeof plain !== "string") {
    throw new TypeError("Password must be a string.");
  }

  // The minimum length must be enforced on what is actually derived. NFKC
  // can compose a base character with a combining mark into a single code
  // point, so the raw string can be longer than the canonical one — checking
  // `plain.length` would let a password that hashes to far fewer characters
  // slip past the gate.
  const normalised = canonical(plain);
  if (normalised.length < MIN_PASSWORD_LENGTH) {
    throw new RangeError(
      `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`
    );
  }

  const salt = randomBytes(SALT_LENGTH);
  const key = await derive(normalised, salt, KEY_LENGTH, {
    ...COST,
    maxmem: MAXMEM,
  });

  return [
    "scrypt",
    COST.N,
    COST.r,
    COST.p,
    salt.toString("base64"),
    key.toString("base64"),
  ].join("$");
}

/**
 * Never throws. A malformed or absent stored hash is a false, not an error —
 * callers compare credentials in paths where an exception would leak which
 * accounts exist.
 */
async function verifyPassword(plain, stored) {
  if (typeof plain !== "string" || typeof stored !== "string") return false;

  const parts = stored.split("$");
  if (parts.length !== 6) return false;

  const [algorithm, n, r, p, saltB64, keyB64] = parts;
  if (algorithm !== "scrypt") return false;

  const cost = { N: Number(n), r: Number(r), p: Number(p) };
  if (!isSafeCost(cost)) return false;

  // Reject an implausibly long encoded salt/key before Buffer.from ever
  // allocates or scans it (see MAX_SALT_B64_LENGTH/MAX_KEY_B64_LENGTH above).
  if (saltB64.length > MAX_SALT_B64_LENGTH || keyB64.length > MAX_KEY_B64_LENGTH) {
    return false;
  }

  let salt;
  let expected;
  try {
    salt = Buffer.from(saltB64, "base64");
    expected = Buffer.from(keyB64, "base64");
  } catch {
    return false;
  }
  if (
    salt.length < MIN_SALT_LENGTH ||
    salt.length > MAX_SALT_LENGTH ||
    expected.length < MIN_KEY_LENGTH ||
    expected.length > MAX_KEY_LENGTH
  ) {
    return false;
  }

  try {
    const actual = await derive(canonical(plain), salt, expected.length, {
      ...cost,
      maxmem: 128 * cost.N * cost.r * 2,
    });
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

module.exports = {
  hashPassword,
  verifyPassword,
  MIN_PASSWORD_LENGTH,
  // Exported so the int32-wraparound class of bug (gap 3) can be tested
  // directly, independent of the N range check that happens to mask it in
  // isSafeCost today.
  isPowerOfTwo,
};
