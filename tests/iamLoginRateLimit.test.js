const test = require("node:test");
const assert = require("node:assert/strict");

const {
  makeLoginRateLimiter,
  defaultLoginRateLimiter,
} = require("../templates/presets/iam/auth/rateLimit");

/** Minimal Express-shaped req/res fakes — the middleware only touches these. */
function fakeReq({ ip = "203.0.113.1", email = "a@b.co" } = {}) {
  return { ip, body: { email } };
}

function fakeRes() {
  const res = {
    statusCode: null,
    jsonBody: null,
    status(code) {
      res.statusCode = code;
      return res;
    },
    json(body) {
      res.jsonBody = body;
      return res;
    },
  };
  return res;
}

/** Fires `limiter` once and reports whether it reached next() or was refused. */
function fire(limiter, req) {
  let nextCalled = false;
  const res = fakeRes();
  limiter(req, res, () => {
    nextCalled = true;
  });
  return { admitted: nextCalled, res };
}

/** Asserts a refusal used the standard §17.2/§14.2 error envelope. */
function assertRateLimitedEnvelope(res) {
  assert.equal(res.statusCode, 429);
  assert.equal(res.jsonBody.success, false);
  assert.equal(typeof res.jsonBody.message, "string");
  assert.equal(res.jsonBody.error.code, "RATE_LIMITED");
  assert.deepEqual(res.jsonBody.error.details, []);
}

test("exports a shared, module-level default limiter instance", () => {
  // Critical 1: the router's middleware and the login controller must share
  // ONE limiter instance, or a successful login's recordSuccess call clears
  // counters nothing charged. See rateLimit.js's and controllers/index.js's
  // doc comments for the wiring this instance makes possible.
  assert.equal(typeof defaultLoginRateLimiter, "function");
  assert.equal(typeof defaultLoginRateLimiter.recordSuccess, "function");
});

test("admits requests up to the ceiling, then refuses with a 429 envelope", () => {
  let now = 0;
  const limiter = makeLoginRateLimiter({
    windowMs: 1000,
    maxAttempts: 3,
    ipMaxAttempts: 1000, // isolate: only the fine (ip, email) ceiling is under test
    now: () => now,
  });

  const req = fakeReq();

  for (let i = 0; i < 3; i += 1) {
    const { admitted, res } = fire(limiter, req);
    assert.ok(admitted, `attempt ${i + 1} within the ceiling must be admitted`);
    assert.equal(res.statusCode, null);
  }

  const { admitted, res } = fire(limiter, req);
  assert.equal(admitted, false, "the attempt over the ceiling must not reach next()");
  assertRateLimitedEnvelope(res);
});

test("admits again once the window has elapsed", () => {
  let now = 0;
  const limiter = makeLoginRateLimiter({
    windowMs: 1000,
    maxAttempts: 1,
    ipMaxAttempts: 1000,
    now: () => now,
  });

  const req = fakeReq();

  const first = fire(limiter, req);
  assert.ok(first.admitted, "the first attempt is always admitted");

  const second = fire(limiter, req);
  assert.equal(second.admitted, false, "the second attempt within the window is refused");
  assert.equal(second.res.statusCode, 429);

  now += 1001; // move past the window

  const third = fire(limiter, req);
  assert.ok(third.admitted, "a request after the window elapses must be admitted again");
  assert.equal(third.res.statusCode, null);
});

test("the fine (ip, email) counter tracks each pair independently — a different email from the same IP has its own fine-grained budget", () => {
  let now = 0;
  const limiter = makeLoginRateLimiter({
    windowMs: 1000,
    maxAttempts: 1,
    ipMaxAttempts: 1000, // isolate: this test is only about the fine counter
    now: () => now,
  });

  const sameIpDifferentEmail1 = fakeReq({ ip: "10.0.0.1", email: "alice@example.com" });
  const sameIpDifferentEmail2 = fakeReq({ ip: "10.0.0.1", email: "bob@example.com" });

  assert.ok(fire(limiter, sameIpDifferentEmail1).admitted, "first email from this IP is admitted");
  assert.equal(
    fire(limiter, sameIpDifferentEmail1).admitted,
    false,
    "a second attempt at the SAME email from this IP is refused by the fine counter"
  );
  assert.ok(
    fire(limiter, sameIpDifferentEmail2).admitted,
    "a DIFFERENT email from the same IP has its own fine-grained budget"
  );

  // This is deliberately NOT a claim that the limiter is un-dodgeable this
  // way: see the next two tests. A flood that keeps varying the email from
  // this one IP is capped by the COARSE per-IP counter instead, and that is
  // what actually closes the gap this fine-per-pair budget leaves open.
});

