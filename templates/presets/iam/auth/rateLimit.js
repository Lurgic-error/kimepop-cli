/**
 * In-memory rate limiter for POST /auth/login.
 *
 * ACCURACY NOTE (this file has been wrong three times — v1 was bypassable by
 * varying the submitted email, v2 poisoned its own map with un-evictable
 * tombstones, v3 traded that for an unconditional fail-closed that let a
 * saturated map deny service to every caller): every claim below is meant to
 * describe only what the code actually does. If you change the code, check
 * this comment and README.md's "Login rate limiting" section still match —
 * shipping a comment that asserts a property the code does not have is
 * exactly how the first three versions went wrong.
 *
 * `login.js`'s account lockout (`use-cases/login.js`, `MAX_FAILED_ATTEMPTS =
 * 5`, `LOCKOUT_MINUTES = 15`) already caps identifiable guesses against ONE
 * account at roughly 5 per 15 minutes — stricter than this file's own
 * `maxAttempts` (10) — and a locked account returns the identical generic
 * failure a wrong password would, so a caller cannot use the message
 * changing as an oracle for the account's lock state. Do not describe this
 * file as the thing standing between a guessing script and an account; it
 * is not, and tuning `maxAttempts` under that belief tunes the wrong knob.
 * What this file actually adds on top of that lockout:
 *
 *   - it slows a flood that keeps VARYING the submitted email from one
 *     source, which the per-account lockout cannot see at all (it only
 *     ever looks at one account's own failure count);
 *   - it caps the total volume of login attempts — including successful
 *     ones — one source can throw at this route in a window, which bounds
 *     attacker-driven scrypt/bcrypt verification cost and audit-log volume
 *     even before any account-level state is touched.
 *
 * This file tracks two independent, per-process counters:
 *
 *   - a FINE counter keyed on (normalized client IP, submitted email)
 *     together (`maxAttempts`, default 10 per 15-minute window) — slows
 *     repeated guessing at one account from one source.
 *   - a COARSE counter keyed on normalized IP alone (`ipMaxAttempts`,
 *     default 100 per window) — caps the total number of login attempts a
 *     single source can make in a window, so varying the submitted email
 *     cannot be used to dodge the fine counter and flood the endpoint
 *     without limit.
 *
 * What this file does NOT do: stop a distributed guessing run against ONE
 * email spread across many source IPs. Each IP gets its own coarse budget
 * and its own independent fine-grained budget for that email, so a caller
 * with many source addresses can still spread attempts across them. That
 * gap is not closed here — it is only closed by the account-level lockout
 * in login.js once enough failures accumulate on the account itself
 * (tracked on the user document, not per IP), which is a separate,
 * out-of-scope-for-this-file mechanism. Do not describe this limiter as
 * closing that gap; it does not.
 *
 * IP NORMALIZATION — an IPv6 /64 delegation is one client, not a botnet.
 * A residential or mobile IPv6 line is typically handed a full /64 (2^64
 * addresses), and nothing stops a client from sourcing a fresh address from
 * it on every connection for free. Keying either counter on the bare
 * `req.ip` therefore let a single host mint an unlimited number of distinct
 * rate-limit identities at zero cost. `normalizeIp` below collapses any
 * IPv6 address to its /64 prefix (the first 4 of its 8 groups) before it is
 * used in either key, and strips the `::ffff:`-mapped-IPv4 form down to the
 * plain IPv4 address it represents (an unnormalized mapped address would
 * otherwise sit in a different bucket than the same host's plain-IPv4
 * connections). This does not, and cannot, distinguish a NAT64/CGNAT-style
 * v6 gateway serving many real users from one host deliberately rotating
 * within its own /64 — see the CGNAT limitation below, which applies
 * identically after normalization.
 *
 * BOTH keys use a NUL character (`\u0000`) as their field separator, not
 * `::` — an IPv6 address routinely contains `::` itself, so
 * `${ip}::${email}` was ambiguous about where the IP ends and the email
 * begins whenever the IP was IPv6. `\u0000` cannot appear in a normalized
 * IP or in an email address, so the split point is unambiguous.
 *
 * HONEST LIMITATION about the coarse counter — read before relying on the
 * defaults in production: `ipMaxAttempts` (100 per 15-minute window) is a
 * single budget shared by everyone behind one address. It is NOT true that
 * the fine counter alone prevents one attacker from locking out a shared
 * address — the coarse counter, keyed on IP alone, is exactly what a flood
 * of 100+ requests from any one source exhausts, attacker or not, and it
 * charges successful logins too (see `recordSuccess` below for the escape
 * hatch that gives a legitimate caller back exactly what their own
 * successful request spent). Behind an office NAT, a school lab, or
 * especially carrier-grade NAT (where thousands of unrelated mobile
 * subscribers can share one public address), 100 legitimate sign-ins in 15
 * minutes is not unusual and this ceiling will fire with no attacker
 * present. An operator running behind CGNAT or any other address-sharing
 * egress should raise `ipMaxAttempts`, or replace `ipKeyFor`/`pairKeyFor`
 * below with a key that has more entropy than a bare address (a per-device
 * or per-session identifier forwarded by the edge, for instance) — this
 * file does not do either for you.
 *
 * `recordSuccess(req)` — injected into the login controller (see
 * ../controllers/login.js and ./controllers/index.js's wiring of
 * `defaultLoginRateLimiter.recordSuccess`), never called from this file —
 * CREDITS one request back to both of the caller's counters the moment a
 * login actually succeeds, rather than clearing them outright. Crediting,
 * not clearing, matters: an earlier version of this function DELETED both
 * entries on success, which meant one valid credential let an attacker
 * reset their own coarse budget indefinitely — spend up to `ipMaxAttempts`
 * guesses against as many distinct accounts as they like, then burn one
 * login on an account they legitimately control to wipe the slate and start
 * a fresh batch of guesses, unbounded in principle. Crediting back exactly
 * one request per successful login gives a real user behind a shared
 * address their own share of the budget back without handing an attacker
 * anything more than the one request their valid credential already spent.
 *
 * MEMORY, NOT JUST KEY COUNT, IS BOUNDED. `maxTrackedKeys` bounds how many
 * entries each map holds, but an earlier version of this file interpolated
 * `req.body.email` into the fine key with no length limit — and this
 * middleware runs before `validateLogin`, so the only ceiling was
 * `express.json({ limit: "1mb" })`. A caller submitting near-megabyte
 * "emails" could retain gigabytes across a full `maxTrackedKeys` map before
 * any request-count ceiling ever engaged. `MAX_EMAIL_KEY_LENGTH` (254 — RFC
 * 5321's own maximum mailbox length) clamps what actually goes into the
 * key, so the real bound on a map's memory is now `maxTrackedKeys` times a
 * small, fixed-size key — not `maxTrackedKeys` times whatever an attacker
 * chooses to send.
 *
 * BOUNDED DEGRADATION WHEN A MAP SATURATES. `maxTrackedKeys` cannot be
 * exceeded, so once a map is genuinely full of live (unexpired), already-
 * throttled entries — no expired entry to reclaim, no non-throttled entry
 * safe to evict (see `makeRoom`'s own comment) — something has to give for
 * a brand-new key. The two maps are treated differently on purpose:
 *
 *   - the FINE map falls through and admits the request WITHOUT tracking
 *     it. The coarse counter has already run (see `rateLimitLogin` below —
 *     coarse is always checked first) and still enforces its own per-IP
 *     ceiling on this same request, so the request is not unconditionally
 *     free; it only loses the (ip, email) refinement for as long as the
 *     fine map stays saturated. An earlier version of this file refused
 *     (fail closed) here instead, which is what turned a measured 55,000-
 *     request flood into refusing 100% of *unrelated* logins from fresh
 *     addresses for the rest of the window — the fine map is roughly 9x
 *     cheaper for an attacker to saturate than the coarse map (55k requests
 *     vs. 505k, at production defaults), so it is also the map whose
 *     saturation must not turn into a full outage.
 *   - the COARSE map keeps failing closed when it saturates. Filling it
 *     (505,000 requests at production defaults, ~9x the fine map's cost)
 *     is deliberately the expensive path, and admitting an unbounded flood
 *     of never-before-seen IPs untracked here would hand back exactly the
 *     original poisoning bug this file exists to close, at the IP level
 *     instead of the (ip, email) level. A genuinely saturated coarse map
 *     denies service to callers with a not-yet-tracked IP until entries
 *     age out; that is a real cost (see "once the map saturates" in
 *     README.md's Known Constraints), not a free pass, but it is the
 *     bounded failure mode, not an open door.
 *
 * Either kind of saturation logs one rate-limited `logger.warn` (at most
 * once per `windowMs`, per map) naming which map and both maps' current
 * sizes — so an operator can tell "a map is jammed" from "the service is
 * just quiet" instead of the limiter failing silently in either direction.
 * `logger` is an injectable constructor option (default: a minimal
 * console-based fallback), not a `require("../../core/logging/logger")` —
 * deliberately: this file has zero cross-module requires so it stays
 * requirable in isolation (this repo's own tests do exactly that) and
 * portable regardless of how deep the module tree nests it. A project
 * wiring up its own limiter instance may inject the real structured logger:
 * `makeLoginRateLimiter({ logger: require("../../core/logging/logger").logger })`.
 * Nothing here ever logs the submitted email or password (§19.3 — an email
 * is PII); only counts and map sizes are logged.
 *
 * HONEST LIMITATION — read before relying on this in production: both
 * stores are plain in-memory Maps, scoped to a single Node process. They
 * reset on every restart and are invisible across processes. A
 * multi-instance deployment (more than one app replica, requests fanned
 * out behind a load balancer) needs either a shared store (Redis, or
 * similar) or a limiter enforced at the load balancer / API gateway layer
 * instead — this file does not provide that, and was never meant to. It is
 * an authored file, not a generated one: the project owner is expected to
 * replace it once a real deployment topology exists.
 */

const WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const MAX_ATTEMPTS = 10; // attempts per (ip, email) pair within the window
const IP_MAX_ATTEMPTS = 100; // attempts per ip alone within the window
const MAX_TRACKED_KEYS = 5000; // bounds each map's ENTRY COUNT (see MAX_EMAIL_KEY_LENGTH for the memory bound)
const MAX_EMAIL_KEY_LENGTH = 254; // RFC 5321's own maximum mailbox length

function defaultLogger() {
  // A minimal, dependency-free fallback — see the file-level comment on why
  // this is not `require("../../core/logging/logger")`. Shaped closely
  // enough to that logger's own fallback (single JSON line on stderr) that
  // swapping a real structured logger in later changes nothing structural.
  return {
    warn(msgOrContext, maybeMsg) {
      const [msg, context] =
        typeof msgOrContext === "string" ? [msgOrContext, {}] : [maybeMsg || "", msgOrContext];
      const line = { level: "warn", time: new Date().toISOString(), msg, ...context };
      process.stderr.write(`${JSON.stringify(line)}\n`);
    },
  };
}

/**
 * Collapses `rawIp` to the identity this limiter actually keys on:
 *   - an IPv4-mapped IPv6 address ("::ffff:203.0.113.5") becomes the plain
 *     IPv4 address it represents, so it lands in the same bucket as a
 *     direct IPv4 connection from the same host;
 *   - any other IPv6 address collapses to its /64 prefix (the first 4 of
 *     its 8 groups) — see the file-level comment for why a bare IPv6
 *     address is the wrong granularity;
 *   - a plain IPv4 address passes through unchanged.
 */
