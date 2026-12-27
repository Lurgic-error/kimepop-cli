# Auth Module

## Purpose

The HTTP surface over the IAM preset's authentication use cases: sign in,
refresh a session, sign out, read the caller's own identity, and change the
caller's own password.

## Account policy

For a new issuer use JWT authentication, an explicit issuer and audience,
a private signing key of at least 32 random bytes and an independent database.
SQL issuers require an account policy and use serialized transactions on the
service's private SQL document table. MongoDB issuers require a replica set
or sharded cluster for account policy. Enable it in **Environment** before
starting or set `KIMEPOP_ACCOUNT_POLICY` outside source control. An empty JSON
object selects the password and session defaults. For TOTP and recovery,
configure a dedicated base64-encoded 32-byte `mfaKey`. For passkeys, set
`passkeyOrigin` to the exact trusted HTTPS origin. Plan backup and recovery
of configuration before enrollment. Removing a configured factor or replacing
its encryption key prevents startup. Do not use a production password or key
in a project template, example, log or shell command argument.

With policy enabled the routes in `account-policy/routes.js` use the same
credential and session logic for every supported database. Legacy login
routes apply only to MongoDB issuers without account policy. Configure
`KIMEPOP_IAM_ORIGIN` on a separate consumer for current-session checks.
Outside local development use a mutually trusted network, TLS and a separate
service database for each owner.

## Temporary access

On a local issuer, open **Account policy → Add temporary role**. Choose
explicit business permissions and any parent roles. Save the policy and
restart the issuer. If the launch environment manages the policy, set
`temporaryRoles` to an object keyed by role name. Each definition contains
`permissions` and optional `inherits` arrays. Set `reviewDays` to a review
interval of 1–90 days, or zero for one initial approval. Keep password,
session and factor settings in place.

In **Users & authentication → View user → Temporary access**, request a role
for another user. An independent reviewer must approve it. The user signs
in again or refreshes the session after the start time. Review the expiry
and case reference before any decision. Revoke an assignment to end it.

These authenticated POST routes use the configured API prefix and a local
issuer session. They are available only when temporary roles are configured.
Use the recipient's `userId` on every request.

| Route | Permission | Additional request fields |
| --- | --- | --- |
| `/auth/delegate` | `user:delegate` and each ordinary business permission | `role`, `reason`, `from`, `until` |
| `/auth/review-access` | `user:reviewAccess` | None |
| `/auth/approve-grant` | `user:approveGrant` | `assignmentId` |
| `/auth/renew-grant` | `user:renewGrant` | `assignmentId`, `reason` |
| `/auth/revoke-grant` | `user:revokeGrant` | `assignmentId` |

Use UTC ISO timestamps ending in `Z`. The grant must end within 90 days.
Use a case reference without personal details as the reason. A periodic
review requires a positive review interval and keeps the original expiry.
Missing a required review pauses access. A removed permission or a suspended
delegator can also suspend a grant. Revoke it for permanent withdrawal.

## Business Context

Every other module a project builds sits behind `authenticate` and needs a
caller who already has a token. This module is what issues that token in
the first place, and the one deliberate exception to "every route in this
framework is generated."

## Why this module's routes are hand-written

`buildMakeRoutes` (the router every spec-driven module gets) derives its
paths from CRUD controller-key prefixes (`list|find|create|update|archive|
restore|delete`) and attaches `authenticate` to **every** route it
registers. Neither fits here:

- `login` and `refresh` must be reachable **without** a token — that is the
  entire point of the endpoint.
- `login`, `refresh`, `logout`, `me` and `changePassword` match none of the
  CRUD prefixes `buildMakeRoutes` understands.

So `routes/authRoutes.js` is written by hand, and decides explicitly, route
by route, which side of the authentication line each endpoint sits on. It is
the only hand-written router in the framework; if you are tempted to add
another one elsewhere, that is a sign the spec-driven module structure is
the wrong fit for what you are building, not that hand-written routers are
now the norm.