test("the fine (ip, email) counter tracks each pair independently — a different IP guessing the same email has its own fine-grained budget", () => {
  let now = 0;
  const limiter = makeLoginRateLimiter({
    windowMs: 1000,
    maxAttempts: 1,
    ipMaxAttempts: 1000, // isolate: this test is only about the fine counter
    now: () => now,
  });

  const fromIpA = fakeReq({ ip: "10.0.0.1", email: "victim@example.com" });
  const fromIpB = fakeReq({ ip: "10.0.0.2", email: "victim@example.com" });

  assert.ok(fire(limiter, fromIpA).admitted);
  assert.equal(
    fire(limiter, fromIpA).admitted,
    false,
    "same (ip, email) pair is refused on the second attempt"
  );
  assert.ok(
    fire(limiter, fromIpB).admitted,
    "a different IP guessing the same email is a different fine-grained key, own budget"
  );

  // Distributing a guessing run for ONE email across many source IPs is a
  // real, known gap of this file (each IP gets its own fine AND coarse
  // budget for that email) — see rateLimit.js's top comment. It is not
  // closed here; it is closed only by login.js's account-level lockout,
  // which is keyed on the account, not on any IP.
});

/* ---------- the coarse per-IP counter: closes the key-varying-flood gap ---------- */

test("a coarse per-IP counter caps a flood that varies the email to dodge the fine (ip, email) counter", () => {
  let now = 0;
  const limiter = makeLoginRateLimiter({
    windowMs: 1000,
    maxAttempts: 1000, // fine counter deliberately never trips in this test
    ipMaxAttempts: 3,
    now: () => now,
  });

  const ip = "198.51.100.7";
  const results = [];
  const responses = [];
  for (let i = 0; i < 6; i += 1) {
    const fired = fire(limiter, fakeReq({ ip, email: `junk${i}@example.com` }));
    results.push(fired.admitted);
    responses.push(fired.res);
  }

  assert.deepEqual(
    results,
    [true, true, true, false, false, false],
    "every distinct email from the same IP shares one coarse budget, which the flood exhausts regardless of email"
  );

  // Minor review finding: the coarse refusal's own envelope was unasserted
  // anywhere — only the fine path's `error.code` was ever checked, so
  // dropping `code: "RATE_LIMITED"` from the COARSE branch specifically
  // left the whole suite green.
  assertRateLimitedEnvelope(responses[3]);
});

test("reproduces the reported bypass end to end: a key-varying flood from the victim's own IP does not reset the victim's block", () => {
  let now = 0;
  const limiter = makeLoginRateLimiter({
    windowMs: 15 * 60 * 1000,
    maxAttempts: 3,
    ipMaxAttempts: 100,
    maxTrackedKeys: 5, // small on purpose: forces eviction pressure during the flood
    now: () => now,
  });

  const attackerIp = "1.1.1.1";
  const victim = fakeReq({ ip: attackerIp, email: "victim@x.com" });

  // Step 1: exhaust the victim's (ip, email) budget from the attacker's IP.
  for (let i = 0; i < 3; i += 1) assert.ok(fire(limiter, victim).admitted);
  assert.equal(fire(limiter, victim).admitted, false, "victim's pair is now throttled");

  // Step 2: flood 20 junk emails from the SAME IP, well past maxTrackedKeys.
  // ipMaxAttempts (100) is generous enough that this flood never trips the
  // coarse counter, so it stays a clean test of the fine map's own eviction
  // rule: a throttled, still-LIVE entry (the victim's) must never be
  // evicted to make room, no matter how much pressure a flood of
  // never-throttled junk applies.
  for (let i = 0; i < 20; i += 1) {
    fire(limiter, fakeReq({ ip: attackerIp, email: `junk${i}@x.com` }));
  }

  // Step 3: the victim's pair must still be blocked — the flood must not
  // have been able to evict a throttled, live entry to buy itself a reset.
  assert.equal(
    fire(limiter, victim).admitted,
    false,
    "the victim's block must survive a key-varying flood from the same IP"
  );
});

