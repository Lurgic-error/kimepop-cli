const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {
  loadProjectConfig,
  normalizeActorConfig,
  CORE_ACTOR_FIELDS,
  CORE_ACTOR_FIELD_DEFS,
  ConfigError,
} = require("../utils/projectConfig");
const { RESERVED_CLAIMS } = require("../templates/core/iam/reservedClaims");

test("an absent config is valid and declares no actor fields", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-cfg-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const config = loadProjectConfig(dir);
  assert.equal(config.configPath, null);
  assert.deepEqual(config.actor, []);
});

test("declared actor fields are normalised", () => {
  const fields = normalizeActorConfig({
    employeeId: { type: "string", index: true, example: "EMP-4417" },
    designation: "string",
    startedOn: { type: "date" },
  });

  assert.deepEqual(
    fields.map((f) => f.name),
    ["employeeId", "designation", "startedOn"]
  );
  assert.equal(fields[0].mongooseType, "String");
  assert.equal(fields[0].index, true);
  assert.equal(fields[0].example, "EMP-4417");
  assert.equal(fields[1].index, false, "index defaults to false");
  assert.equal(fields[2].mongooseType, "Date");
});

test("CORE_ACTOR_FIELDS is derived from CORE_ACTOR_FIELD_DEFS, not redeclared", () => {
  assert.ok(Object.isFrozen(CORE_ACTOR_FIELD_DEFS), "CORE_ACTOR_FIELD_DEFS must be frozen");
  assert.ok(Object.isFrozen(CORE_ACTOR_FIELDS), "CORE_ACTOR_FIELDS must be frozen");
  assert.deepEqual(
    CORE_ACTOR_FIELDS,
    CORE_ACTOR_FIELD_DEFS.map((f) => f.name),
    "CORE_ACTOR_FIELDS must be the names of CORE_ACTOR_FIELD_DEFS, in order"
  );
  assert.deepEqual(Array.from(CORE_ACTOR_FIELDS), ["userId", "fullName", "email"]);

  // Every core field carries what both generators need: an OpenAPI type and
  // an example (email is documented via `format` instead of an example).
  for (const field of CORE_ACTOR_FIELD_DEFS) {
    assert.equal(typeof field.name, "string");
    assert.equal(typeof field.openapiType, "string");
    assert.ok(
      field.example !== undefined || field.format !== undefined,
      `${field.name} must carry an example or a format`
    );
  }
});

test("core actor fields cannot be redeclared", () => {
  for (const name of CORE_ACTOR_FIELDS) {
    assert.throws(
      () => normalizeActorConfig({ [name]: "string" }),
      /provided by core/,
      name
    );
  }
});

test("an unknown type or a bad field name is rejected", () => {
  assert.throws(() => normalizeActorConfig({ office: "wizard" }), /unknown type/);
  assert.throws(() => normalizeActorConfig({ "bad name": "string" }), /camelCase/);
  assert.throws(() => normalizeActorConfig({ Office: "string" }), /camelCase/);
});

// Fix 1a (Task 7 review): a declared actor field sharing a name with a
// reserved JWT claim would otherwise pass normalizeActorConfig's camelCase
// check (sub/jti/iss/aud all match /^[a-z][A-Za-z0-9]*$/) and only blow up
// later, inside signAccessToken, on the very first login — a TypeError
// wrapped by handleServiceError into a generic 500 with the real cause
// buried. Catching it here, at config-parse time, is what lets
// `kimepop doctor` surface it instead.
test("a declared actor field colliding with a reserved JWT claim is rejected", () => {
  assert.ok(RESERVED_CLAIMS.length > 0, "sanity: the shared list is not empty");
  for (const claim of RESERVED_CLAIMS) {
    assert.throws(
      () => normalizeActorConfig({ [claim]: "string" }),
      /reserved JWT claim/,
      claim
    );
  }
});

// Minor review fix: "permissions" is not a registered JWT claim, but
// signAccessToken's own signature — `({ userId, permissions = [], ...rest
// }, ...)` — silently splits an actor field of that exact name off the
// snapshot before minting, and both login.js/refreshSession.js's
// `{ ...makeActorSnapshot(user), permissions }` call sites and
// authenticate.js.ejs's toUser then overwrite it with the resolved
// permission ARRAY. A declared actor field named "permissions" would never
// reach the token, and the permission array would silently land in what is
// supposed to be a String-typed actor snapshot field. Asserted directly
// against RESERVED_CLAIMS (not only through the generic loop above), so
// reverting just the array entry — without touching the generic loop test
// — is still caught.
test('"permissions" collides with signAccessToken\'s own parameter name and is rejected as a reserved claim', () => {
  assert.ok(
    RESERVED_CLAIMS.includes("permissions"),
    'RESERVED_CLAIMS must list "permissions" explicitly'
  );
  assert.throws(
    () => normalizeActorConfig({ permissions: "string" }),
    /reserved JWT claim/
  );
});

test("an actor field name that merely contains a reserved claim as a substring is fine", () => {
  // Guards against an overly broad check (e.g. a naive .includes() scan on
  // the whole config) rejecting legitimate names like "issuedBy" or
  // "subDivision" that are not themselves reserved claims.
  const fields = normalizeActorConfig({ subDivision: "string", issuedBy: "string" });
  assert.deepEqual(fields.map((f) => f.name).sort(), ["issuedBy", "subDivision"]);
});

test("a config file on disk is loaded and normalised", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-cfg-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  fs.writeFileSync(
    path.join(dir, "kimepop.config.js"),
    'module.exports = { actor: { office: { type: "string", index: true } } };\n'
  );

  const config = loadProjectConfig(dir);
  assert.match(config.configPath, /kimepop\.config\.js$/);
  assert.equal(config.actor.length, 1);
  assert.equal(config.actor[0].name, "office");
  assert.equal(config.actor[0].index, true);
});

test("malformed actor field values are rejected", () => {
  // Number instead of string or object
  assert.throws(
    () => normalizeActorConfig({ office: 42 }),
    /Actor field "office" must be a string or object/,
    "number"
  );

  // null value
  assert.throws(
    () => normalizeActorConfig({ office: null }),
    /Actor field "office" must be a string or object/,
    "null"
  );

  // Boolean value
  assert.throws(
    () => normalizeActorConfig({ office: true }),
    /Actor field "office" must be a string or object/,
    "boolean"
  );

  // Array value
  assert.throws(
    () => normalizeActorConfig({ office: ["string"] }),
    /Actor field "office" must be a string or object/,
    "array"
  );
});

test("a config file with syntax error produces ConfigError", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-cfg-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  fs.writeFileSync(
    path.join(dir, "kimepop.config.js"),
    "module.exports = { actor: { }"
  );

  assert.throws(
    () => loadProjectConfig(dir),
    ConfigError,
    "syntax error wrapped in ConfigError"
  );
});

test("a config that does not export an object produces ConfigError", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-cfg-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  fs.writeFileSync(
    path.join(dir, "kimepop.config.js"),
    'module.exports = "not an object";\n'
  );

  assert.throws(
    () => loadProjectConfig(dir),
    ConfigError,
    "non-object export wrapped in ConfigError"
  );
});

test("a config error names the file so the user can find it", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-cfg-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  fs.writeFileSync(
    path.join(dir, "kimepop.config.js"),
    "module.exports = null;\n"
  );

  assert.throws(
    () => loadProjectConfig(dir),
    (err) => {
      return (
        err instanceof ConfigError &&
        err.message.includes("kimepop.config.js") &&
        err.message.includes("must be an object")
      );
    },
    "ConfigError message identifies the config file and the problem"
  );
});