function normalizeIp(rawIp) {
  if (!rawIp) return "unknown-ip";
  const ip = String(rawIp).split("%")[0]; // drop a zone id (e.g. "%eth0"), if present

  const mapped = ip.match(/^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/i);
  if (mapped) return mapped[1];

  if (!ip.includes(":")) return ip; // plain IPv4 — nothing to collapse

  let groups;
  if (ip.includes("::")) {
    const [head, tail] = ip.split("::");
    const headGroups = head ? head.split(":") : [];
    const tailGroups = tail ? tail.split(":") : [];
    const zerosNeeded = Math.max(0, 8 - headGroups.length - tailGroups.length);
    groups = [...headGroups, ...Array(zerosNeeded).fill("0"), ...tailGroups];
  } else {
    groups = ip.split(":");
  }

  const prefix = groups.slice(0, 4);
  while (prefix.length < 4) prefix.push("0");
  return `${prefix.map((g) => g || "0").join(":")}::/64`;
}

function makeLoginRateLimiter({
  windowMs = WINDOW_MS,
  maxAttempts = MAX_ATTEMPTS,
  ipMaxAttempts = IP_MAX_ATTEMPTS,
  maxTrackedKeys = MAX_TRACKED_KEYS,
  maxEmailKeyLength = MAX_EMAIL_KEY_LENGTH,
  // Injectable so tests can move time forward without a real sleep.
  now = () => Date.now(),
  // Injectable so a project can supply its real structured logger — see the
  // file-level comment for why the default is not a require() of core.
  logger = defaultLogger(),
} = {}) {
  const pairHits = new Map(); // "ip\u0000email" -> { count, resetAt }
  const ipHits = new Map(); // ip -> { count, resetAt }
  const lastSaturationWarnAt = { pairHits: 0, ipHits: 0 };

  /**
   * Looks up `key` in `map`, lazily dropping it first if its window has
   * already elapsed. Only the key being looked up is ever inspected — never
   * the whole map — so an unauthenticated request costs O(1) here rather
   * than a full-map sweep.
   */
  function freshEntry(map, key, currentTime) {
    const entry = map.get(key);
    if (entry && entry.resetAt <= currentTime) {
      map.delete(key);
      return null;
    }
    return entry || null;
  }

  /**
   * Makes room for a new key in `map` when it is at `maxTrackedKeys`
   * capacity.
   *
   * An expired entry (`resetAt <= currentTime`) is always the preferred
   * victim, REGARDLESS of its count: its window is over, so it is stale
   * bookkeeping nothing still needs, unlike a slot still inside its window.
   *
   * Only once there is no expired entry to reclaim does this fall back to
   * evicting the lowest-count entry among those that are NOT throttled
   * (`count > ceiling` is never a victim on this path) — the entry furthest
   * from ever mattering. If every remaining tracked entry is both live
   * (unexpired) AND already throttled, there is no safe victim — see
   * `hit`'s own comment for what happens next, which now differs by map.
   *
   * @returns {boolean} true if `map` has room to track a new key.
   */
  function makeRoom(map, maxKeys, ceiling, currentTime) {
    if (map.size < maxKeys) return true;

    for (const [key, entry] of map) {
      if (entry.resetAt <= currentTime) {
        map.delete(key);
        return true;
      }
    }

    let victimKey = null;
    let victimCount = Infinity;
    for (const [key, entry] of map) {
      if (entry.count > ceiling) continue; // never evict a throttled, still-live entry
      if (entry.count < victimCount) {
        victimCount = entry.count;
        victimKey = key;
      }
    }
    if (victimKey === null) return false;
    map.delete(victimKey);
    return true;
  }

  /** At most one warning per map per `windowMs` — see the file-level comment. */
  function warnOnSaturation(mapName, currentTime) {
    if (currentTime - lastSaturationWarnAt[mapName] < windowMs) return;
    lastSaturationWarnAt[mapName] = currentTime;
    logger.warn("Login rate limiter map is saturated with live, throttled entries", {
      map: mapName,
      maxTrackedKeys,
      pairHitsSize: pairHits.size,
      ipHitsSize: ipHits.size,
    });
  }

  /**
   * Records one hit against `key` in `map` and reports whether it is within
   * budget.
   *
   * When the map is full of live, already-throttled entries and `makeRoom`
   * cannot free a safe slot, the response depends on `failClosedOnNoRoom`:
   * `true` (used for the coarse/`ipHits` map) refuses the request and never
   * tracks it; `false` (used for the fine/`pairHits` map) admits the
   * request WITHOUT tracking it, falling back to whatever the coarse
   * counter already decided. See the file-level "BOUNDED DEGRADATION"
   * section for why the two maps are treated differently.
   */
  function hit(map, mapName, key, currentTime, ceiling, failClosedOnNoRoom) {
    let entry = freshEntry(map, key, currentTime);
    if (!entry) {
      if (!makeRoom(map, maxTrackedKeys, ceiling, currentTime)) {
        warnOnSaturation(mapName, currentTime);
        return { admitted: !failClosedOnNoRoom, tracked: false };
      }
      entry = { count: 0, resetAt: currentTime + windowMs };
      map.set(key, entry);
    }
    entry.count += 1;
    return { admitted: entry.count <= ceiling, tracked: true };
  }

  function pairKeyFor(req) {
    const ip = normalizeIp(req.ip);
    const rawEmail = String(req.body?.email || "")
      .toLowerCase()
      .trim();
    const email =
      (rawEmail.length > maxEmailKeyLength ? rawEmail.slice(0, maxEmailKeyLength) : rawEmail) ||
      "unknown-email";
    return `${ip}\u0000${email}`;
  }

  function ipKeyFor(req) {
    return normalizeIp(req.ip);
  }

  /**
   * Credits one request back to both of the caller's counters. Called from
   * the login controller once `authServices.login` actually succeeds (see
   * ../controllers/login.js, which receives this function by injection —
   * see ./controllers/index.js), never from this file itself: a middleware
   * running before the credential check has no way to know the outcome.
   *
   * This CREDITS (decrements by one, floored at zero) rather than clears —
   * see the file-level comment for why clearing outright was the bug.
   */
  function recordSuccess(req) {
    creditEntry(pairHits, pairKeyFor(req));
    creditEntry(ipHits, ipKeyFor(req));
  }

  function creditEntry(map, key) {
    const entry = map.get(key);
    if (!entry) return;
    entry.count = Math.max(0, entry.count - 1);
  }

  function rateLimitLogin(req, res, next) {
    const currentTime = now();

    // Coarse first. A request the coarse counter already refuses must not
    // go on to create or charge a fine-grained (ip, email) entry too — that
    // was the other half of the original poisoning bug: an attacker varying
    // the email on every request got refused by ipHits alone, for free,
    // while still building a fresh pairHits entry on every single one of
    // those refused requests.
    const coarse = hit(ipHits, "ipHits", ipKeyFor(req), currentTime, ipMaxAttempts, true);
    if (!coarse.admitted) {
      return res.status(429).json({
        success: false,
        message: "Too many sign-in attempts. Please try again later.",
        error: { code: "RATE_LIMITED", details: [] },
      });
    }

    const fine = hit(pairHits, "pairHits", pairKeyFor(req), currentTime, maxAttempts, false);
    if (!fine.admitted) {
      return res.status(429).json({
        success: false,
        message: "Too many sign-in attempts. Please try again later.",
        error: { code: "RATE_LIMITED", details: [] },
      });
    }

    return next();
  }

  // Exposed directly on the returned function so the login controller (and
  // any test that has a limiter instance but not a live request/response
  // cycle) can invoke it without going through Express.
  rateLimitLogin.recordSuccess = recordSuccess;

  // Test-support only: reports how many keys each map is currently
  // tracking. Not part of this middleware's contract with the rest of the
  // app — nothing outside this file's own tests should read it.
  rateLimitLogin.__sizesForTests = () => ({
    pairHits: pairHits.size,
    ipHits: ipHits.size,
  });

  return rateLimitLogin;
}

/**
 * A single shared instance for the process's lifetime. `routes/authRoutes.js`
 * mounts this as `/login`'s middleware by default, and
 * `controllers/index.js` injects its `recordSuccess` into the login
 * controller — the same instance in both places is what makes a successful
 * login actually credit the counters the middleware in front of it just
 * charged (see recordSuccess's own comment, and
 * the login rate-limit regression tests for the bug this closes: two
 * independently-constructed limiters never shared state, so the credit
 * always landed on counters nothing ever checked).
 */
const defaultLoginRateLimiter = makeLoginRateLimiter();

module.exports = {
  makeLoginRateLimiter,
  defaultLoginRateLimiter,
  LOGIN_RATE_LIMIT_WINDOW_MS: WINDOW_MS,
  LOGIN_RATE_LIMIT_MAX_ATTEMPTS: MAX_ATTEMPTS,
  LOGIN_RATE_LIMIT_IP_MAX_ATTEMPTS: IP_MAX_ATTEMPTS,
  LOGIN_RATE_LIMIT_MAX_TRACKED_KEYS: MAX_TRACKED_KEYS,
  LOGIN_RATE_LIMIT_MAX_EMAIL_KEY_LENGTH: MAX_EMAIL_KEY_LENGTH,
};