/* ---------- boundedness: the tracked-key map does not grow without limit ---------- */

test("the tracked-key map evicts a non-throttled entry under capacity pressure, rather than growing without bound", () => {
  // With maxTrackedKeys: 1 and maxAttempts: 1: hit key A once (admitted,
  // count 1 — NOT over the ceiling, so A is a legitimate eviction
  // candidate). Hit key B (a brand-new key while at capacity 1): A is
  // evicted to make room, since it was not throttled. Hit key A again: its
  // entry was evicted, so this is a fresh hit — ADMITTED.
  //
  // This is a genuine two-way check, not a vacuous one: if the eviction
  // block were deleted entirely (map grows without bound, nothing is ever
  // evicted), A's original entry would instead still be sitting there with
  // count 1, and this third hit would push it to count 2 — over the
  // ceiling — producing 429 instead. Admitted proves the bound is enforced
  // (A's slot was freed for B); 429 would prove it was not.
  let now = 0;
  const limiter = makeLoginRateLimiter({
    windowMs: 1_000_000,
    maxAttempts: 1,
    ipMaxAttempts: 1000, // isolate: only the fine map's eviction is under test
    maxTrackedKeys: 1,
    now: () => now,
  });

  const a = fakeReq({ ip: "10.0.0.1", email: "a@example.com" });
  const b = fakeReq({ ip: "10.0.0.2", email: "b@example.com" });

  assert.ok(fire(limiter, a).admitted, "A's first hit is admitted");
  assert.ok(fire(limiter, b).admitted, "B, a new key at capacity, evicts A (A was not throttled)");
  assert.ok(
    fire(limiter, a).admitted,
    "A's slot was freed by the eviction above, so this hit is fresh and admitted"
  );
});

test("eviction under capacity pressure never discards an already-throttled, still-live entry", () => {
  // makeRoom's core invariant: a throttled, still-live entry is never
  // sacrificed to make room for a brand-new key, no matter how many new
  // keys arrive while the map is at capacity.
  let now = 0;
  const limiter = makeLoginRateLimiter({
    windowMs: 1_000_000,
    maxAttempts: 1,
    ipMaxAttempts: 1_000_000, // generous: this test is about the FINE map only
    maxTrackedKeys: 1,
    now: () => now,
  });

  const a = fakeReq({ ip: "10.0.0.1", email: "a@example.com" });

  assert.ok(fire(limiter, a).admitted, "A's first hit is admitted");
  assert.equal(fire(limiter, a).admitted, false, "A's second hit is refused — A is now throttled");

  // Flood 10 brand-new (ip, email) pairs while the fine map is at capacity
  // 1. None of them may evict A, since A is throttled and still live (its
  // window has not elapsed).
  //
  // Critical 2 review finding: with NO safe victim available, a v3 fine map
  // failed CLOSED here — refusing every one of these floods. That is what
  // turned a measured 55,000-request flood into refusing 100% of
  // UNRELATED logins from fresh IPs for the rest of the window (a total
  // outage, not merely a bypass). The fix: once the FINE map has no safe
  // victim, admit the request WITHOUT tracking it (fall through to
  // whatever the coarse counter alone decides) rather than refuse it. Each
  // flood request below uses a fresh IP too, so the coarse counter (with
  // its own generous ceiling here) has no reason to refuse it either — the
  // assertion is that these succeed, not that nothing ever limits them.
  for (let i = 0; i < 10; i += 1) {
    const flood = fire(limiter, fakeReq({ ip: `10.0.1.${i}`, email: `flood${i}@example.com` }));
    assert.ok(
      flood.admitted,
      `flood request ${i} must be admitted (untracked) — the fine map has no safe victim, so it must fall through rather than deny service to an unrelated caller`
    );
  }

  assert.equal(
    fire(limiter, a).admitted,
    false,
    "A must still be throttled — no flood of fresh keys may evict a throttled, live entry, tracked or not"
  );
  assert.equal(
    limiter.__sizesForTests().pairHits,
    1,
    "none of the untracked flood requests may have consumed a slot in the fine map"
  );
});