There is also no `auth.spec.js`. `commands/doctor.js`'s `collect()` skips
any module directory with no spec file, so this module is invisible to
`kimepop generate`/`kimepop doctor` drift checks — correctly: there is
nothing generated here to drift from.

## Main Entities / Aggregate Roots

None owned by this module. It orchestrates the `user` and `session`
entities that live in the `users` and `sessions` modules; the `login`,
`refreshSession` and `logout` use cases it calls were built in Task 6
(`use-cases/`).

## Value Objects

None owned by this module either. The one repeated structured shape it
passes around — the actor snapshot (`{ userId, fullName, email }`) — is a
core value object (`core/utils/actorSnapshot.js`), not something this
module defines; it only reads `httpRequest.user` and hands it to use cases
unchanged.

## Business Rules

- `login` never discloses *why* a sign-in failed — wrong password, unknown
  email, and a locked account all return the same generic message (see
  "Login rate limiting" below for why).
- A successful `change-password` revokes every session belonging to that
  user, including the one making the request — see "Password change and
  session revocation" below.
- A refresh token is single-use; presenting an already-rotated one revokes
  the whole session family rather than guessing whether it was replayed or
  merely lost — see "Refresh rotation and family revocation" below.
- Every mutating action here (`login`, `refresh`, `logout`) targets only
  the caller's own identity. There is no path in this module for one
  caller to act on another's session or account.

## Status Lifecycle

None. This module has no entity of its own with a status field — it
orchestrates the `user` and `session` lifecycles owned by the `users` and
`sessions` modules, and does not introduce a lifecycle of its own.

## Routes

| Method | Path                        | Auth required | Notes |
|--------|-----------------------------|----------------|-------|
| POST   | `/api/v1/auth/login`        | No             | Rate-limited (see below). |
| POST   | `/api/v1/auth/refresh`      | No             | The refresh token itself is the credential. |
| POST   | `/api/v1/auth/logout`       | Yes            | Idempotent — revoking an already-gone session is a success. |
| GET    | `/api/v1/auth/me`           | Yes            | No use case — reads the actor snapshot and permissions already on the request. |
| POST   | `/api/v1/auth/change-password` | Yes         | See "Password change" below. |

## Swagger/OpenAPI Reference

All five routes above are documented in `docs/auth.swagger.js` under the
tag `Identity and Access - Authentication` (§22.2 — a domain-specific tag,
never a vague one like `Entity` or `General`). This is a hand-written
Swagger file, not a generated one: unlike every spec-driven module, there
is no `auth.spec.js` for `generators/swagger.js` to read, so this follows
§22.1's recommended authored layout (`docs/<entity>.swagger.js` +
`docs/index.js`) instead of the `_generated/` convention. `swagger.config.js`'s
`apis` glob (`**/*.swagger.js`) picks it up from any depth, so `/docs` and
`/docs.json` include it with no further wiring.

Documented per route: path, method, whether authentication is required
(`login` and `refresh` carry `security: []`; `logout`, `me` and
`change-password` require `bearerAuth`), the request body schema, the
success response, and every error response the route can actually
produce — including `429` from `rateLimit.js` on `/login` and the
`sessionsRevoked: false` partial-success shape on `/change-password`
(both still `200`, not an error response, but documented as a distinct
outcome). The `AuthenticatedUser` schema returned by `/login` and
`/refresh` is its own schema, not a `$ref` to the generated `User`
schema — see `docs/auth.swagger.js`'s own doc comment for why: the
generated `User` schema (from `users.spec.js`) currently documents
`passwordHash` as a property (a pre-existing gap in
`generators/swagger.js`, out of scope here), and referencing it would
have re-published that leak on two more routes. Nothing in this file
documents `passwordHash` or a refresh-token hash.

## Login rate limiting

