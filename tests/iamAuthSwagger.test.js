const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

/**
 * Review finding (Important 2): the auth module shipped no Swagger/OpenAPI
 * documentation at all, so /docs and /docs.json silently omitted all five
 * routes — including the two anonymous ones (login, refresh), which are
 * exactly what an external consumer most needs documented.
 *
 * `docs/auth.swagger.js` is a documentation-only file: its only executable
 * content is `module.exports = {}`, and its real payload is the `@swagger`
 * JSDoc comments that `swagger-jsdoc` parses out of the raw source once
 * this file is copied into a generated project and picked up by
 * `swagger.config.js`'s `**\/*.swagger.js` glob. These tests check the
 * source text directly rather than trying to load `swagger-jsdoc` here
 * (a dependency of a generated project, not of this generator). The
 * end-to-end check that a real generated project's `/docs.json` actually
 * contains these five paths — the only way to catch a YAML mistake this
 * text-level check cannot — is done separately against a scratch project
 * (see the Task 7 fix-pass report), not in this repo's own `npm test`.
 */

const SWAGGER_FILE = path.join(
  __dirname,
  "..",
  "templates",
  "presets",
  "iam",
  "auth",
  "docs",
  "auth.swagger.js"
);
const DOCS_INDEX_FILE = path.join(
  __dirname,
  "..",
  "templates",
  "presets",
  "iam",
  "auth",
  "docs",
  "index.js"
);

const source = fs.readFileSync(SWAGGER_FILE, "utf8");

test("auth.swagger.js documents all five routes", () => {
  for (const p of [
    "/api/v1/auth/login:",
    "/api/v1/auth/refresh:",
    "/api/v1/auth/logout:",
    "/api/v1/auth/me:",
    "/api/v1/auth/change-password:",
  ]) {
    assert.ok(source.includes(p), `missing path: ${p}`);
  }
});

test("auth.swagger.js uses a domain-specific tag, per §22.2 — never a vague one", () => {
  assert.ok(source.includes("Identity and Access - Authentication"));
  assert.ok(!/tags:\s*\[\s*(Entity|General)\s*\]/i.test(source));
});

test("auth.swagger.js never documents a password hash or refresh-token hash as a schema property", () => {
  // The module's own explanatory header comment names `passwordHash` in
  // prose (explaining exactly why it must never appear as a documented
  // field) — checked here as a YAML property key (`passwordHash:`), not as
  // a bare word, so that explanation does not make this test unwritable.
  assert.ok(!/passwordHash:/.test(source), "passwordHash must never be a documented property");
  assert.ok(!/refreshTokenHash:/.test(source), "refreshTokenHash must never be a documented property");
});

/**
 * Minor review finding: the check above proves `passwordHash` never
 * appears as a literal YAML key in this file, but it says nothing about
 * *which schema* `data.user` actually resolves to. A prior review pass
 * demonstrated that swapping the real
 * `$ref: '#/components/schemas/AuthenticatedUser'` for
 * `$ref: '#/components/schemas/User'` — the generated schema that DOES
 * document `passwordHash` (see this file's own module doc comment for why:
 * `generators/swagger.js` reads a spec-driven module's full field list
 * rather than excluding fields no real projection ever returns) — left
 * every one of this file's 7 tests green. That swap is exactly the
 * regression this file's header claims to prevent, so it must be asserted
 * against directly: no auth path may reference the generated `User`
 * schema, full stop.
 *
 * Scoped to the actual `@swagger` JSDoc blocks swagger-jsdoc parses, not
 * the whole file — the module doc comment above intentionally names
 * `$ref: '#/components/schemas/User'` in PROSE to explain this very
 * deviation, and that mention must not make this test unwritable either.
 */
test("no auth path's $ref targets the generated User schema — only the hand-written AuthenticatedUser", () => {
  const swaggerBlocks = source.match(/\/\*\*\s*\n\s*\*\s*@swagger[\s\S]*?\*\//g);
  assert.ok(swaggerBlocks && swaggerBlocks.length >= 5, "expected at least 5 @swagger blocks, one per route");

  const functionalSource = swaggerBlocks.join("\n");

  // A word-boundary check, not a bare substring test: "AuthenticatedUser"
  // itself ends in "User" and must not false-positive this assertion.
  assert.doesNotMatch(
    functionalSource,
    /#\/components\/schemas\/User\b/,
    "no @swagger block may reference #/components/schemas/User — that schema documents passwordHash"
  );

  // And the positive half: AuthenticatedUser must actually be the schema in
  // use, so this test cannot pass merely because neither ref appears.
  assert.match(functionalSource, /#\/components\/schemas\/AuthenticatedUser\b/);
});

test("auth.swagger.js documents the rate limiter's 429 and change-password's partial-success shape", () => {
  assert.match(source, /429:/);
  assert.match(source, /TooManyRequests/);
  assert.match(source, /sessionsRevoked/);
});

// Minor review fix: "every session ... has been signed out" overstated what
// change-password's revocation does. The OpenAPI description must not
// repeat that overstatement — it must say the caller's own access token is
// not revoked and stays live for its real TTL.
test("change-password's description documents that the caller's own access token is NOT revoked and names its residual TTL", () => {
  const changePasswordBlock = source.slice(source.indexOf("/api/v1/auth/change-password:"));

  assert.match(changePasswordBlock, /access token/i);
  assert.match(changePasswordBlock, /not|no revocation|cannot be revoked/i);
  assert.match(changePasswordBlock, /15 minutes/);
  assert.doesNotMatch(
    changePasswordBlock,
    /including this one.{0,40}(signed out|ended|revoked)/is,
    "must not claim the caller's own current session/token was also signed out"
  );
});

test("login and refresh are documented as anonymous (security: []); logout, me and change-password require bearerAuth", () => {
  const loginBlock = source.slice(source.indexOf("/api/v1/auth/login:"), source.indexOf("/api/v1/auth/refresh:"));
  const refreshBlock = source.slice(
    source.indexOf("/api/v1/auth/refresh:"),
    source.indexOf("/api/v1/auth/logout:")
  );
  const logoutBlock = source.slice(source.indexOf("/api/v1/auth/logout:"), source.indexOf("/api/v1/auth/me:"));
  const meBlock = source.slice(
    source.indexOf("/api/v1/auth/me:"),
    source.indexOf("/api/v1/auth/change-password:")
  );
  const changePasswordBlock = source.slice(source.indexOf("/api/v1/auth/change-password:"));

  assert.match(loginBlock, /security:\s*\[\]/);
  assert.match(refreshBlock, /security:\s*\[\]/);
  assert.match(logoutBlock, /bearerAuth/);
  assert.match(meBlock, /bearerAuth/);
  assert.match(changePasswordBlock, /bearerAuth/);
});

test("no template tag reaches this authored preset file (renderDirectory runs it through EJS with empty data)", () => {
  assert.ok(!source.includes("<%"), "a <% here would be swallowed by EJS at generation time");
});

test("docs/index.js re-exports the swagger file, completing §22.1's docs/<entity>.swagger.js + docs/index.js shape", () => {
  const indexSource = fs.readFileSync(DOCS_INDEX_FILE, "utf8");
  assert.ok(!indexSource.includes("<%"));
  assert.match(indexSource, /require\(["']\.\/auth\.swagger["']\)/);
});