test("an expired-but-throttled entry IS evicted to free room — and the new key that takes its place is genuinely tracked, not admitted untracked", () => {
  // The old `makeRoom` only ever asked "is this entry throttled?" and never
  // "has its window even elapsed?", so an expired-but-throttled entry was
  // permanently un-evictable — nothing ever looks it up again once an
  // attacker stops sending that exact key, so `freshEntry`'s own
  // lazy-expiry path never runs for it either. Given enough such
  // tombstones, the map jams forever, even long after every one of them
  // should have aged out.
  //
  // The assertion here is deliberately not just "the new key is admitted"
  // (untracked admission would ALSO look like a bare admit from the
  // outside) — it fires the new key TWICE and checks that the second hit is
  // refused, which only happens if the first hit actually created and
  // incremented a real entry for it.
  let now = 0;
  const limiter = makeLoginRateLimiter({
    windowMs: 1000,
    maxAttempts: 1,
    ipMaxAttempts: 1_000_000,
    maxTrackedKeys: 1,
    now: () => now,
  });

  const a = fakeReq({ ip: "10.0.0.1", email: "a@example.com" });
  assert.ok(fire(limiter, a).admitted);
  assert.equal(fire(limiter, a).admitted, false, "a is now throttled (count 2 > ceiling 1)");

  now += 1001; // a's window has elapsed — it is still "throttled" by count alone

  const b = fakeReq({ ip: "10.0.0.2", email: "b@example.com" });
  assert.ok(
    fire(limiter, b).admitted,
    "a's expired-but-throttled entry must be reclaimed to free room for b"
  );
  assert.equal(
    fire(limiter, b).admitted,
    false,
    "b's second hit must be refused — proving b was genuinely tracked (count 2 > ceiling 1), not admitted untracked"
  );
});

/* ---------- coarse-gates-fine: the other half of the original poisoning fix ---------- */

test("a request the coarse counter already refuses does not create or charge a fine-grained entry", () => {
  // Before this was fixed, both counters were charged unconditionally on
  // every request. That is what made poisoning the fine map free: an
  // attacker whose IP had long since blown through the coarse ceiling could
  // keep varying the submitted email forever, and every one of those
  // refused requests still built a fresh, permanent (once throttled) entry
  // in the fine map.
  let now = 0;
  const limiter = makeLoginRateLimiter({
    windowMs: 1_000_000,
    maxAttempts: 100, // generous: this test is not about the fine ceiling
    ipMaxAttempts: 1, // trips after one request
    maxTrackedKeys: 1000,
    now: () => now,
  });

  const ip = "70.70.70.70";

  assert.ok(fire(limiter, fakeReq({ ip, email: "first@example.com" })).admitted);
  assert.deepEqual(
    limiter.__sizesForTests(),
    { pairHits: 1, ipHits: 1 },
    "the admitted request charges exactly one entry in each map"
  );

  // Second request, same IP, a DIFFERENT email: the coarse counter is
  // already over budget and refuses this request before the fine counter
  // is ever consulted.
  const blocked = fire(limiter, fakeReq({ ip, email: "second@example.com" }));
  assert.equal(blocked.admitted, false);
  assertRateLimitedEnvelope(blocked.res);

  assert.deepEqual(
    limiter.__sizesForTests(),
    { pairHits: 1, ipHits: 1 },
    "a coarse-refused request must leave the fine map exactly as it was — no new entry for it"
  );
});

/* ---------- Critical 2: bounded degradation when a map saturates ---------- */