`login.js`'s account lockout (`use-cases/login.js`, `MAX_FAILED_ATTEMPTS =
5`, `LOCKOUT_MINUTES = 15`) already caps identifiable guesses against ONE
account at roughly 5 per 15 minutes — stricter than this file's own fine
counter (10) — and a locked account gets the exact same generic failure a
wrong password would, so an attacker cannot use the message changing as an
oracle for the account's lock state. An earlier version of this section
claimed "nothing else in this stack throttles repeated password guesses" —
that is not true, and tuning `rateLimit.js`'s `maxAttempts` under that
belief tunes the wrong knob. What `rateLimit.js` actually adds on top of
that lockout:

- it slows a flood that keeps **varying the submitted email** from one
  source, which the per-account lockout cannot see at all (it only ever
  looks at one account's own failure count);
- it caps the total volume of login attempts — including successful ones —
  one source can throw at this route in a window, bounding
  attacker-driven scrypt/bcrypt verification cost and audit-log volume even
  before any account-level state is touched.

`rateLimit.js` does this with two independent, named-constant counters:

- a **fine** counter keyed on `(normalized client IP, submitted email)`
  together (10 attempts per 15-minute window) — slows repeated guessing at
  one account from one source. On its own this says nothing about a shared
  address: see the coarse counter below for that.
- a **coarse** counter keyed on normalized IP alone (100 attempts per
  window) — caps the total number of attempts one source can make, so
  varying the submitted email cannot be used to dodge the fine counter and
  flood the endpoint without limit.

That is the honest extent of what this file does. It does **not** stop a
distributed guessing run against one email spread across many source IPs —
each IP gets its own fine and coarse budget, so a caller with many source
addresses can still spread attempts across them. That gap is closed only by
`login.js`'s account-level lockout once enough failures accumulate on the
account itself (tracked on the user document, not per IP), which is a
separate mechanism from this file.

**IP normalization.** A residential or mobile IPv6 line is typically handed
a full /64 (2^64 addresses), and a client can source a fresh address from
it on every connection for free. Keying either counter on the bare `req.ip`
let one host mint unlimited distinct rate-limit identities at zero cost —
measured: one request per source across 60,000 IPv6 addresses in the same
/64, 60,000/60,000 admitted against a single victim email. `rateLimit.js`
now collapses any IPv6 address to its /64 prefix (and an IPv4-mapped IPv6
address to the plain IPv4 form it represents) before using it in either
key, so one host's whole delegation shares one budget. This cannot
distinguish a real NAT64/CGNAT gateway serving many genuine users from one
host deliberately rotating within its own /64 — see the CGNAT paragraph
below, which applies identically after normalization.

**The fine key's memory is bounded, not just its entry count.** This
middleware runs before `validateLogin`, so an earlier version's fine key —
built by interpolating `req.body.email` with no length limit — was bounded
only by `express.json({ limit: "1mb" })`. Measured: 200 requests with
~900 KB "emails" retained ~176 MB; at the default `maxTrackedKeys` (5000)
the fine map alone could have retained gigabytes of attacker-chosen bytes.
The email is now clamped to 254 characters (RFC 5321's own maximum mailbox
length) before it goes into the key, so a map's memory bound is now
`maxTrackedKeys` times a small, fixed-size key.

**The coarse counter is a single shared budget, and it is not just an
attacker's problem.** It is keyed on IP alone, so 100 cheap requests from
one address in a 15-minute window will exhaust it regardless of who sent
them — an office behind one NAT address, a school lab, or (worst case)
carrier-grade NAT, where thousands of unrelated mobile subscribers can
share one public address, can all trip it with no attacker present. It also
charges **successful** logins, not just failed guesses — a login does not
get a pass on the counter it just used.

**What happens when a map is completely full matters, and the two maps are
handled differently on purpose.** `maxTrackedKeys` bounds each map's entry
count; once a map is genuinely full of live (unexpired), already-throttled
entries, something has to give for a brand-new key:

- the **fine** map falls through and **admits** the request without
  tracking it — the coarse counter (checked first on every request) still
  applies independently, so the request is not unconditionally free, it
  only loses the (ip, email) refinement while the fine map stays saturated.
  Measured, at production defaults: 55,000 requests from one IP (5,000
  emails × 11) fill the fine map; before this fix that meant **0/1000**
  fresh, unrelated logins admitted for the rest of the window — a total
  outage dressed up as a security control. After the fix, the same flood
  no longer denies service to anyone else.
- the **coarse** map keeps **failing closed** when it saturates — it is the
  more expensive map to fill (505,000 requests at production defaults,
  roughly 9x the fine map's cost), and admitting an unbounded flood of
  fresh IPs untracked here would recreate the original poisoning bug at the
  IP level instead of the (ip, email) level.

Either kind of saturation logs a rate-limited `logger.warn` (at most once
per window, per map) naming which map and both maps' sizes, so "under
attack" is distinguishable from "the limiter is silently broken." Nothing
is ever logged from the submitted email or password (§19.3).

**`recordSuccess` credits, it does not clear.** The moment a login actually
succeeds, the login controller (`../controllers/login.js`, via an injected
`recordSuccess` dependency — see below) credits back exactly one request to
both of the caller's counters. An earlier version deleted both entries
outright on success, which meant one valid credential let an attacker
reset their own coarse budget indefinitely: spend up to `ipMaxAttempts`
guesses against as many distinct accounts as they liked, then burn one
login on an account they legitimately control to wipe the slate and start a
fresh batch — measured at 4,950 distinct-account guesses admitted in one
window against a ceiling of 100, unbounded in principle (the fine counter
cannot help: credential stuffing spends one guess per account, so
`(ip, email)` never itself reaches its own ceiling). Crediting exactly one
request per success still gives a real user behind a shared address their
own share of the budget back the moment they sign in, without handing an
attacker anything beyond the one request their valid credential already
spent.

**Wiring: `recordSuccess` is injected into the login controller, not read
off the request.** A previous version attached `req.recordLoginSuccess`
from inside this middleware and had the controller call
`httpRequest.recordLoginSuccess?.()`. That never worked in a real request:
`makeControllerCallback` (`core/utils/controllerCallback.js`) builds the
object every controller receives from an explicit whitelist and never
spreads `req`, so the property was always `undefined` by the time a
controller saw it — measured end to end: five consecutive SUCCESSFUL
logins produced `200, 200, 429, 429, 429`, throttling a user on their third
successful sign-in. `rateLimit.js` now exports a single shared instance,
`defaultLoginRateLimiter`; `../routes/authRoutes.js` mounts it on `/login`
by default and `../controllers/index.js` injects its `recordSuccess`
directly into the login controller, which calls it with the `httpRequest`
object it already has (`ip` and `body.email` are both already on
`makeControllerCallback`'s whitelist — nothing needed adding to core for
one preset).

**Operators behind CGNAT, or any other address-sharing egress, should not
rely on the 100-per-window default.** Either raise `ipMaxAttempts` to
something that comfortably covers the largest address-sharing group your
traffic sees, or replace the IP-based key in `ipKeyFor`/`pairKeyFor` with
something that has more entropy than a bare address (a per-device or
per-session identifier forwarded by the edge, for instance). `rateLimit.js`
does neither of these for you — see its own top-of-file comment.

**This limiter is in-memory and per-process.** It resets on restart and is
invisible across replicas. A multi-instance deployment needs a shared store
(Redis, or similar) or a limiter enforced at the load balancer / API
gateway — `rateLimit.js` is an authored file precisely so the project owner
can replace it once a real deployment topology exists.

## Password change and session revocation

`change-password` is driven by this module's own `authServices.changePassword`
use case (`use-cases/changePassword.js`), which owns both writes and their
order (§9, §10.1 — a controller must call exactly one use case, never a
repository directly):

1. It calls the users module's `changePassword` use case (Task 5), which
   verifies the current password and writes the new hash. This looks the
   account up by `actor.userId` via
   `userRepository.findForAuthenticationById` — **not** by `actor.email`.
   `email` is unique-indexed but mutable: a token minted before an email
   change still carries the stale address, and because the index is
   unique, that stale address can later belong to a *different* account.
   `userId` is what the token actually authenticates and cannot go stale
   this way.
2. Only once that succeeds does it revoke **every** REFRESH session
   belonging to the user via `sessionRepository.revokeAllForUser`, including
   the session the caller is using right now to make the request. There is
   no way to spare it: doing so would require knowing the caller's
   refresh-token family id, and the access token does not carry one;
   inventing that is Task 3 (`core/iam/tokens.js`) work and remains out of
   scope here. Revocation runs strictly after the password write, never
   before — revoking first would sign a user out for merely mistyping their
   current password.

**This does not revoke the caller's current access token, and the response
message says so.** An earlier version of this message claimed "every
session, including this one, has been signed out" — that overstates what
revocation does. `revokeAllForUser` only touches refresh SESSIONS (the rows
`/refresh` consumes); the access token already issued for this very request
is a self-contained JWT with no revocation mechanism (see
`core/iam/tokens.js`'s module comment) and stays valid for up to
`ACCESS_TOKEN_TTL` (15 minutes) after this call — for the caller, and for
anyone else who holds a copy of it. For the one flow whose entire premise is
"my account may be compromised", that residual window is exactly the number
that matters, so both success messages in `controllers/changePassword.js`
state it explicitly, and the caller should treat that token as live until
it naturally expires, not as already ended.

If the password write fails, revocation is never attempted and the error
propagates unchanged. If the password write **succeeds** but the revocation
then fails (a transient database error, say), that is deliberately not
treated as a 500: the password already changed, and telling the caller
otherwise would send them retrying with a now-wrong "current" password
while the sessions this revocation exists to end stay live. Instead the
failure is logged, `AuthEvents.SESSION_REVOCATION_FAILED` is published (see
"Events Published" below) so an operator can act on it, and the response
still succeeds (`200`) but says plainly that the password changed while the
other sessions may still be active and should be revoked manually — see
`controllers/changePassword.js`.

The access token carries the caller's full actor snapshot (`userId`,
`fullName`, `email`, and any field a project declares in
`kimepop.config.js`) as of Task 7's review fix — see
`core/iam/tokens.js`'s doc comment — so `httpRequest.user.email` (and every
other declared field) is populated under `AUTH_MODE=jwt`, not `null`. The
change-password lookup does not depend on that claim regardless, per point
1 above.

## Refresh rotation and family revocation

Refresh tokens are single-use. `refreshSession.js` retires the presented
token and mints a new one in the same session family (`familyId`) on every
call — a valid refresh always rotates.

If a refresh token that has *already* been rotated away is presented again,
that is either a replay of an intercepted token or the caller has otherwise
lost control of it, and there is no way to tell which apart. Rather than
guess, the whole family is revoked (`sessionRepository.revokeFamily`) and
`IAM_AUTH_SESSION_REUSE_DETECTED` is published — see "Events Published"
below.

## Permissions

None. Every route here either has no caller yet (`login`, `refresh`) or
only ever acts on the caller's own identity (`logout`, `me`,
`change-password`) — there is nothing here to gate by permission the way
`asset:archive` gates archiving someone else's asset.

## Policies and Access Scope

None — see above. Ownership is implicit: every mutating action targets the
authenticated caller and nothing else.

## Events Published

| Constant | Value | Published when |
|---|---|---|
| `AuthEvents.LOGIN_SUCCEEDED` | `IAM_AUTH_LOGIN_SUCCEEDED` | A login succeeds. |
| `AuthEvents.LOGIN_FAILED` | `IAM_AUTH_LOGIN_FAILED` | Unknown email, wrong password, or a locked account (reason carried in `metadata.reason`; never disclosed to the caller). |
| `AuthEvents.REFRESHED` | `IAM_AUTH_REFRESHED` | A refresh token is successfully rotated. |
| `AuthEvents.LOGGED_OUT` | `IAM_AUTH_LOGGED_OUT` | A session is revoked via `/logout`. |
| `AuthEvents.SESSION_REUSE_DETECTED` | `IAM_AUTH_SESSION_REUSE_DETECTED` | A retired refresh token is presented again; the whole family is revoked. |
| `AuthEvents.SESSION_REVOCATION_FAILED` | `IAM_AUTH_SESSION_REVOCATION_FAILED` | A password change succeeded but the follow-up revocation of the user's other sessions failed. Not caller-facing — the caller's password did change — this is an operator signal that a security control did not run. |

(`UserEvents.PASSWORD_CHANGED`, published by the users module's own
`changePassword` use case on the same success path, belongs to that
module's README, not this one — this module calls it, it does not own it.)

## Events Handled

None from other modules. `handlers/authHandlers.js` only subscribes to this
module's own six events, above.

## Audit Logs Produced

Every one of the six events above produces an audit record
(`entityType: "Auth"`) via `makeAuditHandler` (§16.3 — audit records come
from event handlers, never from controllers or repositories directly).
`SESSION_REUSE_DETECTED` and `SESSION_REVOCATION_FAILED` additionally log a
warning through the structured logger, since both are auth anomalies that
want a human alerted, not only recorded.

Every audit record's `entityId` identifies the targeted account
(`entity.userId`, resolved via `makeAuditHandler({ idField: "userId" })` in
`handlers/authHandlers.js`) — including `LOGIN_FAILED`, so an operator
investigating a brute-force run can tell which account was targeted, not
just which IP made the attempt. The one exception: login's unknown-email
branch has no real account to name, so its audit record's `entityId` is
the submitted email instead (already recorded in `metadata`, so this is not
a new disclosure) — never a fabricated `userId` for an account that does
not exist.

Every audit record also carries `ipAddress`/`userAgent` (§16.2 —
`makeAuditHandler` reads both off `payload.metadata`). `LOGGED_OUT` used to
publish neither (the controller never forwarded them at all), and
`REFRESHED`/`SESSION_REUSE_DETECTED` carried `ipAddress` but not
`userAgent`, even though the controller already had it — both closed as a
Minor review fix by forwarding both fields the same way `login` always
has. `SESSION_REVOCATION_FAILED` used to publish no `metadata` at all;
`change-password`'s controller now forwards `ipAddress`/`userAgent` into
`use-cases/changePassword.js` the same way every other auth controller
does.

## Dependencies

- `authServices` (`use-cases/`, Task 6/7) — a module-level singleton; this
  module's controllers call it directly rather than having it injected.
  `authServices.changePassword` (Task 7) itself depends on
  `userServices.changePassword` (users module) and
  `sessionRepository.revokeAllForUser` (sessions module) — those two are
  wired into the use case, not into the controller (§10.1).
- From the project's module dependency bag (`src/app.js`):
  `makeControllerCallback`, `authenticate`, `eventsHandler`. There is no
  `authorize` dependency — nothing here needs one (see "Permissions").

## Testing Notes

- `tests/iamAuthRoutes.test.js` (this repo, not the generated project)
  drives the real router with `express` + `supertest` and stub controllers,
  and asserts exactly the property this module exists for: `login` and
  `refresh` are reachable with no token, `logout`/`me`/`change-password` are
  not, and an anonymous request's actor snapshot is `null` — a credential
  never reaches it.
- `tests/iamLoginRateLimit.test.js` exercises the rate limiter directly:
  the fine `(ip, email)` ceiling and the coarse per-IP ceiling each refuse
  once crossed (with the standard §17.2/§14.2 envelope asserted on BOTH
  paths, not only the fine one) and admit again once the window elapses; a
  dedicated test reproduces the key-varying-flood-from-one-IP bypass end to
  end and asserts the victim's existing block survives it; a non-throttled
  entry can be evicted under capacity pressure to keep the tracked-key map
  bounded, while an already-throttled, still-live entry is never sacrificed
  to make room; an expired-but-throttled entry IS reclaimed to make room
  (the map self-heals once junk ages out); and a coarse-refused request
  never creates or charges a fine-grained entry. Two dedicated tests cover
  the Critical 2 fix directly: a saturated FINE map falls through and
  admits (bounded only by the coarse counter, which still applies
  independently), while a saturated COARSE map keeps failing closed. Three
  more tests cover Important 1 (`recordSuccess` credits back exactly one
  request, not a full reset, and one valid login no longer buys unlimited
  guesses against other accounts), two cover Important 2 (two IPv6
  addresses in the same /64 share one budget; an IPv4-mapped address
  normalizes to the same key as its plain IPv4 form), one covers Important
  3 (an oversized email collides onto the same clamped key rather than
  being stored raw), and one confirms the old `req.recordLoginSuccess`
  attachment is gone (`recordSuccess` is now called directly, never read
  off `req`).
- `express` and `supertest` are `devDependencies` of the generator itself
  purely so those two tests can run for real; the generator never requires
  either at runtime, and neither is a dependency of a generated project
  beyond what it already had.
- `tests/iamAuthChangePassword.test.js` covers `use-cases/changePassword.js`
  (password write then revocation, in that order; a password-write failure
  never attempts revocation; a revocation failure is logged, published, and
  reported back as `sessionsRevoked: false` rather than a 500) and the
  controller (thin mapping only, no repository access).
- `tests/iamUsersChangePassword.test.js` covers the users module's
  `changePassword.js` looking the account up by `actor.userId`, not
  `actor.email`.
- `tests/iamActorSnapshotTokenRoundTrip.test.js` and
  `tests/iamAuthUseCases.test.js` cover the full actor snapshot riding on
  the access token — including a `date`-typed declared field surviving a
  sign → verify → `authenticate` → `makeActorSnapshot` round trip as a
  `Date`, not the ISO string a JWT actually carries.
- `tests/iamAuthUseCases.test.js` and `tests/iamAuthChangePassword.test.js`
  also cover every auth event's `entity` payload identifying the targeted
  account (`entity.userId`), and `tests/iamAuthAuditTrail.test.js` covers
  `makeAuditHandler` actually resolving `entityId` from it once
  `handlers/authHandlers.js`'s explicit `idField: "userId"` is wired in —
  both ends of the audit-trail fix above.
- `tests/iamAuthUseCases.test.js` covers `logout.js` refusing to revoke a
  session that does not belong to the acting user, while leaving the
  no-actor path unaffected.
- `tests/iamAuthAuditTrail.test.js` also loads the REAL `events/index.js`
  (via the same `vm` technique it already uses for `authHandlers.js`,
  through the real `core/events/eventEnvelope`) and asserts its `AuthEvents`
  key set and values match what every use case and test in this suite
  assumes — a key rename in the real file used to break every use case
  publishing under that key, silently, with the whole suite still green,
  since every other test only ever mirrored the keys as literals.
- `tests/iamAuthUseCases.test.js` covers `login`/`refreshSession` stripping
  `_id`/`__v` from the returned `user`, not just `passwordHash` (the raw
  `.lean()` read `findForAuthentication` uses has no projection at all, and
  `findById`'s own projection only ever excluded `passwordHash`), and
  `REFRESHED`/`SESSION_REUSE_DETECTED`/`LOGGED_OUT` carrying both
  `ipAddress` and `userAgent` in `metadata`, not just `ipAddress`.
  `tests/iamAuthChangePassword.test.js` covers the same for
  `SESSION_REVOCATION_FAILED`, plus the controller actually forwarding both
  fields through in the first place — none of the four did before this
  pass.
- `tests/iamAuthSwagger.test.js` covers `docs/auth.swagger.js`: all five
  routes documented, a domain-specific tag, the anonymous/bearer split,
  the rate limiter's `429` and change-password's partial-success shape,
  that `passwordHash`/`refreshTokenHash` are never documented as schema
  properties, and — per the review's mutation-testability finding — that no
  auth path's `$ref` targets the generated `User` schema (only that exact
  regression, swapping `AuthenticatedUser` back for `User`, is what slipped
  past the earlier, weaker text-only check).
- `tests/iamAuthControllersMisc.test.js` covers controller-shape details
  that don't fit alongside the use-case tests: `logout` and `me`'s dead
  `clearedCookie`/try-catch removal, and — Critical 1 / Important 1 — that
  `login` calls its INJECTED `recordSuccess` dependency (with the
  `httpRequest` object itself) once `authServices.login` actually succeeds,
  never when it throws, and tolerates that dependency being absent. This
  file is outside this task's originally-scoped list but was updated
  anyway: its previous version hand-attached `recordLoginSuccess` directly
  onto a fake `httpRequest`, bypassing `makeControllerCallback` entirely, so
  it kept passing against the exact broken mechanism Critical 1 removed —
  leaving it unchanged would have made the suite green while asserting a
  contract the code no longer has.
- `tests/iamAuthRoutes.test.js` also carries two tests that exercise the
  real production wiring end to end, closing the "the limiter can be
  unmounted with the whole suite green" gap (Important 4): one fires past
  the ceiling at the REAL router (not a stub) and asserts a 429 with the
  standard envelope; the other builds the REAL login controller (with a
  fake `authServices`, since a real DB round trip is out of scope for a
  route test) wired to the REAL `rateLimit.js` middleware through the REAL
  `makeControllerCallback`, and asserts a successful login credits the
  caller's own counters — this second test is the one that must fail
  before the Critical 1 fix and pass after it; both directions were
  verified by hand (see the login rate-limit regression tests).

## Known Constraints

- No spec, so no generated drift checking from `kimepop doctor`.
- The in-memory rate limiter does not coordinate across processes, and does
  not stop a guessing run for one email distributed across many source
  IPs — see "Login rate limiting" above.
- **Once a map saturates, the failure mode is bounded but not free.** The
  fine map falls through and admits an untracked request rather than
  denying service to everyone (see "Login rate limiting" above) — the cost
  of saturating it (55,000 requests at production defaults) buys an
  attacker the loss of (ip, email) refinement, not a bypass of the coarse
  ceiling. The coarse map still fails closed once genuinely saturated
  (505,000 requests at production defaults) — a caller with a not-yet-
  tracked IP is refused until entries age out. Read plainly: **once the
  coarse map saturates, the failure is no longer "the attacker gets
  through," it is "a caller with a fresh IP does not get in until the
  window clears."** That is a real cost worth planning for (raise
  `maxTrackedKeys`, or move to a shared store — see the Redis/gateway
  advice above) — it is not disclosed here as a hypothetical.
- The IPv6 /64 normalization and the CGNAT-sharing limitation above compose:
  normalization stops one host from minting free identities within its own
  /64, but cannot distinguish that from a real NAT64/CGNAT gateway serving
  many genuine users behind one prefix.
- The access token's size now depends on what a project declares in
  `kimepop.config.js` (every declared actor field rides on it — see
  `core/iam/tokens.js`). `signAccessToken` refuses to mint anything over
  the 8192-character ceiling `verifyAccessToken` enforces, naming the
  largest claim, but a project declaring many or large fields should still
  keep that in mind.