test("Critical 2 — a saturated FINE map falls through and admits, bounded only by the coarse counter, instead of denying service to unrelated callers", () => {
  // Reproduces the shape of the measured Critical finding at unit-test
  // scale: 5 distinct (ip, email) pairs, each from its own source IP,
  // driven well past the fine ceiling — each IP staying comfortably within
  // its own generous coarse budget so the coarse counter never interferes
  // with this phase, exactly like a botnet spreading a guessing run across
  // many source addresses would.
  let now = 0;
  const maxTrackedKeys = 5;
  const maxAttempts = 2;
  const ipMaxAttempts = 1000;
  const limiter = makeLoginRateLimiter({
    windowMs: 15 * 60 * 1000,
    maxAttempts,
    ipMaxAttempts,
    maxTrackedKeys,
    now: () => now,
  });

  for (let i = 0; i < maxTrackedKeys; i += 1) {
    const req = fakeReq({ ip: `9.9.${i}.1`, email: `junk${i}@x.com` });
    for (let n = 0; n <= maxAttempts; n += 1) fire(limiter, req);
  }
  assert.equal(limiter.__sizesForTests().pairHits, maxTrackedKeys, "the fine map is now full of live, throttled junk");

  // A brand-new (ip, email) pair: its own IP is fresh too, so the coarse
  // counter admits it (plenty of room there). The fine map, however, is
  // completely full of entries that are all still live AND already
  // throttled — no safe victim exists. Before the Critical 2 fix, this
  // failed closed, which is exactly what turned a 55,000-request flood
  // into refusing every unrelated login for the rest of the window.
  const probe = fakeReq({ ip: "50.50.50.50", email: "probe@x.com" });
  const probeResult = fire(limiter, probe);
  assert.ok(
    probeResult.admitted,
    "a saturated fine map must admit a fresh pair (bounded degradation), not refuse it outright"
  );
  assert.equal(
    limiter.__sizesForTests().pairHits,
    maxTrackedKeys,
    "the admitted-but-untracked probe must not have consumed a fine-map slot"
  );

  // The coarse counter still applies to this same probe's IP independently
  // — saturating the fine map does not turn off the coarse ceiling.
  for (let i = 0; i < ipMaxAttempts - 1; i += 1) fire(limiter, probe);
  const overCoarse = fire(limiter, probe);
  assert.equal(
    overCoarse.admitted,
    false,
    "the probe's own IP is still subject to its coarse budget even though the fine map never tracks it"
  );
});

test("Critical 2 — a saturated COARSE map fails closed, refusing a fresh IP rather than admitting an unbounded flood untracked", () => {
  // The coarse map is the expensive one to saturate (505k requests vs. the
  // fine map's 55k, at production defaults) — see rateLimit.js's top
  // comment. Admitting a flood of never-before-seen IPs untracked once IT
  // saturates would hand back the original poisoning bug at the IP level
  // instead of the (ip, email) level, so it keeps failing closed.
  let now = 0;
  const maxTrackedKeys = 5;
  const ipMaxAttempts = 2;
  const limiter = makeLoginRateLimiter({
    windowMs: 15 * 60 * 1000,
    maxAttempts: 1_000_000, // generous: this test is about the COARSE map only
    ipMaxAttempts,
    maxTrackedKeys,
    now: () => now,
  });

  // Fill ipHits to capacity with entries that are genuinely throttled
  // (count > ipMaxAttempts) and still live.
  for (let i = 0; i < maxTrackedKeys; i += 1) {
    const req = fakeReq({ ip: `9.9.${i}.1`, email: `junk${i}@x.com` });
    for (let n = 0; n <= ipMaxAttempts; n += 1) fire(limiter, req);
  }
  assert.equal(limiter.__sizesForTests().ipHits, maxTrackedKeys, "the coarse map is now full of live, throttled junk");

  const probe = fakeReq({ ip: "60.60.60.60", email: "probe@x.com" });
  const probeResult = fire(limiter, probe);
  assert.equal(
    probeResult.admitted,
    false,
    "a full coarse map of live, throttled junk must fail closed for a fresh IP"
  );
  assertRateLimitedEnvelope(probeResult.res);
  assert.equal(
    limiter.__sizesForTests().ipHits,
    maxTrackedKeys,
    "the refused probe must not have consumed a coarse-map slot"
  );

  // Recovery: once every junk entry ages out, service genuinely resumes —
  // the probe is admitted AND actually tracked (verified with a second hit
  // that then gets throttled at its own ceiling), not just let through once.
  now += 24 * 60 * 60 * 1000;
  const recovered = fire(limiter, probe);
  assert.ok(recovered.admitted, "expired junk must be reclaimed, restoring normal service");
  for (let i = 0; i < ipMaxAttempts - 1; i += 1) {
    assert.ok(fire(limiter, probe).admitted);
  }
  assert.equal(
    fire(limiter, probe).admitted,
    false,
    "the recovered probe is genuinely tracked and gets throttled at its own ceiling"
  );
});

/* ---------- Important 1: recordSuccess credits, rather than clears ---------- */

test("recordSuccess credits back exactly one request per successful login (not a full reset)", () => {
  let now = 0;
  const limiter = makeLoginRateLimiter({
    windowMs: 1_000_000,
    maxAttempts: 3,
    ipMaxAttempts: 1000,
    now: () => now,
  });

  const req = fakeReq({ ip: "80.80.80.80", email: "user@example.com" });

  assert.ok(fire(limiter, req).admitted); // count 1
  assert.ok(fire(limiter, req).admitted); // count 2
  assert.ok(fire(limiter, req).admitted); // count 3, at ceiling
  assert.equal(fire(limiter, req).admitted, false, "the 4th attempt is over the ceiling");

  limiter.recordSuccess(req); // credits count back to 3

  assert.equal(
    fire(limiter, req).admitted,
    false,
    "a single credit only undoes ONE spent attempt — the pair is still at its ceiling, not reset"
  );

  limiter.recordSuccess(req);
  limiter.recordSuccess(req);

  assert.ok(
    fire(limiter, req).admitted,
    "after crediting back down to 0, the pair has its full budget again"
  );
});

test("Important 1 — one valid login no longer buys unlimited guesses against OTHER accounts from the same IP", () => {
  // The regression this closes: a prior version DELETED both entries on
  // success. That let an attacker spend up to ipMaxAttempts guesses against
  // as many distinct accounts as they liked, then burn one login on an
  // account they legitimately control to wipe the coarse counter and start
  // a fresh batch — unbounded in principle, since the fine counter cannot
  // help (credential stuffing spends one guess per account, so (ip, email)
  // never itself reaches its own ceiling).
  let now = 0;
  const ipMaxAttempts = 5;
  const limiter = makeLoginRateLimiter({
    windowMs: 1_000_000,
    maxAttempts: 1_000_000, // isolate: this test is about the COARSE counter
    ipMaxAttempts,
    now: () => now,
  });

  const attackerIp = "40.40.40.40";

  // Spend the whole coarse budget guessing distinct accounts — after this
  // loop the entry's count sits exactly at the ceiling (every one of these
  // was admitted; the budget is fully, but not yet over-, spent).
  for (let i = 0; i < ipMaxAttempts; i += 1) {
    assert.ok(fire(limiter, fakeReq({ ip: attackerIp, email: `victim${i}@x.com` })).admitted);
  }

  // A successful login on the attacker's OWN account credits back exactly
  // one request — not the whole budget.
  const ownAccount = fakeReq({ ip: attackerIp, email: "attacker-own-account@x.com" });
  limiter.recordSuccess(ownAccount);

  assert.ok(
    fire(limiter, fakeReq({ ip: attackerIp, email: "next-victim@x.com" })).admitted,
    "exactly one more guess is admitted — the one request the successful login credited back"
  );
  assert.equal(
    fire(limiter, fakeReq({ ip: attackerIp, email: "another-victim@x.com" })).admitted,
    false,
    "and no more — a single successful login must not buy a second additional guess"
  );
});

/* ---------- Important 2: IP normalization ---------- */

test("Important 2 — two IPv6 addresses in the same /64 share one coarse budget", () => {
  // A /64 is the typical delegation size for a residential or mobile IPv6
  // line — one client can source a fresh address from it on every
  // connection for free. Without normalization, each address would be a
  // brand-new, unlimited coarse identity.
  let now = 0;
  const limiter = makeLoginRateLimiter({
    windowMs: 1_000_000,
    maxAttempts: 1_000_000,
    ipMaxAttempts: 2,
    now: () => now,
  });

  const addrsInSameSlash64 = [
    "2001:db8:85a3::1",
    "2001:db8:85a3::2",
    "2001:db8:85a3:0:ffff:ffff:ffff:ffff",
  ];

  for (const ip of addrsInSameSlash64.slice(0, 2)) {
    assert.ok(fire(limiter, fakeReq({ ip, email: "victim@x.com" })).admitted);
  }
  assert.equal(
    fire(limiter, fakeReq({ ip: addrsInSameSlash64[2], email: "victim@x.com" })).admitted,
    false,
    "a third address from the SAME /64 must share the same, now-exhausted coarse budget"
  );
});

test("Important 2 — a different /64 gets its own coarse budget", () => {
  let now = 0;
  const limiter = makeLoginRateLimiter({
    windowMs: 1_000_000,
    maxAttempts: 1_000_000,
    ipMaxAttempts: 1,
    now: () => now,
  });

  assert.ok(fire(limiter, fakeReq({ ip: "2001:db8:aaaa::1", email: "victim@x.com" })).admitted);
  assert.equal(
    fire(limiter, fakeReq({ ip: "2001:db8:aaaa::1", email: "victim@x.com" })).admitted,
    false,
    "the same /64 is now over budget"
  );
  assert.ok(
    fire(limiter, fakeReq({ ip: "2001:db8:bbbb::1", email: "victim@x.com" })).admitted,
    "a DIFFERENT /64 prefix has its own, unrelated coarse budget"
  );
});

test("Important 2 — an IPv4-mapped IPv6 address normalizes to the same key as the plain IPv4 form", () => {
  let now = 0;
  const limiter = makeLoginRateLimiter({
    windowMs: 1_000_000,
    maxAttempts: 1_000_000,
    ipMaxAttempts: 1,
    now: () => now,
  });

  assert.ok(fire(limiter, fakeReq({ ip: "203.0.113.9", email: "victim@x.com" })).admitted);
  assert.equal(
    fire(limiter, fakeReq({ ip: "::ffff:203.0.113.9", email: "victim@x.com" })).admitted,
    false,
    "the IPv4-mapped form of the SAME address must land in the SAME bucket, not a fresh one"
  );
});

/* ---------- Important 3: the fine key's memory is bounded, not just its count ---------- */

test("Important 3 — an attacker-chosen oversized email is clamped in the key, not stored raw", () => {
  let now = 0;
  const limiter = makeLoginRateLimiter({
    windowMs: 1_000_000,
    maxAttempts: 1,
    ipMaxAttempts: 1_000_000,
    now: () => now,
  });

  const hugeLocalPart = "a".repeat(900_000);
  const hugeEmail = `${hugeLocalPart}@example.com`;

  assert.ok(
    fire(limiter, fakeReq({ ip: "20.20.20.20", email: hugeEmail })).admitted,
    "an oversized email is still a valid, admittable request"
  );

  // A second submission of an email that differs ONLY beyond the 254-char
  // clamp must land on the SAME key — proving the key itself is bounded,
  // not merely that the request succeeded.
  const stillHugeButDifferentTail = `${hugeLocalPart}Z@example.com`;
  assert.equal(
    fire(limiter, fakeReq({ ip: "20.20.20.20", email: stillHugeButDifferentTail })).admitted,
    false,
    "two emails identical within the first 254 characters must collide onto the same clamped key"
  );
});

/* ---------- login controller wiring: recordSuccess is injected, not read off req ---------- */

test("the limiter no longer attaches anything to req — recordSuccess is called directly by the caller (see login.js)", () => {
  // A previous version attached `req.recordLoginSuccess` from inside the
  // middleware, which the login controller then read back off
  // `httpRequest.recordLoginSuccess`. That never worked in a real request:
  // `makeControllerCallback` builds an explicit whitelist and never spreads
  // `req`, so the property was always undefined by the time a controller
  // saw it (Critical 1). The fix removed that attachment entirely — success
  // is now credited by calling the exported `recordSuccess` (or the
  // instance's own `.recordSuccess`) directly, the same way login.js does.
  let now = 0;
  const limiter = makeLoginRateLimiter({
    windowMs: 1_000_000,
    maxAttempts: 1,
    ipMaxAttempts: 1_000_000,
    now: () => now,
  });

  const req = fakeReq({ ip: "81.81.81.81", email: "user2@example.com" });
  const res = fakeRes();
  let nextCalled = false;
  limiter(req, res, () => {
    nextCalled = true;
  }); // count is now 1, exactly at the ceiling — admitted
  assert.ok(nextCalled);
  assert.equal(
    "recordLoginSuccess" in req,
    false,
    "the middleware must not attach anything to req — recordSuccess is injected into the controller instead"
  );

  limiter.recordSuccess(req); // credits back to 0
  assert.ok(fire(limiter, req).admitted, "calling recordSuccess directly must credit this request's own counters");
});
