const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");

const { normalizeSpec, parseFieldsFlag } = require("../utils/spec");
const { withPaths } = require("../utils/modulePaths");
const { generateSchema } = require("../generators/schema");
const { generateFieldRules } = require("../generators/fieldRules");
const { generateValidators } = require("../generators/validators");
const { generateEvents } = require("../generators/events");
const { generateSwagger } = require("../generators/swagger");
const { generateApiDoc } = require("../generators/docs");
const { useCaseList, generateUseCaseIndex } = require("../generators/useCases");
const {
  controllerList,
  generateControllerIndex,
} = require("../generators/controllers");
const {
  generateEntityTest,
  generateValidatorTest,
  generateRoutesTest,
  generateEventsTest,
  generateReferencesTest,
} = require("../generators/tests");

const SPEC = withPaths(
  normalizeSpec({
    name: "asset",
    domain: "assetManagement",
    fields: parseFieldsFlag(
      "name:string!,category:enum(ICT,Furniture)!,acquiredOn:date!,value:number,custodianEmail:email"
    ),
    statuses: ["draft", "active", "disposed", "archived"],
    transitions: {
      draft: ["active", "archived"],
      active: ["disposed", "archived"],
      disposed: ["archived"],
      archived: ["active"],
    },
  })
);

/** Loads generated source with its requires stubbed, to prove it parses and runs. */
function loadGenerated(source, stubs = {}) {
  const module = { exports: {} };
  const context = {
    module,
    exports: module.exports,
    require: (id) => {
      if (stubs[id]) return stubs[id];
      for (const [key, value] of Object.entries(stubs)) {
        if (id.endsWith(key)) return value;
      }
      throw new Error(`unstubbed require: ${id}`);
    },
    console, structuredClone,
  };
  vm.runInNewContext(source, context);
  return module.exports;
}

const EVERY_GENERATOR = [
  ["schema", generateSchema],
  ["fieldRules", generateFieldRules],
  ["validators", generateValidators],
  ["events", generateEvents],
  ["swagger", generateSwagger],
  ["apiDoc", generateApiDoc],
  ["useCaseIndex", generateUseCaseIndex],
  ["controllerIndex", generateControllerIndex],
  ["entityTest", generateEntityTest],
  ["validatorTest", generateValidatorTest],
  ["routesTest", generateRoutesTest],
  ["eventsTest", generateEventsTest],
  ["referencesTest", generateReferencesTest],
];

test("every generator is deterministic", () => {
  for (const [name, generator] of EVERY_GENERATOR) {
    assert.equal(generator(SPEC), generator(SPEC), `${name} is not deterministic`);
  }
});

test("every generated JavaScript file is syntactically valid", () => {
  const sources = [
    ...EVERY_GENERATOR.filter(([name]) => name !== "apiDoc").map(([name, g]) => [
      name,
      g(SPEC),
    ]),
    ...useCaseList(SPEC).map((u) => [u.file, u.source]),
    ...controllerList(SPEC).map((c) => [c.file, c.source]),
  ];

  for (const [name, source] of sources) {
    assert.doesNotThrow(() => new vm.Script(source), `${name} does not parse`);
  }
});

test("generated field rules enforce the spec", () => {
  class ValidationError extends Error {}
  const { assetFieldRules } = loadGenerated(generateFieldRules(SPEC), {
    "builders/errors": { ValidationError },
  });

  const valid = {
    name: "Laptop",
    category: "ICT",
    acquiredOn: "2026-01-01",
    value: 10,
    custodianEmail: "a@b.co",
  };

  assert.doesNotThrow(() => assetFieldRules(valid));
  assert.throws(() => assetFieldRules({ ...valid, name: undefined }), /name is required/);
  assert.throws(() => assetFieldRules({ ...valid, category: "Spaceship" }), /must be one of/);
  assert.throws(() => assetFieldRules({ ...valid, value: "free" }), /must be a number/);
  assert.throws(() => assetFieldRules({ ...valid, custodianEmail: "nope" }), /valid email/);
  // Optional fields may be absent.
  assert.doesNotThrow(() => assetFieldRules({ ...valid, value: undefined }));
});

test("generated validators cap pagination and whitelist sorting", () => {
  class ValidationError extends Error {}
  const validators = loadGenerated(generateValidators(SPEC), {
    "builders/errors": { ValidationError },
  });

  assert.equal(validators.validateListAssets({ limit: "5000" }).limit, 100);
  assert.equal(validators.validateListAssets({ page: "-2" }).page, 1);
  assert.throws(
    () => validators.validateListAssets({ sort: "-__proto__" }),
    /Cannot sort by/
  );
  assert.throws(() => validators.validateArchiveAsset({ assetId: "a" }), /reason/i);

  // §13 — the request layer must not let a client set framework-owned state.
  const created = validators.validateCreateAsset({
    name: "L",
    category: "ICT",
    acquiredOn: "2026-01-01",
    isArchived: true,
    version: 99,
  });
  assert.ok(!("isArchived" in created));
  assert.ok(!("version" in created));
});

test("event names follow <DOMAIN>_<ENTITY>_<ACTION>", () => {
  const { AssetEvents } = loadGenerated(generateEvents(SPEC));
  assert.equal(AssetEvents.CREATED, "ASSET_MANAGEMENT_ASSET_CREATED");
  assert.equal(AssetEvents.BULK_ARCHIVED, "ASSET_MANAGEMENT_ASSET_BULK_ARCHIVED");
  for (const name of Object.values(AssetEvents)) {
    assert.match(name, /^[A-Z][A-Z0-9_]*$/, name);
  }
});

test("the domain segment is not repeated when it equals the entity", () => {
  const spec = normalizeSpec({ name: "asset", domain: "asset", fields: {} });
  const { AssetEvents } = loadGenerated(generateEvents(spec));
  assert.equal(AssetEvents.CREATED, "ASSET_CREATED");
});

test("the OpenAPI document covers every route and has no dangling refs", () => {
  const source = generateSwagger(SPEC);
  const paths = [
    "/api/v1/assets:",
    "/api/v1/assets/{assetId}:",
    "/api/v1/assets/{assetId}/archive:",
    "/api/v1/assets/{assetId}/restore:",
    "/api/v1/assets/{assetId}/status:",
    "/api/v1/assets/bulk:",
    "/api/v1/assets/bulk/archive:",
    "/api/v1/assets/bulk/restore:",
    // The built-in lookup (design §2) is documented like every other route.
    "/api/v1/assets/lookup:",
  ];
  for (const p of paths) assert.ok(source.includes(p), `missing path ${p}`);

  // Locally-defined schemas plus the ones the project template provides.
  const provided = new Set([
    "Asset",
    "CreateAssetRequest",
    "UpdateAssetRequest",
    "ArchiveAssetRequest",
    "DeleteAssetRequest",
    "ChangeAssetStatusRequest",
    // Per module, not shared: swagger-jsdoc merges every module's components
    // into one document, so one LookupItem key would overwrite another's.
    "AssetLookupItem",
    "ResponseEnvelope",
    "ErrorEnvelope",
    "PaginationMeta",
    "ActorSnapshot",
    "Attachment",
  ]);
  const refs = [...source.matchAll(/#\/components\/schemas\/(\w+)/g)].map((m) => m[1]);
  for (const ref of new Set(refs)) {
    assert.ok(provided.has(ref), `dangling schema ref: ${ref}`);
  }
});

test("the request schema matches the validator's required fields (§22.5)", () => {
  const source = generateSwagger(SPEC);
  const required = SPEC.fields.filter((f) => f.required).map((f) => f.name);
  const match = source.match(/"required":\s*\[([^\]]*)\]/);
  assert.ok(match, "CreateAssetRequest declares no required list");
  for (const field of required) {
    assert.ok(match[1].includes(`"${field}"`), `${field} missing from OpenAPI required`);
  }
});

// §22.5 — validateDelete<S> refuses a call without a reason, so the document
// has to ask for one, the same way the archive route does.
test("the single-record delete documents the reason its validator requires", () => {
  const source = generateSwagger(SPEC);
  const start = source.indexOf("operationId: deleteAsset\n");
  assert.ok(start !== -1, "no deleteAsset operation");
  const operation = source.slice(start, source.indexOf("responses:", start));

  assert.match(
    operation,
    /requestBody:\n \*\s+required: true\n \*\s+content:\n \*\s+application\/json:\n \*\s+schema: \{ \$ref: '#\/components\/schemas\/DeleteAssetRequest' \}/
  );

  const schema = source.match(/"DeleteAssetRequest": (\{[\s\S]*?\n \* {7}\})/);
  assert.ok(schema, "DeleteAssetRequest is not defined");
  const { type, required, properties } = JSON.parse(schema[1].replace(/^ \* ?/gm, ""));
  assert.equal(type, "object");
  assert.deepEqual(required, ["reason"]);
  assert.equal(properties.reason.type, "string");
});

test("a spec without the delete action defines no delete request schema", () => {
  const noDelete = withPaths(
    normalizeSpec({
      name: "report",
      fields: { title: "string" },
      actions: ["find", "list", "create", "archive"],
    })
  );
  const source = generateSwagger(noDelete);
  assert.ok(source.includes("ArchiveReportRequest"));
  assert.ok(!source.includes("DeleteReportRequest"));
});

test("the API reference says the single-record delete needs a reason", () => {
  const doc = generateApiDoc(SPEC);
  const row = doc.split("\n").find((line) => /^\| `?DELETE`? \| `\/api\/v1\/assets\/\{assetId\}` /.test(line));
  assert.ok(row, "no DELETE /api/v1/assets/{assetId} row");
  assert.match(row, /reason required/);
  assert.match(row, /§15\.5/);
});

test("core paths follow the module's nesting depth", () => {
  const nested = withPaths(SPEC, 1);
  assert.match(generateSchema(SPEC), /"\.\.\/\.\.\/\.\.\/core\/schemas"/);
  assert.match(generateSchema(nested), /"\.\.\/\.\.\/\.\.\/\.\.\/core\/schemas"/);
  assert.match(generateRoutesTest(SPEC), /"\.\.\/\.\.\/\.\.\/\.\.\/core"/);
});

test("only the declared actions are generated", () => {
  const readOnly = withPaths(
    normalizeSpec({ name: "report", fields: { title: "string" }, actions: ["find", "list"] })
  );

  assert.deepEqual(
    useCaseList(readOnly).map((u) => u.file),
    ["findReport.js", "listReports.js"]
  );
  assert.deepEqual(
    controllerList(readOnly).map((c) => c.file),
    ["findReport.js", "listReports.js"]
  );

  const source = generateSwagger(readOnly);
  assert.ok(!source.includes("/archive:"), "read-only spec should document no archive route");
  assert.ok(!source.includes("delete:"), "read-only spec should document no delete route");
  assert.deepEqual(Object.keys(readOnly.permissions), ["read"]);
});

test("the API reference lists the transition table", () => {
  const doc = generateApiDoc(SPEC);
  assert.match(doc, /\| `draft` \| `active`, `archived` \|/);
  assert.match(doc, /\| `disposed` \| `archived` \|/);
  assert.match(doc, /GET \| `\/api\/v1\/assets`/);
});

test("internal fields are not settable through a request", () => {
  class ValidationError extends Error {}
  const spec = withPaths(
    normalizeSpec({
      name: "user",
      fields: {
        email: { type: "email", required: true },
        passwordHash: { type: "string", required: true, internal: true },
      },
    })
  );

  const module = { exports: {} };
  const context = {
    module,
    exports: module.exports,
    require: () => ({ ValidationError }),
    console,
  };
  vm.runInNewContext(generateValidators(spec), context);
  const validators = module.exports;

  const created = validators.validateCreateUser({
    email: "a@b.co",
    passwordHash: "injected-by-client",
  });
  assert.ok(!("passwordHash" in created), "a client must not be able to set it");
  assert.equal(created.email, "a@b.co");

  // And it must not be demanded of the client either.
  assert.doesNotThrow(() => validators.validateCreateUser({ email: "a@b.co" }));
});

test("internal fields are absent from request schemas but present on the read model", () => {
  const spec = withPaths(
    normalizeSpec({
      name: "user",
      fields: {
        email: { type: "email", required: true },
        passwordHash: { type: "string", required: true, internal: true },
      },
    })
  );
  const source = generateSwagger(spec);
  const doc = JSON.parse(source.match(/\{[\s\S]*?\n \* \}/)[0].replace(/^ \* ?/gm, ""));
  const schemas = doc.components.schemas;

  assert.ok("passwordHash" in schemas.User.properties, "readable on the entity");
  assert.ok(
    !("passwordHash" in schemas.CreateUserRequest.properties),
    "not settable on create"
  );
  assert.ok(
    !("passwordHash" in schemas.UpdateUserRequest.properties),
    "not settable on update"
  );
  assert.ok(!(schemas.CreateUserRequest.required || []).includes("passwordHash"));
});

test("internal fields are not sortable and not in the exported field list", () => {
  class ValidationError extends Error {}
  const spec = withPaths(
    normalizeSpec({
      name: "user",
      fields: {
        email: { type: "email", required: true },
        passwordHash: { type: "string", required: true, internal: true },
      },
    })
  );

  const module = { exports: {} };
  const context = {
    module,
    exports: module.exports,
    require: () => ({ ValidationError }),
    console,
  };
  vm.runInNewContext(generateValidators(spec), context);
  const validators = module.exports;

  // passwordHash should NOT be in SORTABLE — sorting by a secret is an ordering oracle
  assert.throws(
    () => validators.validateListUsers({ sort: "-passwordHash" }),
    /Cannot sort by/
  );

  // email (non-internal) should be sortable
  assert.doesNotThrow(() => validators.validateListUsers({ sort: "-email" }));

  // passwordHash should NOT be in userFields either
  assert.ok(
    !validators.userFields.includes("passwordHash"),
    "internal field should not be in userFields"
  );
  assert.ok(validators.userFields.includes("email"), "external field should be in userFields");
});

test("internal fields are not documented as list query filters (§22.5)", () => {
  const spec = withPaths(
    normalizeSpec({
      name: "user",
      fields: {
        email: { type: "email", required: true },
        passwordHash: { type: "string", required: true, internal: true },
      },
    })
  );
  const source = generateSwagger(spec);

  const pathIndex = source.indexOf("/api/v1/users:");
  assert.ok(pathIndex !== -1, "list path missing");
  const responsesIndex = source.indexOf("responses:", pathIndex);
  const parametersBlock = source.slice(pathIndex, responsesIndex);

  assert.ok(
    !parametersBlock.includes("name: passwordHash"),
    "an internal field must not be documented as a query filter"
  );
  assert.ok(
    parametersBlock.includes("name: email"),
    "a non-internal filterable field should still be documented as a query filter"
  );
});

test("validateList<Plural> supports an extraSortable escape hatch for internal fields", () => {
  class ValidationError extends Error {}
  const spec = withPaths(
    normalizeSpec({
      name: "user",
      fields: {
        email: { type: "email", required: true },
        lockedAt: { type: "date", internal: true },
      },
    })
  );
  const validators = loadGenerated(generateValidators(spec), {
    "builders/errors": { ValidationError },
  });

  // Single-argument behaviour is unchanged: the internal field stays unsortable.
  assert.throws(
    () => validators.validateListUsers({ sort: "-lockedAt" }),
    /Cannot sort by/
  );

  // The escape hatch is real: a caller can widen sorting per-call.
  assert.doesNotThrow(() =>
    validators.validateListUsers({ sort: "-lockedAt" }, { extraSortable: ["lockedAt"] })
  );

  // SORTABLE is exported so a wrapper can inspect what is already allowed.
  assert.ok(Array.isArray(validators.SORTABLE));
  assert.ok(!validators.SORTABLE.includes("lockedAt"));
  assert.ok(validators.SORTABLE.includes("email"));

  // A typo'd or unknown field passed as extraSortable is rejected, not silently accepted.
  assert.throws(
    () =>
      validators.validateListUsers({ sort: "-email" }, { extraSortable: ["notARealField"] }),
    /extraSortable/
  );
});

test("the extraSortable escape hatch is not blocked by a sensitive-looking field name", () => {
  // A field *name* is not a security boundary — only the `internal` flag is.
  // A project must be able to deliberately opt a sensitively-named internal
  // field (passwordHash, apiKey, etc.) into sorting via extraSortable; that
  // decision belongs to the project, not to a regex over field names here.
  class ValidationError extends Error {}
  const spec = withPaths(
    normalizeSpec({
      name: "user",
      fields: {
        email: { type: "email", required: true },
        passwordHash: { type: "string", internal: true },
      },
    })
  );
  const validators = loadGenerated(generateValidators(spec), {
    "builders/errors": { ValidationError },
  });

  // Default behaviour is unchanged: passwordHash stays out of SORTABLE.
  assert.throws(
    () => validators.validateListUsers({ sort: "-passwordHash" }),
    /Cannot sort by/
  );

  // But the escape hatch accepts it when a project deliberately opts in.
  assert.doesNotThrow(() =>
    validators.validateListUsers(
      { sort: "-passwordHash" },
      { extraSortable: ["passwordHash"] }
    )
  );
});

test("the derived validator test's own fixture only carries settable fields", () => {
  // generators/tests.js used to build VALID/COERCED from every spec field,
  // internal ones included. The generated Jest assertion
  // `validateCreateUser({ ...VALID })` toMatchObject(COERCED) then failed for
  // any spec with an internal field, because the validator correctly strips
  // it while COERCED still expected it present. Prove that end to end: run
  // the actual generated validators against the actual generated test
  // fixtures, the way the derived Jest test does.
  class ValidationError extends Error {}
  const spec = withPaths(
    normalizeSpec({
      name: "user",
      fields: {
        email: { type: "email", required: true },
        passwordHash: { type: "string", required: true, internal: true },
      },
    })
  );

  const validators = loadGenerated(generateValidators(spec), {
    "builders/errors": { ValidationError },
  });

  const testSource = generateValidatorTest(spec);
  const literal = (name) => {
    const match = testSource.match(
      new RegExp(`const ${name} = (\\{[\\s\\S]*?\\n\\});`)
    );
    assert.ok(match, `expected a ${name} fixture in the generated validator test`);
    return new Function(`return (${match[1]});`)();
  };

  const VALID = literal("VALID");
  const COERCED = literal("COERCED");

  // The fixture a request could actually carry must not include the
  // internal field — a client cannot set it, so a "valid create payload"
  // fixture that includes it does not describe a real request.
  assert.ok(
    !("passwordHash" in VALID),
    "VALID in the validator test must not carry an internal field"
  );
  assert.ok(
    !("passwordHash" in COERCED),
    "COERCED in the validator test must not expect an internal field back"
  );

  // And the assertion the generated Jest test actually makes must hold
  // against the real validator output.
  const created = validators.validateCreateUser({ ...VALID });
  for (const [key, value] of Object.entries(COERCED)) {
    assert.deepEqual(created[key], value, `toMatchObject key "${key}" mismatch`);
  }
});

test("the derived entity test's fixture still carries every field, internal included", () => {
  // The entity constructs directly from a full field set (it genuinely owns
  // a passwordHash), so unlike the validator fixture, its VALID literal must
  // keep internal fields.
  const spec = withPaths(
    normalizeSpec({
      name: "user",
      fields: {
        email: { type: "email", required: true },
        passwordHash: { type: "string", required: true, internal: true },
      },
    })
  );

  const testSource = generateEntityTest(spec);
  const match = testSource.match(/const VALID = (\{[\s\S]*?\n\});/);
  assert.ok(match, "expected a VALID fixture in the generated entity test");
  const VALID = new Function(`return (${match[1]});`)();

  assert.ok(
    "passwordHash" in VALID,
    "the entity fixture must keep internal fields — the entity genuinely carries them"
  );
});

/* ---------- inputOnly ---------- */

function withInputOnlySpec() {
  return withPaths(
    normalizeSpec({
      name: "user",
      fields: {
        email: { type: "email", required: true },
        password: {
          type: "string",
          required: true,
          inputOnly: true,
          minLength: 12,
        },
      },
    })
  );
}

test("pickCreateFields is emitted only when the spec declares an inputOnly field", () => {
  // Without an inputOnly field, createFields and updateFields are the same
  // list (settableFields === updatableFields — utils/spec.js), so
  // pickCreateFields would be a byte-identical copy of pickFields, plus
  // three paragraphs of commentary, shipped into every generated module
  // regardless of whether it ever needs it.
  const plain = withPaths(
    normalizeSpec({ name: "asset", fields: { name: { type: "string", required: true } } })
  );
  const plainSource = generateValidators(plain);
  assert.ok(
    !plainSource.includes("pickCreateFields"),
    "a module with no inputOnly field must not emit pickCreateFields"
  );

  const withInputOnly = withInputOnlySpec();
  const inputOnlySource = generateValidators(withInputOnly);
  assert.match(inputOnlySource, /function pickCreateFields/);
  assert.match(inputOnlySource, /\bpickCreateFields,/, "must also be exported");
});

test("an inputOnly field is absent from the mongoose schema", () => {
  const spec = withInputOnlySpec();
  const source = generateSchema(spec);
  assert.ok(!/\bpassword\s*:/.test(source), "password must not be a schema field");
  assert.ok(/\bemail\s*:/.test(source), "sanity: other fields are still there");
});

test("an inputOnly field has no field rule — the entity never carries it", () => {
  const spec = withInputOnlySpec();
  const source = generateFieldRules(spec);
  assert.ok(
    !source.includes("props.password"),
    "fieldRules must not reference an inputOnly field: the entity never carries it"
  );
});

test("the create validator accepts and requires an inputOnly field, honouring minLength", () => {
  class ValidationError extends Error {}
  const spec = withInputOnlySpec();
  const validators = loadGenerated(generateValidators(spec), {
    "builders/errors": { ValidationError },
  });

  // Accepted and required.
  assert.throws(
    () => validators.validateCreateUser({ email: "a@b.co" }),
    /password/,
    "a missing inputOnly field must still be reported as missing"
  );

  const created = validators.validateCreateUser({
    email: "a@b.co",
    password: "correct horse battery staple",
  });
  assert.equal(created.password, "correct horse battery staple");

  // The same minLength every other field gets, enforced by the request
  // validator itself — the entity never sees this field to check it.
  assert.throws(
    () => validators.validateCreateUser({ email: "a@b.co", password: "short" }),
    /password.*(12|at least)/i
  );
});

test("a string field is trimmed by default, on create and on update alike", () => {
  // The generic case behind the Critical fix: trimming is the *default*
  // for every string/text/email field (§7's schema-level trim: true and
  // the request validator now agree on the same flag), inputOnly or not.
  // This is deliberately not password-shaped — inputOnly must stay a
  // general capability.
  class ValidationError extends Error {}
  const spec = withPaths(
    normalizeSpec({
      name: "widget",
      fields: {
        label: { type: "string", required: true },
        inviteCode: { type: "string", required: true, inputOnly: true },
      },
    })
  );
  const validators = loadGenerated(generateValidators(spec), {
    "builders/errors": { ValidationError },
  });

  const created = validators.validateCreateWidget({
    label: "  padded  ",
    inviteCode: "  padded  ",
  });
  assert.equal(created.label, "padded", "a persisted field trims by default");
  assert.equal(created.inviteCode, "padded", "an inputOnly field trims by default too");
});

test("trim: false suppresses trimming on create, for a persisted field and an inputOnly field alike", () => {
  // The fix for the Critical finding: a field where whitespace is
  // meaningful (a password) declares `trim: false` and the request
  // validator must honour it — not just the mongoose schema, which never
  // even sees an inputOnly field. Exercised here on an ordinary field too,
  // to prove the option is general rather than special-cased to `inputOnly`
  // or to any field named "password".
  class ValidationError extends Error {}
  const spec = withPaths(
    normalizeSpec({
      name: "widget",
      fields: {
        rawLabel: { type: "string", required: true, trim: false },
        secret: { type: "string", required: true, inputOnly: true, trim: false },
      },
    })
  );
  const validators = loadGenerated(generateValidators(spec), {
    "builders/errors": { ValidationError },
  });

  const created = validators.validateCreateWidget({
    rawLabel: "  padded  ",
    secret: "  padded  ",
  });
  assert.equal(created.rawLabel, "  padded  ", "trim: false must be honoured for a persisted field");
  assert.equal(created.secret, "  padded  ", "trim: false must be honoured for an inputOnly field");
});

test("a required inputOnly field rejects null, not just undefined and an empty string", () => {
  // Important 1 of the inputOnly review: forcing `required: false` when
  // calling ruleFor for an inputOnly field silently disabled ruleFor's own
  // null/empty-array guard, and REQUIRED_ON_CREATE only ever tests
  // undefined and "". `{ password: null }` walked straight through both
  // and reached whatever the use case does with the field — for IAM,
  // hashPassword(null), a TypeError that surfaces as a 500 instead of 400.
  class ValidationError extends Error {}
  const spec = withInputOnlySpec();
  const validators = loadGenerated(generateValidators(spec), {
    "builders/errors": { ValidationError },
  });

  assert.throws(
    () => validators.validateCreateUser({ email: "a@b.co", password: null }),
    (error) => error instanceof ValidationError && /password/.test(error.message),
    "a null inputOnly field must be reported as missing, not passed through"
  );
});

test("number, integer, boolean and date array fields are coerced element by element", () => {
  // The coercion was written for one value and applied to the whole array:
  // Number([1]) is 1 and Number([1, 2]) is NaN, so an integer array arrived
  // at the entity as a number (or NaN) and the derived validators test
  // failed against its own fixture.
  class ValidationError extends Error {}
  const spec = withPaths(
    normalizeSpec({
      name: "slot",
      fields: {
        label: { type: "string", required: true },
        weekdays: { type: "integer", array: true, required: true },
        rates: { type: "number", array: true },
        flags: { type: "boolean", array: true },
        breaks: { type: "date", array: true },
      },
    })
  );
  const validators = loadGenerated(generateValidators(spec), {
    "builders/errors": { ValidationError },
  });
  // JSON round trip: the vm context has its own Array and Date prototypes.
  const plain = (value) => JSON.parse(JSON.stringify(value));

  const created = validators.validateCreateSlot({
    label: "Mornings",
    weekdays: [1],
    rates: ["1.5", 2],
    flags: ["true", false, "false"],
    breaks: ["2026-04-27T10:00:00.000Z", "2026-04-27T15:00:00.000Z"],
  });
  assert.deepEqual(plain(created.weekdays), [1], "a one-element array stays an array");
  assert.deepEqual(plain(created.rates), [1.5, 2]);
  assert.deepEqual(plain(created.flags), [true, false, false]);
  assert.deepEqual(plain(created.breaks), ["2026-04-27T10:00:00.000Z", "2026-04-27T15:00:00.000Z"]);
  assert.ok(created.breaks.every((value) => typeof value.getTime === "function"), "each date is a Date");

  const many = validators.validateCreateSlot({ label: "Mornings", weekdays: [1, "2", 3] });
  assert.deepEqual(plain(many.weekdays), [1, 2, 3]);
  assert.equal(many.rates, undefined, "an absent array field stays absent");

  const updated = validators.validateUpdateSlot({ slotId: "s1", weekdays: ["4", 5] });
  assert.deepEqual(plain(updated.weekdays), [4, 5]);

  // Not an array: left as sent, for the entity's own rule to refuse — the
  // same as a string or ref array, rather than coerced into something else.
  const scalar = validators.validateUpdateSlot({ slotId: "s1", rates: "1.5" });
  assert.equal(scalar.rates, "1.5");
});

test("an optional array field given one value is refused by its field rule, not by a TypeError", () => {
  // The per-element checks call .some() on the value. Only a required array
  // field checked it was an array first, so `rates: 5` on an optional one
  // threw "props.rates.some is not a function" and answered 500.
  class ValidationError extends Error {}
  const spec = withPaths(
    normalizeSpec({
      name: "slot",
      fields: {
        label: { type: "string", required: true },
        rates: { type: "number", array: true },
        weekdays: { type: "integer", array: true },
        flags: { type: "boolean", array: true },
        breaks: { type: "date", array: true },
        tags: { type: "string", array: true },
        kinds: { type: "enum", values: ["a", "b"], array: true },
      },
    })
  );
  const { slotFieldRules } = loadGenerated(generateFieldRules(spec), {
    "builders/errors": { ValidationError },
  });

  const valid = { label: "Mornings", rates: [1.5], weekdays: [1], flags: [true], breaks: ["2026-04-27"], tags: ["x"], kinds: ["a"] };
  assert.doesNotThrow(() => slotFieldRules(valid));
  assert.doesNotThrow(() => slotFieldRules({ label: "Mornings" }), "an absent optional array is fine");
  assert.doesNotThrow(() => slotFieldRules({ label: "Mornings", rates: [] }), "so is an empty one");
  for (const [name, value] of [["rates", 5], ["weekdays", 1], ["flags", true], ["breaks", "2026-04-27"], ["tags", "x"], ["kinds", "a"]]) {
    assert.throws(
      () => slotFieldRules({ ...valid, [name]: value }),
      (error) => error instanceof ValidationError && new RegExp(`${name} must be a list`).test(error.message),
      `${name}: a single value is not a list`
    );
  }
});

test("a required array-typed inputOnly field rejects an empty array and a non-array value", () => {
  // Important 2 of the inputOnly review: the same forced `required: false`
  // dropped ruleFor's only Array.isArray guard. `{ tags: [] }` was silently
  // accepted despite being required, and `{ tags: "abc" }` reached the
  // per-element `.some()` check and threw a raw TypeError (data.tags.some
  // is not a function) instead of a 400 ValidationError.
  class ValidationError extends Error {}
  const spec = withPaths(
    normalizeSpec({
      name: "widget",
      fields: {
        email: { type: "email", required: true },
        tags: { type: "string", array: true, required: true, inputOnly: true },
      },
    })
  );
  const validators = loadGenerated(generateValidators(spec), {
    "builders/errors": { ValidationError },
  });

  assert.throws(
    () => validators.validateCreateWidget({ email: "a@b.co", tags: [] }),
    (error) => error instanceof ValidationError,
    "an empty array must still be reported as missing for a required field"
  );
  assert.throws(
    () => validators.validateCreateWidget({ email: "a@b.co", tags: "abc" }),
    (error) => error instanceof ValidationError,
    "a non-array value must raise a ValidationError, not a raw TypeError"
  );

  const accepted = validators.validateCreateWidget({
    email: "a@b.co",
    tags: ["one", "two"],
  });
  assert.deepEqual(accepted.tags, ["one", "two"]);
});

test("the update validator drops an inputOnly field like an unknown key", () => {
  class ValidationError extends Error {}
  const spec = withInputOnlySpec();
  const validators = loadGenerated(generateValidators(spec), {
    "builders/errors": { ValidationError },
  });

  const updated = validators.validateUpdateUser({
    userId: "id-1",
    email: "new@b.co",
    password: "correct horse battery staple",
  });
  assert.ok(
    !("password" in updated),
    "nothing persists an inputOnly field, so update must not silently accept it"
  );
});

test("an inputOnly field is never sortable or filterable", () => {
  class ValidationError extends Error {}
  const spec = withInputOnlySpec();
  const validators = loadGenerated(generateValidators(spec), {
    "builders/errors": { ValidationError },
  });

  assert.throws(
    () => validators.validateListUsers({ sort: "-password" }),
    /Cannot sort by/
  );
  // Not even reachable through the internal-field escape hatch — there is
  // no document field for it to widen sorting into.
  assert.throws(
    () =>
      validators.validateListUsers({ sort: "-password" }, { extraSortable: ["password"] }),
    /extraSortable contains unknown/
  );

  const swaggerSource = generateSwagger(spec);
  const pathIndex = swaggerSource.indexOf("/api/v1/users:");
  const responsesIndex = swaggerSource.indexOf("responses:", pathIndex);
  assert.ok(
    !swaggerSource.slice(pathIndex, responsesIndex).includes("name: password"),
    "an inputOnly field must not be documented as a list query filter"
  );
});

test("an inputOnly field is in the Create request schema, never the Update or read schema", () => {
  const spec = withInputOnlySpec();
  const source = generateSwagger(spec);
  const doc = JSON.parse(source.match(/\{[\s\S]*?\n \* \}/)[0].replace(/^ \* ?/gm, ""));
  const schemas = doc.components.schemas;

  assert.ok("password" in schemas.CreateUserRequest.properties, "settable on create");
  assert.ok(
    (schemas.CreateUserRequest.required || []).includes("password"),
    "required on create"
  );
  assert.ok(
    !("password" in schemas.UpdateUserRequest.properties),
    "an inputOnly field is dropped on update, so it must not be documented there"
  );
  assert.ok(
    !("password" in schemas.User.properties),
    "nothing persists it, so the read/response schema must not promise it"
  );
  // OpenAPI has a purpose-built keyword for exactly this shape — accepted
  // in a request, never returned in a response.
  assert.equal(
    schemas.CreateUserRequest.properties.password.writeOnly,
    true,
    "an inputOnly field's OpenAPI schema must declare writeOnly"
  );
});

test("the API reference marks an inputOnly field as request-only, not a stored field", () => {
  const spec = withInputOnlySpec();
  const doc = generateApiDoc(spec);
  const fieldsSection = doc.slice(doc.indexOf("## Fields"), doc.indexOf("## Status lifecycle"));
  const passwordRow = fieldsSection.split("\n").find((line) => line.startsWith("| `password`"));
  assert.ok(passwordRow, "expected a password row in the field table");
  assert.match(
    passwordRow,
    /not stored/i,
    "the field table must not document an inputOnly field as if it were persisted"
  );
});

test("the derived test fixtures put an inputOnly field in the validator fixture, not the entity fixture", () => {
  const spec = withInputOnlySpec();

  const validatorTestSource = generateValidatorTest(spec);
  const validMatch = validatorTestSource.match(/const VALID = (\{[\s\S]*?\n\});/);
  assert.ok(validMatch, "expected a VALID fixture in the generated validator test");
  const VALID = new Function(`return (${validMatch[1]});`)();
  assert.ok(
    "password" in VALID,
    "the validator test fixture must carry inputOnly fields — this is what a real create request looks like"
  );

  const entityTestSource = generateEntityTest(spec);
  const entityMatch = entityTestSource.match(/const VALID = (\{[\s\S]*?\n\});/);
  assert.ok(entityMatch, "expected a VALID fixture in the generated entity test");
  const entityVALID = new Function(`return (${entityMatch[1]});`)();
  assert.ok(
    !("password" in entityVALID),
    "the entity never carries an inputOnly field, so its own fixture must not either"
  );
});

test("a short field name with a minLength gets a fixture padded up to that length", () => {
  // "password" happened to be safe here by coincidence: "Example password"
  // is 16 characters, which is >= 12 regardless of whether exampleFor pads
  // anything. A short name exposes the real bug — the exact scenario
  // Important 3 of the inputOnly review describes: `pin`, minLength 12,
  // where "Example pin" is only 11 characters. Without padding, the
  // generated "accepts a complete payload and coerces it" test would fail
  // in every project that declares a short-named field with a minLength —
  // exactly the class of bug this whole feature exists to fix, reappearing
  // through a new door.
  const spec = withPaths(
    normalizeSpec({
      name: "user",
      fields: {
        email: { type: "email", required: true },
        pin: { type: "string", required: true, inputOnly: true, minLength: 12 },
      },
    })
  );

  const validatorTestSource = generateValidatorTest(spec);
  const validMatch = validatorTestSource.match(/const VALID = (\{[\s\S]*?\n\});/);
  assert.ok(validMatch, "expected a VALID fixture in the generated validator test");
  const VALID = new Function(`return (${validMatch[1]});`)();
  assert.ok(
    VALID.pin.length >= 12,
    `the fixture value must satisfy minLength, got ${JSON.stringify(VALID.pin)}`
  );
});

/** The VALID fixture a generated test file declares, evaluated. */
function fixtureOf(testSource, name = "VALID") {
  const match = testSource.match(new RegExp(`const ${name} = (\\{[\\s\\S]*?\\n\\});`));
  assert.ok(match, `expected a ${name} fixture in the generated test`);
  return new Function(`return (${match[1]});`)();
}

test("a date field's example is the value its derived fixtures use", () => {
  // Every date fixture was one fixed instant, so an authored validate rule
  // comparing two dates (endsAt after startsAt) failed derived entity tests
  // nobody can edit. The spec has to be able to describe a consistent record.
  const spec = withPaths(
    normalizeSpec({
      name: "booking",
      fields: {
        title: { type: "string", required: true },
        startsAt: { type: "date", required: true, example: "2026-05-04T09:00:00.000Z" },
        endsAt: { type: "date", required: true, example: "2026-05-04T10:30:00.000Z" },
        bookedOn: { type: "date" },
        remindAt: { type: "date", array: true, example: "2026-05-03T09:00:00.000Z" },
      },
    })
  );

  const entity = fixtureOf(generateEntityTest(spec));
  assert.equal(entity.startsAt, "2026-05-04T09:00:00.000Z");
  assert.equal(entity.endsAt, "2026-05-04T10:30:00.000Z");
  assert.ok(new Date(entity.endsAt) > new Date(entity.startsAt));
  assert.equal(entity.bookedOn, "2026-04-27T00:00:00.000Z", "no example: the default instant");
  assert.deepEqual(entity.remindAt, ["2026-05-03T09:00:00.000Z"]);

  const validatorTest = generateValidatorTest(spec);
  const request = fixtureOf(validatorTest);
  assert.equal(request.startsAt, "2026-05-04T09:00:00.000Z");
  assert.equal(request.endsAt, "2026-05-04T10:30:00.000Z");
  const coerced = fixtureOf(validatorTest, "COERCED");
  assert.equal(coerced.endsAt.toISOString(), "2026-05-04T10:30:00.000Z");
  assert.equal(coerced.remindAt[0].toISOString(), "2026-05-03T09:00:00.000Z");
});

test("an array field's list example reaches its fixture for date, enum and boolean fields too", () => {
  const spec = withPaths(
    normalizeSpec({
      name: "booking",
      fields: {
        title: { type: "string", required: true },
        remindAt: { type: "date", array: true, example: ["2026-05-03T09:00:00.000Z", "2026-05-04T08:00:00.000Z"] },
        channels: { type: "enum", values: ["email", "sms", "push"], array: true, example: ["sms", "push"] },
        answers: { type: "boolean", array: true, example: [false, true] },
      },
    })
  );

  const entity = fixtureOf(generateEntityTest(spec));
  assert.deepEqual(entity.remindAt, ["2026-05-03T09:00:00.000Z", "2026-05-04T08:00:00.000Z"]);
  assert.deepEqual(entity.channels, ["sms", "push"]);
  assert.deepEqual(entity.answers, [false, true]);
});

test("a date example that is a Date is used as its ISO string; one that is no date is ignored", () => {
  const spec = withPaths(
    normalizeSpec({
      name: "booking",
      fields: {
        startsAt: { type: "date", required: true, example: new Date("2026-05-04T09:00:00.000Z") },
        endsAt: { type: "date", required: true, example: "the day after" },
      },
    })
  );

  const entity = fixtureOf(generateEntityTest(spec));
  assert.equal(entity.startsAt, "2026-05-04T09:00:00.000Z");
  assert.equal(entity.endsAt, "2026-04-27T00:00:00.000Z", "a fixture must still be a valid date");
});

test("an internal field derived from others takes its fixture from its example, whatever its type", () => {
  // durationMinutes, isOvernight and band are computed by the module from
  // startsAt/endsAt. The entity fixture carries them (the entity owns them),
  // so a validate rule that checks they agree needs every one describable.
  const spec = withPaths(
    normalizeSpec({
      name: "shift",
      fields: {
        startsAt: { type: "date", required: true, example: "2026-05-04T09:00:00.000Z" },
        endsAt: { type: "date", required: true, example: "2026-05-04T10:30:00.000Z" },
        durationMinutes: { type: "integer", internal: true, example: 90 },
        isOvernight: { type: "boolean", internal: true, example: false },
        band: { type: "enum", values: ["short", "long"], internal: true, example: "long" },
        closedAt: { type: "date", internal: true, example: "2026-05-04T11:00:00.000Z" },
        kind: { type: "enum", values: ["day", "night"], example: "weekend" },
      },
    })
  );

  const entity = fixtureOf(generateEntityTest(spec));
  assert.equal(entity.durationMinutes, 90);
  assert.equal(entity.isOvernight, false);
  assert.equal(entity.band, "long");
  assert.equal(entity.closedAt, "2026-05-04T11:00:00.000Z");
  assert.equal(entity.kind, "day", "an example outside the enum is not a valid fixture");

  const request = fixtureOf(generateValidatorTest(spec));
  for (const name of ["durationMinutes", "isOvernight", "band", "closedAt"]) {
    assert.ok(!(name in request), `${name} is internal and is never sent`);
  }
});

test("the generated create use case never lets an inputOnly field reach the entity", () => {
  // The use-case files under use-cases/ are authored once from this
  // generator's output (CLAUDE.md's generated/authored split), so this is
  // the one place that can strip an inputOnly field before the entity is
  // constructed — nothing downstream gets a second chance.
  const spec = withInputOnlySpec();
  const cases = useCaseList(spec);
  const createCase = cases.find((c) => c.export === "createUser");
  assert.ok(createCase, "expected a createUser use case");

  const module = { exports: {} };
  vm.runInNewContext(createCase.source, { module, exports: module.exports, console });
  const buildCreateUser = module.exports;

  let capturedProps = null;
  const makeUser = (props) => {
    capturedProps = props;
    return { toObject: () => ({ ...props }) };
  };
  const createdRecord = { userId: "id-1", email: "a@b.co" };
  const userRepository = { create: async () => createdRecord };
  const eventsHandler = { publish: () => {} };
  const UserEvents = { CREATED: "IAM_USER_CREATED" };
  const makeEvent = (e) => e;
  const handleServiceError = (error) => {
    throw error;
  };

  const createUser = buildCreateUser({
    userRepository,
    makeUser,
    eventsHandler,
    UserEvents,
    makeEvent,
    handleServiceError,
  });

  return createUser({
    actor: { userId: "actor-1" },
    data: { email: "a@b.co", password: "correct horse battery staple" },
  }).then((result) => {
    assert.ok(capturedProps, "makeUser must have been called");
    assert.ok(
      !("password" in capturedProps),
      "an inputOnly field must never reach the entity — it would otherwise leak through toObject()"
    );
    assert.equal(result, createdRecord);
  });
});

/* ---------- generic PATCH keeps status and locked fields out ---------- */

function loadValidators(rawSpec, resolved = {}) {
  const { generateValidators } = require("../generators/validators");
  const { normalizeSpec } = require("../utils/spec");
  // `../templates/core/builders/errors` (index.js) also pulls in
  // repositoryError.js, which requires "mongoose" — a runtime-only
  // dependency the generator itself must never depend on (CLAUDE.md — "Two
  // codebases"), so it is absent from this package's own node_modules.
  // types.js is what the generated validators actually destructure
  // (ValidationError, BusinessRuleError), and index.js re-exports it
  // unchanged, so requiring it directly here is equivalent for this test
  // without needing mongoose installed.
  const errors = require("../templates/core/builders/errors/types");
  const src = generateValidators({ ...normalizeSpec(rawSpec), ...resolved }).replace(
    /require\("[^"]*\/builders\/errors"\)/,
    "__errors"
  );
  const m = { exports: {} };
  new Function("module", "exports", "__errors", src)(m, m.exports, errors);
  return m.exports;
}

const invoiceSpec = {
  name: "invoice",
  fields: {
    number: { type: "string", required: true },
    currency: { type: "enum", values: ["TZS", "USD"], required: true, updatable: false },
  },
  statuses: ["draft", "issued", "paid", "archived"],
  managedStatuses: ["paid"],
};

test("generic update rejects status and points at /status", () => {
  const v = loadValidators(invoiceSpec);
  assert.throws(
    () => v.validateUpdateInvoice({ invoiceId: "i1", status: "issued" }),
    /status cannot be changed here; use PATCH \/invoices\/:invoiceId\/status/
  );
});

test("generic update rejects an updatable:false field by name", () => {
  const v = loadValidators(invoiceSpec);
  assert.throws(
    () => v.validateUpdateInvoice({ invoiceId: "i1", currency: "USD" }),
    /currency cannot be changed after creation/
  );
});

test("create still accepts an updatable:false field", () => {
  const v = loadValidators(invoiceSpec);
  assert.equal(v.validateCreateInvoice({ number: "1", currency: "USD" }).currency, "USD");
});

test("validateChangeInvoiceStatus accepts an unmanaged status with a reason", () => {
  const v = loadValidators(invoiceSpec);
  assert.deepEqual(
    v.validateChangeInvoiceStatus({ invoiceId: "i1", status: "issued", reason: " sent " }),
    { invoiceId: "i1", status: "issued", reason: "sent" }
  );
});

test("validateChangeInvoiceStatus refuses managed statuses with 422", () => {
  const v = loadValidators(invoiceSpec);
  assert.throws(
    () => v.validateChangeInvoiceStatus({ invoiceId: "i1", status: "paid" }),
    (e) => e.name === "BusinessRuleError" && /paid is set by a business action/.test(e.message)
  );
});

test("validateChangeInvoiceStatus refuses archived when archive is an action", () => {
  const v = loadValidators(invoiceSpec);
  assert.throws(
    () => v.validateChangeInvoiceStatus({ invoiceId: "i1", status: "archived" }),
    /archived is set by PATCH \/invoices\/:invoiceId\/archive/
  );
});

test("validateChangeInvoiceStatus rejects an unknown status with 400", () => {
  const v = loadValidators(invoiceSpec);
  assert.throws(
    () => v.validateChangeInvoiceStatus({ invoiceId: "i1", status: "lost" }),
    (e) => e.name === "ValidationError"
  );
});

/* ---------- Task 4: changeStatus, policy calls, actor, parent existence ---------- */

// useCaseList, generateUseCaseIndex, controllerList and generateEvents are
// already imported at the top of this file.
const ns = normalizeSpec;

const inv = () => ns({
  name: "invoice",
  domain: "billing",
  fields: { number: { type: "string", required: true } },
  statuses: ["draft", "issued", "paid"],
});

test("changeStatus yields a use case, controller and STATUS_CHANGED event", () => {
  const spec = inv();
  assert.ok(useCaseList(spec).some((u) => u.export === "changeInvoiceStatus"));
  assert.ok(controllerList(spec).some((c) => c.export === "changeInvoiceStatus" && c.validator === "validateChangeInvoiceStatus"));
  assert.match(generateEvents(spec), /STATUS_CHANGED: "BILLING_INVOICE_STATUS_CHANGED"/);
});

test("changeInvoiceStatus checks the policy, uses changeStatus and the expected version", () => {
  const src = useCaseList(inv()).find((u) => u.export === "changeInvoiceStatus").source;
  assert.match(src, /await enforcePolicy\(assertCanAccessInvoice\(actor, previous\), "You may not access this invoice\."\);/);
  assert.match(src, /\.changeStatus\(status, actor, reason\)/);
  assert.match(src, /expectedVersion: previous\.version/);
  assert.match(src, /InvoiceEvents\.STATUS_CHANGED/);
});

test("single-record use cases call the policy right after loading", () => {
  const cases = useCaseList(inv());
  for (const name of ["findInvoice", "updateInvoice", "archiveInvoice", "restoreInvoice", "deleteInvoice"]) {
    const src = cases.find((u) => u.export === name).source;
    assert.match(
      src,
      /await enforcePolicy\(assertCanAccessInvoice\(actor, (previous|record)\), "You may not access this invoice\."\);/,
      name
    );
    assert.match(src, /^  enforcePolicy,$/m, `${name} receives enforcePolicy`);
  }
});

test("find and list controllers pass the actor", () => {
  const ctrls = controllerList(inv());
  assert.match(ctrls.find((c) => c.export === "findInvoice").source, /actor: httpRequest\.user/);
  assert.match(ctrls.find((c) => c.export === "listInvoices").source, /actor: httpRequest\.user/);
});

test("the use-case index injects the policy", () => {
  const src = generateUseCaseIndex(inv());
  assert.match(src, /const \{ assertCanAccessInvoice \} = require\("\.\.\/policies"\)/);
  assert.match(src, /findInvoice = require\("\.\/findInvoice"\)\(\{ invoiceRepository, assertCanAccessInvoice, enforcePolicy, handleServiceError \}\)/);
  assert.match(src, /const \{[^}]*\benforcePolicy,[^}]*\} = require\("\.\.\/\.\.\/\.\.\/core"\)/);
  assert.match(src, /const baseDeps = \{[^}]*assertCanAccessInvoice,\n  enforcePolicy,/);
});

test("a sub-module create and bulk create leave the parent check to the reference checks", () => {
  // The parent field is a ref at the parent module (design §1), so the
  // 3.1.0 hand-rolled helper is gone; see the Task 5 section below for the
  // resolved sub-module that emits resolveReferences instead.
  const spec = {
    ...ns({
      name: "milestone",
      fields: { project: { type: "string", required: true, parent: true }, title: "string" },
    }),
    parentSpec: ns({ name: "project" }),
    bulk: true,
  };
  for (const name of ["createMilestone", "createMilestones"]) {
    const src = useCaseList(spec).find((u) => u.export === name).source;
    assert.doesNotMatch(src, /assertParentExists/, name);
    assert.doesNotMatch(src, /projectRepository/, name);
  }
  const index = generateUseCaseIndex(spec);
  assert.doesNotMatch(index, /projectRepository/);
  for (const uc of useCaseList(spec)) new vm.Script(uc.source, { filename: uc.file });
  new vm.Script(index);
});

test("a parent field without the parent spec refuses to generate use cases", () => {
  const spec = ns({
    name: "milestone",
    fields: { project: { type: "string", required: true, parent: true } },
  });
  const message =
    'Field "project" in milestone.spec.js declares parent: true, but no parent module spec is attached to it, ' +
    "so its reference to the parent cannot be resolved and the parent's existence would not be checked on " +
    "create. parent: true is only valid in a sub-module whose parent module has a spec file; use cases are " +
    "not generated until it resolves.";
  assert.throws(() => useCaseList(spec), (error) => error.message === message);
  assert.throws(() => generateUseCaseIndex(spec), (error) => error.message === message);
});

test("derived bulk use cases are wired to their single-record case by action", () => {
  const src = generateUseCaseIndex(inv());
  assert.match(src, /updateInvoices = require\("\.\/updateInvoices"\)\(\{ updateInvoice, handleServiceError \}\)/);
  assert.match(src, /changeInvoiceStatus = require\("\.\/changeInvoiceStatus"\)\(baseDeps\)/);
  for (const uc of useCaseList(inv())) new vm.Script(uc.source, { filename: uc.file });
  for (const c of controllerList(inv())) new vm.Script(c.source, { filename: c.file });
});

test("the derived events test expects STATUS_CHANGED when changeStatus is an action", () => {
  const src = generateEventsTest(inv());
  assert.match(src, /changeStatus: "STATUS_CHANGED"/);
  assert.match(src, /"changeStatus"/);
});

test("the derived routes test orders /status after restore, compares bulk to the bare id path and names the entity", () => {
  const src = generateRoutesTest(inv());
  const status = src.indexOf(`["patch", "/:invoiceId/status", "invoice:changeStatus"]`);
  assert.ok(status > src.indexOf(`["patch", "/:invoiceId/restore"`), "after restore");
  assert.ok(status < src.indexOf(`["delete", "/bulk"`), "before delete");
  assert.match(src, /routes\.find\(\(r\) => r\.path === "\/:invoiceId"\)/);
  assert.equal((src.match(/entityName: "Invoice"/g) || []).length, 2);
});

test("the derived exact-routes test builds the router the way runtime does: with permissions, authorize and the plural", () => {
  const src = generateRoutesTest(inv());
  const exact = src.slice(src.indexOf('it("registers exactly the routes the spec declares"'));
  const builder = exact.slice(0, exact.indexOf("});"));
  assert.match(builder, /entityPlural: "Invoices",/);
  assert.match(builder, /policies: \{ permissions \},/);
  assert.match(builder, /authorize,/);
  assert.equal((src.match(/entityPlural: "Invoices"/g) || []).length, 2);
});

test("the routes template passes entityPlural", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const src = fs.readFileSync(path.join(__dirname, "../templates/module/routes/__camelSingular__Routes.js.ejs"), "utf8");
  assert.match(src, /entityName: "<%= Singular %>",\n    entityPlural: "<%= Plural %>",/);
});

/* ---------- Task 5: route paths resolved once, documented as mounted ---------- */

test("sub-module docs and swagger use the parent-prefixed route path", () => {
  const { generateSwagger } = require("../generators/swagger");
  const { routeTable } = require("../generators/docs");
  const parent = { ...ns({ name: "project" }), routePath: "projects" };
  const spec = {
    ...ns({ name: "milestone", fields: { project: { type: "string", required: true, parent: true } }, statuses: ["planned", "done"] }),
    parentSpec: parent,
    routePath: "projects/milestones",
  };
  const sw = generateSwagger(spec);
  assert.match(sw, /\/api\/v1\/projects\/milestones:/);
  assert.match(sw, /\/api\/v1\/projects\/milestones\/\{milestoneId\}\/status:/);
  assert.match(sw, /operationId: changeMilestoneStatus/);
  assert.match(sw, /operationId: listMilestones/);
  assert.match(routeTable(spec), /`\/api\/v1\/projects\/milestones\/\{milestoneId\}\/status`/);
});

test("every documented operation carries its controller key as operationId", () => {
  const spec = ns({
    name: "invoice",
    fields: { number: { type: "string", required: true } },
    statuses: ["draft", "issued", "paid", "archived"],
    managedStatuses: ["paid"],
  });
  const sw = generateSwagger(spec);
  const ids = [...sw.matchAll(/operationId: (\w+)/g)].map((m) => m[1]).sort();
  // The built-in lookup has no controller in controllers/index.js — the
  // action registry composes it — so it joins the expected list from there.
  const { lookupAction } = require("../utils/customActions");
  assert.deepEqual(
    ids,
    [...controllerList(spec).map((c) => c.export), lookupAction(spec).key].sort()
  );
  assert.match(sw, /"ChangeInvoiceStatusRequest"/);
  const schema = sw.match(/"ChangeInvoiceStatusRequest": \{([\s\S]*?)"reason"/);
  assert.ok(schema, "no ChangeInvoiceStatusRequest schema");
  const statusEnum = schema[1].match(/"enum": \[([^\]]*)\]/)[1].replace(/[\s*]/g, "");
  assert.equal(statusEnum, '"draft","issued"', "managed and archived statuses are not requestable");
  assert.match(schema[1], /"required": \[\s*\*\s*"status"\s*\*\s*\]/);
  assert.match(sw, /422: \{ \$ref: '#\/components\/responses\/BusinessRuleError' \}/);
});

test("the project template provides the BusinessRuleError response", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const body = fs.readFileSync(
    path.join(__dirname, "..", "templates", "project", "src", "docs", "swagger.responses.js.ejs"),
    "utf8"
  );
  assert.match(body, /BusinessRuleError:/);
});

test("the API reference documents /status, locked fields, the parent field and managed statuses", () => {
  const spec = {
    ...ns({
      name: "invoice",
      fields: {
        project: { type: "string", required: true, parent: true },
        number: { type: "string", required: true, updatable: false },
      },
      statuses: ["draft", "issued", "paid"],
      managedStatuses: ["paid"],
    }),
    routePath: "projects/invoices",
  };
  const doc = generateApiDoc(spec);
  assert.match(doc, /\| PATCH \| `\/api\/v1\/projects\/invoices\/\{invoiceId\}\/status` \| `invoice:changeStatus` \|/);
  assert.match(doc, /\| `number` \|[^\n]*set on create only/);
  assert.match(doc, /\| `project` \|[^\n]*parent reference/);
  assert.match(doc, /Managed \(set only by use cases\): `paid`/);
});

test("validator messages use the resolved route path", () => {
  const spec = {
    ...ns({ name: "milestone", fields: { title: "string" }, statuses: ["planned", "done"] }),
    routePath: "projects/milestones",
  };
  assert.match(generateValidators(spec), /PATCH \/projects\/milestones\/:milestoneId\/status/);
});

/* ---------- final wave: parent and updatable:false fields stay queryable ---------- */

const milestoneWithParent = () => ({
  name: "milestone",
  fields: {
    project: { type: "string", required: true, index: true, parent: true },
    title: { type: "string", required: true },
    currency: { type: "enum", values: ["TZS", "USD"], updatable: false },
    secret: { type: "string", internal: true },
  },
});

test("normalizeSpec derives queryableFields: persisted and not internal, updatable or not", () => {
  const spec = ns({ ...milestoneWithParent(), fields: { ...milestoneWithParent().fields, pin: { type: "string", inputOnly: true } } });
  assert.deepEqual(spec.queryableFields.map((f) => f.name), ["project", "title", "currency"]);
});

test("a sub-module list validator filters and sorts by its parent and by updatable:false fields", () => {
  const v = loadValidators(milestoneWithParent(), { routePath: "projects/milestones" });
  const out = v.validateListMilestones({ project: "prj_1", currency: "USD", sort: "-project currency" });
  assert.deepEqual(out.filter, { project: "prj_1", currency: "USD" });
  assert.equal(out.sort, "-project currency");
  assert.ok(v.SORTABLE.includes("project") && v.SORTABLE.includes("currency"));
  assert.ok(!v.SORTABLE.includes("secret"));
  assert.throws(() => v.validateUpdateMilestone({ milestoneId: "m1", project: "prj_2" }), /project cannot be changed after creation/);
});

test("swagger documents the parent and updatable:false filters on list", () => {
  const parent = { ...ns({ name: "project" }), routePath: "projects" };
  const spec = { ...ns(milestoneWithParent()), parentSpec: parent, routePath: "projects/milestones" };
  const sw = generateSwagger(spec);
  assert.match(sw, /- \{ in: query, name: project, schema: \{"type":"string"\} \}/);
  assert.match(sw, /- \{ in: query, name: currency, schema: \{"type":"string","enum":\["TZS","USD"\]\} \}/);
});

test("the derived validator test asserts the parent filter", () => {
  const parent = { ...ns({ name: "project" }), routePath: "projects" };
  const spec = withPaths({ ...ns(milestoneWithParent()), parentSpec: parent, routePath: "projects/milestones" }, 1);
  const src = generateValidatorTest(spec);
  assert.match(src, /it\("filters by the parent project"/);
  assert.match(src, /validators\.validateListMilestones\(\{ project: "parent-1" \}\)\.filter\)\.toMatchObject\(\{ project: "parent-1" \}\)/);
});

test("API.md lists the list filters and sort keys", () => {
  const parent = { ...ns({ name: "project" }), routePath: "projects" };
  const spec = { ...ns(milestoneWithParent()), parentSpec: parent, routePath: "projects/milestones" };
  const doc = generateApiDoc(spec);
  assert.match(doc, /Filters on `GET \/api\/v1\/projects\/milestones`: `project`, `title`, `currency`\./);
  assert.match(doc, /Sortable by: `createdAt`, `lastModifiedAt`, `project`, `title`, `currency`\./);
});

/* ---------- final wave: URL id precedence (M2) ---------- */

test("generated controllers let the URL id win over a body id", () => {
  for (const name of ["updateInvoice", "archiveInvoice", "changeInvoiceStatus", "deleteInvoice"]) {
    const src = controllerList(inv()).find((c) => c.export === name).source;
    assert.match(src, /validate\(\{\n\s+\.\.\.httpRequest\.body,\n(\s+\/\/[^\n]*\n)?\s+\.\.\.httpRequest\.params,\n\s+\}\)/, name);
    assert.doesNotMatch(src, /\.\.\.httpRequest\.params,\n\s+\.\.\.httpRequest\.body/, name);
  }
});

/* ---------- final wave: one derivation of a module's route path (M4) ---------- */

test("routePathFor derives the mounted path once, for project.js and the codemod context", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const { routePathFor } = require("../utils/modulePaths");
  assert.equal(routePathFor({ basePath: "projects" }, null), "projects");
  assert.equal(routePathFor({ basePath: "milestones" }, { routePath: "projects" }), "projects/milestones");
  for (const file of ["utils/project.js", "utils/codemods/context.js"]) {
    const src = fs.readFileSync(path.join(__dirname, "..", file), "utf8");
    assert.match(src, /routePathFor\(spec, parentSpec\)/, file);
    assert.doesNotMatch(src, /\$\{parentSpec\.routePath\}\/\$\{spec\.basePath\}/, file);
  }
});

/* ---------- re-review minors ---------- */

test("the derived parent-filter test is emitted only when the parent field is filterable", () => {
  const parent = { ...ns({ name: "project" }), routePath: "projects" };
  const make = (filterable) =>
    withPaths({ ...ns({ name: "milestone", fields: { project: { type: "string", parent: true, filterable } } }), parentSpec: parent, routePath: "projects/milestones" }, 1);
  assert.match(generateValidatorTest(make(true)), /filters by the parent project/);
  assert.doesNotMatch(generateValidatorTest(make(false)), /filters by the parent project/);
});

/* ---------- custom actions: derived validators, events and registry (3.2.0) ---------- */

const { normalizeSpec: nsA } = require("../utils/spec");
const { generateActionRegistry } = require("../generators/actionRegistry");
const { generateEvents: genEventsA } = require("../generators/events");

const invoiceWithActions = () => ({
  ...nsA({
    name: "invoice", domain: "billing",
    fields: { number: "string!", issuedOn: "date", cancelReason: "string" },
    statuses: ["draft", "issued", "cancelled", "archived"],
    customActions: {
      issue: { from: ["draft"], to: "issued", set: { issuedOn: "now" }, event: "ISSUED" },
      cancel: { from: ["draft", "issued"], to: "cancelled", input: { reason: "string!" }, set: { cancelReason: "input.reason" }, uses: ["sale"], transaction: true, event: "CANCELLED" },
      eligible: { target: "query", input: { periodFrom: "date!" } },
    },
  }),
  corePath: "../../../core",
  usesSpecs: { sale: { naming: nsA({ name: "sale" }).naming, dir: "sale" } },
});

/* ---------- 3.2.0 Task 5: swagger, API.md, KIMEPOP.md, AGENTS.md ---------- */

test("swagger documents each action with operationId and permission", () => {
  const { generateSwagger } = require("../generators/swagger");
  const src = generateSwagger({ ...invoiceWithActions(), routePath: "invoices" });
  assert.match(src, /\/api\/v1\/invoices\/\{invoiceId\}\/issue:/);
  assert.match(src, /operationId: issueInvoice/);
  assert.match(src, /Requires invoice:issue\./);
  assert.match(src, /\/api\/v1\/invoices\/eligible:/);
  assert.match(src, /in: query, name: periodFrom/);
  assert.match(src, /CancelInvoiceRequest/);
});

test("API.md lists actions", () => {
  const { generateApiDoc } = require("../generators/docs");
  const doc = generateApiDoc({ ...invoiceWithActions(), routePath: "invoices" });
  assert.match(doc, /## Actions/);
  assert.match(doc, /\| `issue` \| `PATCH \/api\/v1\/invoices\/\{invoiceId\}\/issue` \| `invoice:issue` \| draft → issued \| issuedOn ← now \| — \| no \| `BILLING_INVOICE_ISSUED` \|/);
});

test("action events are derived", () => {
  const src = genEventsA(invoiceWithActions());
  assert.match(src, /ISSUED: "BILLING_INVOICE_ISSUED"/);
  assert.match(src, /CANCELLED: "BILLING_INVOICE_CANCELLED"/);
});

test("the registry wires actions lazily and lists routes", () => {
  const src = generateActionRegistry(invoiceWithActions());
  assert.match(src, /get saleRepository\(\) \{ return require\("\.\.\/\.\.\/sale\/repositories"\)\.saleRepository; \}/);
  assert.match(src, /\{ key: "cancelInvoice", name: "cancel", target: "record", method: "patch", path: "cancel", permission: "invoice:cancel" \}/);
  assert.match(src, /\{ key: "eligibleInvoice", name: "eligible", target: "query", method: "get", path: "eligible", permission: "invoice:read" \}/);
  assert.match(src, /require\("\.\.\/actions\/issue\/issueInvoiceController"\)/);
  new (require("vm").Script)(src);
});

test("a module without custom actions still gets a registry — with the built-in lookup", () => {
  const src = generateActionRegistry({ ...nsA({ name: "tag" }), corePath: "../../../core", usesSpecs: {} });
  new (require("vm").Script)(src);
  assert.match(src, /actionRoutes = Object\.freeze\(\[\n  \{ key: "lookupTags"[^\n]*\n\]\)/);
  assert.doesNotMatch(src, /DEFINITIONS/);
});

test("action validators coerce input and reject missing required fields", () => {
  const v = loadValidators({
    name: "invoice", fields: { number: "string!" }, statuses: ["draft", "cancelled"],
    customActions: { cancel: { from: ["draft"], to: "cancelled", input: { reason: "string!" }, event: "CANCELLED" } },
  });
  assert.deepEqual(v.validateCancelInvoice({ invoiceId: "i1", reason: " dup ", junk: 1 }), { invoiceId: "i1", input: { reason: "dup" } });
  assert.throws(() => v.validateCancelInvoice({ invoiceId: "i1" }), /reason/);
});

test("/status names the action that owns a status", () => {
  const v = loadValidators({
    name: "invoice", fields: { number: "string!" }, statuses: ["draft", "issued"],
    customActions: { issue: { from: ["draft"], to: "issued", event: "ISSUED" } },
  });
  assert.throws(() => v.validateChangeInvoiceStatus({ invoiceId: "i1", status: "issued" }), /issued is set by the issue action, not directly/);
});

test("corePaths derives core, modules and db paths by depth", () => {
  const { corePaths } = require("../utils/modulePaths");
  assert.deepEqual(corePaths(0), { corePath: "../../../core", coreTestPath: "../../../../core", modulesPath: "../../", dbPath: "../../../db" });
  assert.deepEqual(corePaths(1), { corePath: "../../../../core", coreTestPath: "../../../../../core", modulesPath: "../../../", dbPath: "../../../../db" });
});

test("the registry reads modulesPath and dbPath from the resolved spec", () => {
  const { corePaths: cp } = require("../utils/modulePaths");
  const src = generateActionRegistry({ ...invoiceWithActions(), ...cp(1) });
  assert.match(src, /require\("\.\.\/\.\.\/\.\.\/sale\/repositories"\)/);
  assert.match(src, /require\("\.\.\/\.\.\/\.\.\/\.\.\/db"\)\.mongoose/);
});

test("/status names the owner of an owned status and stays generic for an unowned managed one", () => {
  const v = loadValidators({
    name: "invoice", fields: { number: "string!" }, statuses: ["draft", "issued", "locked"],
    managedStatuses: ["locked"],
    customActions: { issue: { from: ["draft"], to: "issued", event: "ISSUED" } },
  });
  assert.throws(() => v.validateChangeInvoiceStatus({ invoiceId: "i1", status: "issued" }), /issued is set by the issue action, not directly/);
  assert.throws(() => v.validateChangeInvoiceStatus({ invoiceId: "i1", status: "locked" }), /locked is set by a business action, not directly/);
});

/* ---------- 3.2.0 Task 4: authored action files ---------- */

const { actionFileList } = require("../generators/actionFiles");

test("each action gets hook, use case and controller files that compile", () => {
  const files = new Map(actionFileList(invoiceWithActions()));
  for (const p of [
    "actions/issue/issue.hook.js", "actions/issue/issueInvoice.js", "actions/issue/issueInvoiceController.js",
    "actions/cancel/cancel.hook.js", "actions/cancel/cancelInvoice.js", "actions/cancel/cancelInvoiceController.js",
    "actions/eligible/eligible.hook.js", "actions/eligible/eligibleInvoice.js", "actions/eligible/eligibleInvoiceController.js",
  ]) {
    assert.ok(files.has(p), p);
    new (require("vm").Script)(files.get(p));
  }
  assert.equal(files.size, 9);
  assert.match(files.get("actions/issue/issueInvoice.js"), /const FROM = \["draft"\];/);
  assert.match(files.get("actions/issue/issueInvoice.js"), /await enforcePolicy\(assertCanAccessInvoice\(actor, previous\)/);
  assert.doesNotMatch(files.get("actions/issue/issueInvoice.js"), /withTransaction/);
  assert.match(files.get("actions/cancel/cancelInvoice.js"), /withTransaction\(mongoose, async \(session\)/);
  assert.match(files.get("actions/cancel/cancelInvoice.js"), /input\.reason \?\? null/);
  assert.doesNotMatch(files.get("actions/issue/issueInvoice.js"), /input\.reason/);
  assert.match(files.get("actions/cancel/cancel.hook.js"), /saleRepository, saleServices, saleActions/);
  assert.match(files.get("actions/eligible/eligible.hook.js"), /eligible is not implemented yet/);
  assert.match(files.get("actions/issue/issueInvoiceController.js"), /\.\.\.httpRequest\.body, \.\.\.httpRequest\.params/);
  assert.match(files.get("actions/issue/issueInvoiceController.js"), /actor: httpRequest\.user/);
  assert.match(files.get("actions/eligible/eligibleInvoiceController.js"), /validate\(httpRequest\.query\)/);
});

test("action use case, hook and controller factories take exactly what the registry passes", () => {
  const files = new Map(actionFileList(invoiceWithActions()));
  const registry = generateActionRegistry(invoiceWithActions());
  const baseDeps = registry.match(/function baseDeps\(\) \{\n\s+return \{([\s\S]*?)\};/)[1]
    .split("\n").map((l) => l.trim().replace(/[:,].*$/, "")).filter(Boolean);
  const params = (src) => src.match(/module\.exports = function \w+\(\{([\s\S]*?)\}\)/)[1]
    .split(",").map((s) => s.trim()).filter(Boolean);
  const available = new Set([...baseDeps, "hook", "withTransaction", "mongoose", "saleRepository", "saleServices", "saleActions"]);
  for (const [p, src] of files) {
    if (p.endsWith("Controller.js")) {
      assert.deepEqual(params(src), ["run", "validate", "handleControllerError"], p);
    } else {
      for (const name of params(src)) assert.ok(available.has(name), `${p} takes ${name}, which the registry does not pass`);
    }
  }
  assert.ok(!params(files.get("actions/issue/issueInvoice.js")).includes("withTransaction"));
});

test("a module without custom actions has no action files", () => {
  assert.deepEqual(actionFileList({ ...nsA({ name: "tag" }), usesSpecs: {} }), []);
});

test("record use cases keep reserved keys in one const; collection hooks say they must scope themselves", () => {
  const spec = { ...nsA({ name: "invoice", statuses: ["draft", "issued"], customActions: {
    issue: { from: ["draft"], to: "issued", event: "ISSUED" },
    close: { target: "collection", event: "CLOSED" },
  } }), usesSpecs: {} };
  const files = new Map(actionFileList(spec));
  const useCase = files.get("actions/issue/issueInvoice.js");
  assert.equal((useCase.match(/RESERVED_CHANGES = \[/g) || []).length, 1);
  assert.match(useCase, /const RESERVED_CHANGES = \["status", "isArchived", "archivedAt", "archivedBy", "archiveReason"\];/);
  assert.match(files.get("actions/close/close.hook.js"), /its route permission guards[\s\S]*HTTP calls only[\s\S]*skips that[\s\S]*apply any scope rules here/);
  assert.doesNotMatch(files.get("actions/issue/issue.hook.js"), /route permission/);
});

/* ---------- 3.2.0 Task 6: derived tests for custom actions ---------- */

const { generateActionsTest } = require("../generators/tests");

test("the derived validator test covers each action's required input and expects the owner message for owned statuses", () => {
  const src = generateValidatorTest(invoiceWithActions());
  new vm.Script(src);
  assert.match(src, /describe\("validateIssueInvoice", \(\) => \{/);
  assert.match(src, /describe\("validateCancelInvoice", \(\) => \{/);
  assert.match(src, /describe\("validateEligibleInvoice", \(\) => \{/);
  assert.match(src, /it\("accepts a complete cancel request"/);
  assert.match(src, /it\("rejects a cancel request missing reason"/);
  assert.match(src, /it\("rejects an eligible request missing periodFrom"/);
  assert.match(src, /validators\.validateCancelInvoice\(\{ invoiceId: "id-1", \.\.\.rest \}\)\)\.toThrow\(\/reason\/\)/);
  assert.match(src, /validators\.validateEligibleInvoice\(rest\)\)\.toThrow\(\/periodFrom\/\)/);
  assert.match(src, /it\("rejects the owned status issued"[\s\S]*?toThrow\(\/issued is set by the issue action, not directly\/\)/);
  assert.match(src, /it\("rejects the owned status cancelled"[\s\S]*?toThrow\(\/cancelled is set by the cancel action, not directly\/\)/);
  assert.doesNotMatch(src, /set by a business action/);
});

test("the derived validator test keeps the generic message for a managed status no action owns", () => {
  const src = generateValidatorTest({
    ...nsA({
      name: "invoice", fields: { number: "string!" }, statuses: ["draft", "issued", "locked"],
      managedStatuses: ["locked"],
      customActions: { issue: { from: ["draft"], to: "issued", event: "ISSUED" } },
    }),
    usesSpecs: {},
  });
  assert.match(src, /it\("rejects the managed status locked"[\s\S]*?toThrow\(\/set by a business action\/\)/);
  assert.match(src, /it\("rejects the owned status issued"[\s\S]*?toThrow\(\/issued is set by the issue action, not directly\/\)/);
});

test("the derived routes test expects action routes first, in buildMakeRoutes order, and builds with them", () => {
  const src = generateRoutesTest(invoiceWithActions());
  new vm.Script(src);
  const table = src.slice(src.indexOf("const EXPECTED_ROUTES = ["));
  const rows = table.slice(0, table.indexOf("];")).split("\n").slice(1).map((l) => l.trim()).filter(Boolean);
  assert.deepEqual(rows.slice(0, 4), [
    '["get", "/lookup", "invoice:read"],',
    '["get", "/eligible", "invoice:read"],',
    '["patch", "/:invoiceId/issue", "invoice:issue"],',
    '["patch", "/:invoiceId/cancel", "invoice:cancel"],',
  ]);
  assert.equal(rows[4], '["get", "/", "invoice:read"],');
  assert.match(src, /const \{ actionControllers, actionRoutes \} = require\("\.\.\/\.\.\/_generated\/actions"\);/);
  assert.equal((src.match(/actions: actionRoutes,/g) || []).length, 2);
  assert.equal((src.match(/controllers: \{ \.\.\.invoiceControllers, \.\.\.actionControllers \},/g) || []).length, 2);
});

test("the derived events test expects each action event", () => {
  const src = generateEventsTest(invoiceWithActions());
  new vm.Script(src);
  assert.match(src, /toHaveProperty\("ISSUED", "BILLING_INVOICE_ISSUED"\)/);
  assert.match(src, /toHaveProperty\("CANCELLED", "BILLING_INVOICE_CANCELLED"\)/);
});

test("the derived actions test drives each record action's authored use case", () => {
  const src = generateActionsTest(invoiceWithActions());
  new vm.Script(src);
  assert.match(src, /require\("\.\.\/\.\.\/actions\/issue\/issueInvoice"\)/);
  assert.match(src, /require\("\.\.\/\.\.\/actions\/cancel\/cancelInvoice"\)/);
  assert.doesNotMatch(src, /actions\/eligible/);
  assert.match(src, /const \{ makeInvoice \} = require\("\.\.\/\.\.\/entities"\);/);
  assert.match(src, /require\("\.\.\/\.\.\/\.\.\/\.\.\/core"\)/);
  assert.match(src, /assertCanAccessInvoice: \(\) => true/);
  assert.match(src, /describe\("issue", \(\) => \{/);
  assert.match(src, /it\("refuses a record outside its from statuses"/);
  assert.match(src, /name\)\.toBe\("BusinessRuleError"\)/);
  assert.match(src, /it\("writes its to status and set fields and moves version on by one"/);
  assert.match(src, /it\("publishes BILLING_INVOICE_ISSUED once, after the write"/);
  assert.match(src, /it\("rejects a hook status outside its to statuses"/);
  const cancel = src.slice(src.indexOf('describe("cancel"'));
  assert.match(cancel, /withTransaction: async \(_m, work\) => work\(null\)/);
  assert.match(cancel, /mongoose: null/);
  assert.match(cancel, /saleRepository: \{\}/);
  const issue = src.slice(src.indexOf('describe("issue"'), src.indexOf('describe("cancel"'));
  assert.doesNotMatch(issue, /withTransaction/);
});

test("the derived actions test is a single passing case when there are no record actions", () => {
  const src = generateActionsTest({ ...nsA({ name: "tag" }), usesSpecs: {} });
  new vm.Script(src);
  assert.match(src, /describe\("tag custom actions — derived from the spec", \(\) => \{\n  it\("declares no record actions", \(\) => \{/);
  assert.match(src, /const \{ actionRoutes \} = require\("\.\.\/\.\.\/_generated\/actions"\);/);
  assert.match(src, /expect\(actionRoutes\.filter\(\(route\) => route\.target === "record"\)\)\.toEqual\(\[\]\);/);
  assert.doesNotMatch(src, /\(\) => \{\}\);/);
  assert.doesNotMatch(src, /skip/);
});

test("applySpec writes the derived actions test", () => {
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "../commands/generate.js"), "utf8");
  assert.match(src, /\["tests\/_generated\/actions\.test\.js", generateActionsTest\(spec\)\]/);
});

/* ---------- 3.2.0 Task 6 review fixes ---------- */

/** The { action: expected } map the derived events test checks permissions against. */
function expectedActionPermissions(src) {
  const m = src.match(/const expected = (\{[^\n]*\})\[action\];/);
  assert.ok(m, "no expected permission map emitted");
  return JSON.parse(m[1]);
}

const withPermissionOverride = () => ({
  ...nsA({
    name: "invoice", domain: "billing",
    fields: { number: "string!" },
    statuses: ["draft", "issued", "cancelled"],
    customActions: {
      issue: { from: ["draft"], to: "issued", event: "ISSUED" },
      cancel: { to: "cancelled", event: "CANCELLED", permission: "billing:void" },
      eligible: { target: "query" },
      report: { target: "query", permission: "invoice:report" },
    },
  }),
  usesSpecs: {},
});

test("the derived permission test expects the default formula for an action without an override", () => {
  const expected = expectedActionPermissions(generateEventsTest(withPermissionOverride()));
  assert.equal(expected.issue, "invoice:issue");
  assert.equal(expected.eligible, "invoice:read");
});

test("the derived permission test expects an overridden action to equal its override", () => {
  const expected = expectedActionPermissions(generateEventsTest(withPermissionOverride()));
  assert.equal(expected.cancel, "billing:void");
  assert.equal(expected.report, "invoice:report");
});

test("the derived permission test does not read a wrong default back from the normalised spec", () => {
  const spec = withPermissionOverride();
  const tampered = {
    ...spec,
    permissions: { ...spec.permissions, issue: "invoice:wrong" },
    customActions: spec.customActions.map((a) => (a.name === "issue" ? { ...a, permission: "invoice:wrong" } : a)),
  };
  const expected = expectedActionPermissions(generateEventsTest(tampered));
  assert.notEqual(expected.issue, "invoice:wrong");
  assert.equal(expected.issue, "invoice:issue");
});

test("the derived actions test silences the logger around the hook-status rejection only", () => {
  const src = generateActionsTest(invoiceWithActions());
  new vm.Script(src);
  assert.match(src, /\s+logger,\n\} = require\("\.\.\/\.\.\/\.\.\/\.\.\/core"\);/);
  const blocks = src.split('it("rejects a hook status outside its to statuses"').slice(1);
  assert.equal(blocks.length, 2);
  for (const block of blocks) {
    const body = block.slice(0, block.indexOf("\n    });"));
    assert.match(body, /const quiet = jest\.spyOn\(logger, "error"\)\.mockImplementation\(\(\) => \{\}\);/);
    assert.match(body, /\} finally \{\n\s+quiet\.mockRestore\(\);/);
    assert.match(body, /expect\(error\.name\)\.not\.toBe\("BusinessRuleError"\);/);
  }
  assert.equal((src.match(/jest\.spyOn\(logger/g) || []).length, 2);
  assert.match(src, /must be reflected in\n\/\/ the spec \(`uses`\)/);
});

/* ---------- 3.2.0 final wave: action input arrays ---------- */

test("action validators coerce a single value into an array field and refuse an array for a scalar field", () => {
  const { ValidationError } = require("../templates/core/builders/errors/types");
  const v = loadValidators({
    name: "invoice", fields: { number: "string!" }, statuses: ["draft", "cancelled"],
    customActions: {
      tagged: { target: "query", input: { tags: "string[]", counts: "number[]", sale: "objectId(sale)" } },
      cancel: { from: ["draft"], to: "cancelled", input: { sale: "objectId(sale)", reason: "string" }, event: "CANCELLED" },
    },
  });
  assert.deepEqual(v.validateTaggedInvoice({ tags: "a" }), { input: { tags: ["a"] } });
  assert.deepEqual(v.validateTaggedInvoice({ tags: [" a ", "b"], counts: ["1", 2] }), { input: { tags: ["a", "b"], counts: [1, 2] } });
  assert.deepEqual(v.validateTaggedInvoice({ counts: "3" }), { input: { counts: [3] } });
  const hex = "0123456789abcdef01234567";
  for (const call of [
    () => v.validateTaggedInvoice({ sale: [hex] }),
    () => v.validateCancelInvoice({ invoiceId: "i1", sale: [hex] }),
    () => v.validateCancelInvoice({ invoiceId: "i1", reason: ["a", "b"] }),
  ]) {
    assert.throws(call, (error) => error instanceof ValidationError && /must be a single value/.test(error.message));
  }
  assert.throws(() => v.validateTaggedInvoice({ sale: [hex] }), /sale must be a single value/);
  assert.deepEqual(v.validateCancelInvoice({ invoiceId: "i1", sale: hex }), { invoiceId: "i1", input: { sale: hex } });
});

test("swagger and API.md describe an action that declares only to, or only from, without an empty side", () => {
  const spec = {
    ...nsA({
      name: "invoice", fields: { number: "string!" }, statuses: ["draft", "issued", "cancelled"],
      customActions: {
        issue: { from: ["draft"], to: "issued", event: "ISSUED" },
        cancel: { to: "cancelled", event: "CANCELLED" },
        touch: { from: ["draft", "issued"], event: "TOUCHED" },
      },
    }),
    usesSpecs: {},
  };
  const swagger = generateSwagger(spec);
  assert.match(swagger, /description: Moves from draft to issued\. Requires invoice:issue\./);
  assert.match(swagger, /description: Moves to cancelled\. Requires invoice:cancel\./);
  assert.match(swagger, /description: Requires status draft or issued\. Requires invoice:touch\./);
  const doc = generateApiDoc(spec);
  assert.match(doc, /\| `invoice:issue` \| issue — draft → issued \|/);
  assert.match(doc, /\| `invoice:cancel` \| cancel — → cancelled \|/);
  assert.match(doc, /\| `invoice:touch` \| touch — requires status draft or issued \|/);
  assert.match(doc, /\| `invoice:cancel` \| → cancelled \|/);
  assert.match(doc, /\| `invoice:touch` \| requires status draft or issued \|/);
  assert.doesNotMatch(swagger, /Moves from  to|to \./);
  assert.doesNotMatch(doc, /— {2}→| → \|/);
});

test("a transactional hook that uses other modules is told to pass session and correlationId", () => {
  const files = new Map(actionFileList(invoiceWithActions()));
  const cancel = files.get("actions/cancel/cancel.hook.js").replace(/\s*\*\s*/g, " ");
  assert.match(cancel, /pass `session` \(and `correlationId`\) when calling the injected `saleActions`, so their writes join this transaction and their events publish after commit/);
  assert.doesNotMatch(files.get("actions/issue/issue.hook.js"), /pass `session`/);
});

/* ---------- 3.3.0 Task 4: derived reference files, lookup route ---------- */

/** Generated code runs in its own vm realm; compare its values structurally. */
const plain = (value) => JSON.parse(JSON.stringify(value));


const {
  generateReferences,
  generateReferencedBy,
  generateCopySync,
} = require("../generators/references");

const refTarget = (spec, modulePath) => ({
  naming: spec.naming,
  read: spec.permissions.read,
  actions: spec.actions,
  fields: spec.fields,
  refFields: spec.refFields,
  statuses: spec.statuses,
  modulePath,
});

/** A resolved-looking task spec: refs at project (status + copy) and project/milestone (within). */
function taskWithRefs(extra = {}) {
  const client = nsA({ name: "client", fields: { name: "string!" }, statuses: ["active", "inactive", "archived"] });
  const project = nsA({
    name: "project",
    fields: { title: "string!", client: { type: "ref", to: "client", required: true } },
    statuses: ["draft", "active", "closed", "archived"],
  });
  const milestone = nsA({
    name: "milestone",
    fields: { project: { type: "string", parent: true }, title: "string!" },
  }, { modulePath: "project/milestone" });
  const refTargets = {
    project: refTarget(project, "project"),
    "project/milestone": refTarget(milestone, "project/milestone"),
  };
  const raw = {
    name: "task",
    fields: {
      title: "string!",
      project: { type: "ref", to: "project", required: true, status: ["active"], copy: { projectTitle: "title" } },
      milestone: { type: "ref", to: "project/milestone", within: "project" },
      watchers: "ref(user)[]",
    },
  };
  refTargets.user = refTarget(nsA({ name: "user", fields: { fullName: "string!" } }), "user");
  return {
    ...withPaths(nsA(raw, { modulePath: "task", refTargets }), 0),
    modulePath: "task",
    refTargets,
    referencedBy: [],
    ...extra,
  };
}

/** The same project spec a task refers to, with its reverse index filled in. */
function projectReferenced() {
  const task = nsA({ name: "task", fields: { title: "string!", project: "ref(project)!", reviewedProject: "ref(project)" } });
  const milestone = nsA({ name: "milestone", fields: { project: { type: "string", parent: true } } }, { modulePath: "project/milestone" });
  const project = nsA({
    name: "project",
    fields: { title: "string!", client: { type: "ref", to: "client", required: true, copy: { clientName: "name" }, mode: "sync" } },
    statuses: ["draft", "active", "closed", "archived"],
  }, { modulePath: "project", refTargets: { client: refTarget(nsA({ name: "client", fields: { name: "string!" }, statuses: ["active", "archived"] }), "client") } });
  return {
    ...withPaths(project, 0),
    modulePath: "project",
    refTargets: { client: refTarget(nsA({ name: "client", fields: { name: "string!" }, statuses: ["active", "archived"] }), "client") },
    referencedBy: [
      { module: "task", moduleNaming: task.naming, field: "project", array: false, onDelete: "restrict", onArchive: "restrict" },
      { module: "task", moduleNaming: task.naming, field: "reviewedProject", array: false, onDelete: "restrict", onArchive: "allow" },
      { module: "project/milestone", moduleNaming: milestone.naming, field: "project", array: false, onDelete: "restrict", onArchive: "allow" },
    ],
  };
}

const noRefs = () => ({ ...withPaths(nsA({ name: "tag", fields: { label: "string!" } }), 0), modulePath: "tag", refTargets: {}, referencedBy: [] });

test("references.js compiles, requires targets lazily and carries the three refusal messages", () => {
  const src = generateReferences(taskWithRefs());
  new vm.Script(src);
  assert.match(src, /get "project"\(\) \{ return require\("\.\.\/\.\.\/project\/repositories"\)\.projectRepository; \}/);
  assert.match(src, /get "project\/milestone"\(\) \{ return require\("\.\.\/\.\.\/project\/milestone\/repositories"\)\.milestoneRepository; \}/);
  // Nothing outside a getter reaches another module at load time.
  for (const line of src.split("\n")) {
    if (/require\("[^"]*\/repositories"\)/.test(line)) assert.match(line, /^\s*get /, line);
  }
  assert.match(src, /does not exist/);
  assert.match(src, /must be \$\{/);
  assert.match(src, /belongs to/);
});

/** Loads a generated references.js with stub repositories. */
function loadReferences(spec, records = {}, {
  principal = { actor: { userId: "reviewer" }, permissions: ["project:read", "milestone:read"] },
  authorize = () => true,
  current = records,
} = {}) {
  const errors = require("../templates/core/builders/errors/types");
  const calls = [];
  const repoFor = (target, idField) => ({
    findById: async (id) => (current[target] || []).find((r) => id === r[idField]),
    findByIds: async (ids, options) => {
      calls.push({ target, ids: [...ids], options });
      return (records[target] || []).filter((r) => ids.includes(r[idField]));
    },
  });
  const stubs = {
    "../../../core": errors,
    "../../../core/db/fieldPersistence": { principals: { getStore: () => principal } },
    "../../../core/utils/authorize": require("../templates/core/utils/authorize"),
  };
  for (const [target, entry] of Object.entries(spec.refTargets)) {
    stubs[`${target}/policies`] = { [`assertCanAccess${entry.naming.singular}`]: authorize };
    stubs[`${target}/repositories`] = {
      [`${entry.naming.camelSingular}Repository`]: repoFor(target, entry.naming.idField),
    };
  }
  return { ...loadGenerated(generateReferences(spec), stubs), calls };
}

test("resolveReferences checks existence, status and within, and returns copies", async () => {
  const spec = taskWithRefs();
  const records = {
    project: [{ projectId: "p1", status: "active", isArchived: false, title: "Alpha" }, { projectId: "p2", status: "draft", isArchived: false, title: "Beta" }],
    "project/milestone": [{ milestoneId: "m1", project: "p1" }, { milestoneId: "m9", project: "p2" }],
    user: [{ userId: "u1" }],
  };
  const { resolveReferences, calls } = loadReferences(spec, records);

  assert.deepEqual(plain(await resolveReferences({ next: { project: "p1", milestone: "m1", watchers: ["u1"] } })), {
    projectTitle: "Alpha",
  });
  // One query per target, not per ref.
  assert.deepEqual(plain(calls.map((c) => c.target).sort()), ["project", "project/milestone", "user"]);
  assert.equal(calls[0].options.includeArchived, false);
  assert.deepEqual(plain(calls[0].options.projection), { projectId: 1, status: 1, isArchived: 1, title: 1 });

  const fails = async (input, pattern) => {
    const error = await resolveReferences(input).then(() => null, (e) => e);
    assert.ok(error, `expected a refusal for ${JSON.stringify(input)}`);
    assert.equal(error.name, "BusinessRuleError");
    assert.match(error.message, pattern);
    return error;
  };
  const missing = await fails({ next: { project: "p9" } }, /^project reference is unavailable$/);
  assert.deepEqual(plain(missing.details), ["project"]);
  await fails({ next: { project: "p2" } }, /^project p2 must be active \(is draft\)$/);
  await fails({ next: { project: "p1", milestone: "m9" } }, /^milestone m9 belongs to project p2, not p1$/);
  for (const options of [
    { principal: null },
    { principal: { actor: { userId: "reader" }, permissions: ["project:list"] } },
    { principal: { actor: { userId: "machine" }, permissions: ["project:*"], workflowPrincipal: { type: "service" } } },
    { authorize: async () => false },
    { authorize: () => { throw Error("Private policy detail"); } },
    { current: { project: [{ projectId: "p2", status: "active" }] } },
  ]) {
    const guarded = loadReferences(spec, records, options);
    await assert.rejects(() => guarded.resolveReferences({ next: { project: "p2" } }),
      { name: "BusinessRuleError", message: "project reference is unavailable" });
  }
});

test("resolveReferences only checks what a write changes, and empties copies with the ref", async () => {
  const spec = taskWithRefs();
  const records = { project: [{ projectId: "p1", status: "active", isArchived: false, title: "Alpha" }], "project/milestone": [{ milestoneId: "m1", project: "p1" }], user: [] };
  const { resolveReferences, calls } = loadReferences(spec, records);

  const previous = { project: "p1", milestone: "m1", watchers: [], projectTitle: "Alpha" };
  assert.deepEqual(plain(await resolveReferences({ next: { title: "renamed" }, previous })), {});
  assert.deepEqual(plain(calls), [], "an update that touches no ref queries nothing");

  // Clearing the ref clears what it copied; the milestone inside it goes too.
  assert.deepEqual(
    plain(await resolveReferences({ next: { project: null, milestone: null }, previous })),
    { projectTitle: null }
  );
  // Keeping a milestone that is no longer inside this record's project is refused.
  const dangling = await resolveReferences({ next: { project: null }, previous }).then(() => null, (e) => e);
  assert.match(dangling.message, /^milestone m1 belongs to project p1, not null$/);
});

test("resolveReferencesMany batches every item into one query per target and names the failing item", async () => {
  const spec = taskWithRefs();
  const records = { project: [{ projectId: "p1", status: "active", isArchived: false, title: "Alpha" }], "project/milestone": [], user: [] };
  const { resolveReferencesMany, calls } = loadReferences(spec, records);

  assert.deepEqual(plain(await resolveReferencesMany([{ project: "p1" }, { project: "p1" }])), [
    { projectTitle: "Alpha" },
    { projectTitle: "Alpha" },
  ]);
  assert.equal(calls.filter((c) => c.target === "project").length, 1);

  const error = await resolveReferencesMany([{ project: "p1" }, { project: "p7" }]).then(() => null, (e) => e);
  assert.match(error.message, /^project reference is unavailable \(item 1\)$/);
});

test("a module without refs exports no-op reference functions and requires nothing", async () => {
  const src = generateReferences(noRefs());
  new vm.Script(src);
  assert.doesNotMatch(src, /require\(/);
  const { resolveReferences, resolveReferencesMany } = loadGenerated(src);
  assert.deepEqual(plain(await resolveReferences({ next: { label: "x" } })), {});
  assert.deepEqual(plain(await resolveReferencesMany([{}, {}])), [{}, {}]);
});

test("referencedBy counts referrers lazily and refuses delete and restricted archive", async () => {
  const spec = projectReferenced();
  const src = generateReferencedBy(spec);
  new vm.Script(src);
  assert.match(src, /get "task"\(\) \{ return require\("\.\.\/\.\.\/task\/repositories"\)\.taskRepository; \}/);
  assert.match(src, /countWhere/);

  const errors = require("../templates/core/builders/errors/types");
  const counted = [];
  const counts = { "task:project": 3, "task:reviewedProject": 1, "project/milestone:project": 0 };
  const repo = (module) => ({
    countWhere: async (filter, options) => {
      const [field] = Object.keys(filter);
      counted.push({ module, field, id: filter[field], includeArchived: options.includeArchived, session: options.session });
      return counts[`${module}:${field}`];
    },
  });
  const { assertNotReferenced } = loadGenerated(src, {
    "../../../core": errors,
    "task/repositories": { taskRepository: repo("task") },
    "project/milestone/repositories": { milestoneRepository: repo("project/milestone") },
  });

  const error = await assertNotReferenced({ id: "p1", operation: "delete" }).then(() => null, (e) => e);
  assert.equal(error.name, "BusinessRuleError");
  assert.equal(error.message, "project p1 is referenced by 3 tasks (project), 1 tasks (reviewedProject)");
  assert.deepEqual(plain(counted.map((c) => c.includeArchived)), [true, true, true]);

  counted.length = 0;
  const archiveError = await assertNotReferenced({ id: "p1", operation: "archive", session: "s" }).then(() => null, (e) => e);
  assert.equal(archiveError.message, "project p1 is referenced by 3 tasks (project)");
  // Only the onArchive: restrict entry is counted, without archived referrers.
  assert.deepEqual(plain(counted), [{ module: "task", field: "project", id: "p1", includeArchived: false, session: "s" }]);
});

test("a module nothing references gets a no-op assertNotReferenced", async () => {
  const src = generateReferencedBy(noRefs());
  new vm.Script(src);
  assert.doesNotMatch(src, /require\(/);
  const { assertNotReferenced } = loadGenerated(src);
  await assertNotReferenced({ id: "t1", operation: "delete" });
});

test("copySync subscribes to the target's changing events and rewrites the copies once", async () => {
  const spec = projectReferenced();
  const src = generateCopySync(spec);
  new vm.Script(src);

  const published = [];
  const synced = [];
  const clientEvents = {
    CREATED: "CLIENT_CREATED",
    UPDATED: "CLIENT_UPDATED",
    STATUS_CHANGED: "CLIENT_STATUS_CHANGED",
    BULK_UPDATED: "CLIENT_BULK_UPDATED",
    ARCHIVED: "CLIENT_ARCHIVED",
    MERGED: "CLIENT_MERGED",
  };
  const mod = loadGenerated(src, {
    "../../../core": {
      eventsHandler: { publish: (name, event) => published.push([name, event]) },
      makeEvent: (event) => event,
    },
    "client/events": { ClientEvents: clientEvents },
    "../repositories": {
      projectRepository: {
        syncCopies: async (filter, set) => {
          synced.push({ filter, set });
          return { count: synced.length === 1 ? 2 : 0 };
        },
      },
    },
    "../events": { ProjectEvents: { COPIES_SYNCED: "PROJECT_COPIES_SYNCED" } },
  });

  assert.deepEqual(
    plain(mod.subscriptions.map((s) => s.eventName).sort()),
    ["CLIENT_MERGED", "CLIENT_STATUS_CHANGED", "CLIENT_UPDATED"]
  );

  const handle = mod.subscriptions.find((s) => s.eventName === "CLIENT_UPDATED").handle;
  await handle({ actor: { userId: "u1" }, correlationId: "c1", previous: { clientId: "c9", name: "Old" }, entity: { clientId: "c9", name: "New" } });
  assert.deepEqual(plain(synced), [{ filter: { client: "c9" }, set: { clientName: "New" } }]);
  assert.deepEqual(plain(published), [
    ["PROJECT_COPIES_SYNCED", {
      eventName: "PROJECT_COPIES_SYNCED",
      actor: { userId: "u1" },
      entity: null,
      metadata: { field: "client", targetId: "c9", count: 2 },
      correlationId: "c1",
    }],
  ]);

  // Nothing copied changed — no write, no event.
  await handle({ previous: { clientId: "c9", name: "New" }, entity: { clientId: "c9", name: "New" } });
  assert.equal(synced.length, 1);
  // A write that changes nothing publishes nothing.
  await handle({ previous: { clientId: "c9", name: "New" }, entity: { clientId: "c9", name: "Newer" } });
  assert.equal(synced.length, 2);
  assert.equal(published.length, 1);
});

test("an array ref keeps the ids it already held, whatever has become of their targets", async () => {
  // Why `addedOnly` exists (generators/references.js: planFor): the stored
  // ids were checked when they were added, and re-checking them would refuse
  // an unrelated edit because some other target has since gone. Asserted
  // through the outcome, not only through the ids passed: a rule that is
  // only ever measured by the query it makes can be removed without any test
  // noticing the refusal it was preventing.
  const spec = taskWithRefs();
  const records = {
    project: [{ projectId: "p1", status: "active", isArchived: false, title: "Alpha" }],
    "project/milestone": [{ milestoneId: "m1", project: "p1" }],
    // u2 was a watcher and has since been archived or deleted; u3 is new.
    user: [{ userId: "u1" }, { userId: "u3" }],
  };
  const { resolveReferences, calls } = loadReferences(spec, records);
  const previous = { project: "p1", milestone: "m1", watchers: ["u1", "u2"], projectTitle: "Alpha" };

  assert.deepEqual(
    plain(await resolveReferences({ next: { watchers: ["u1", "u2", "u3"] }, previous })),
    {},
    "adding a watcher must not be refused by one that is already stored"
  );
  assert.deepEqual(plain(calls.map((c) => c.ids)), [["u3"]]);

  // An id this write actually adds is still checked.
  const missing = await resolveReferences({
    next: { watchers: ["u1", "u2", "u9"] },
    previous,
  }).then(() => null, (e) => e);
  assert.ok(missing, "an added id that does not exist must be refused");
  assert.match(missing.message, /^watchers u9 does not exist$/);
});

test("copySync never follows an event that cannot have changed a copy, its target's COPIES_SYNCED included", () => {
  const src = generateCopySync(projectReferenced());
  // A target that itself keeps copies in step publishes COPIES_SYNCED. Two
  // modules copying from each other would then rewrite each other forever,
  // so that key is filtered out with the rest — and only a target that
  // actually publishes it can prove the filter still does.
  const clientEvents = {
    CREATED: "CLIENT_CREATED",
    BULK_CREATED: "CLIENT_BULK_CREATED",
    UPDATED: "CLIENT_UPDATED",
    BULK_UPDATED: "CLIENT_BULK_UPDATED",
    STATUS_CHANGED: "CLIENT_STATUS_CHANGED",
    ARCHIVED: "CLIENT_ARCHIVED",
    RESTORED: "CLIENT_RESTORED",
    DELETED: "CLIENT_DELETED",
    COPIES_SYNCED: "CLIENT_COPIES_SYNCED",
  };
  const mod = loadGenerated(src, {
    "../../../core": { eventsHandler: { publish() {} }, makeEvent: (e) => e },
    "client/events": { ClientEvents: clientEvents },
    "../repositories": { projectRepository: {} },
    "../events": { ProjectEvents: { COPIES_SYNCED: "PROJECT_COPIES_SYNCED" } },
  });
  assert.deepEqual(plain(mod.subscriptions.map((s) => s.eventName).sort()), [
    "CLIENT_STATUS_CHANGED",
    "CLIENT_UPDATED",
  ]);
  // Each entry names the ref it belongs to, so the derived test can find a
  // handler without counting on position.
  assert.deepEqual(plain([...new Set(mod.subscriptions.map((s) => s.field))]), ["client"]);
});

test("a sync ref pointing back at its own module asserts the loop it could make", () => {
  // The one case where the target's event names *are* this module's, so
  // "never subscribes to COPIES_SYNCED" can actually fail.
  const raw = {
    name: "task",
    fields: {
      title: "string!",
      parentTask: { type: "ref", to: "task", copy: { parentTitle: "title" }, mode: "sync" },
    },
  };
  const self = nsA(raw, { modulePath: "task" });
  const refTargets = { task: refTarget(self, "task") };
  const spec = {
    ...withPaths(nsA(raw, { modulePath: "task", refTargets }), 0),
    modulePath: "task",
    refTargets,
    referencedBy: [],
  };
  const src = generateReferencesTest(spec);
  new vm.Script(src);
  assert.match(src, /a sync of this module cannot loop/);
  // It reads its own events, not another module's.
  assert.match(generateCopySync(spec), /events: \(\) => require\("\.\.\/events"\)\.TaskEvents/);
});

test("a ref is shape-checked by the entity's field rules, not only by required", () => {
  const spec = taskWithRefs();
  const { taskFieldRules } = loadGenerated(generateFieldRules(spec), {
    "/builders/errors": require("../templates/core/builders/errors/types"),
  });
  const valid = { title: "t", project: "p1", milestone: "m1", watchers: ["u1"] };
  assert.doesNotThrow(() => taskFieldRules(valid));

  // A hook writing `changes.project = 123` is the case this exists for.
  assert.throws(() => taskFieldRules({ ...valid, project: 123 }), /project must be a string id\./);
  assert.throws(() => taskFieldRules({ ...valid, project: { id: "p1" } }), /project must be a string id\./);
  // An optional ref may be absent or cleared, but not malformed.
  assert.doesNotThrow(() => taskFieldRules({ ...valid, milestone: undefined }));
  assert.doesNotThrow(() => taskFieldRules({ ...valid, milestone: null }));
  assert.throws(() => taskFieldRules({ ...valid, milestone: 7 }), /milestone must be a string id\./);
  // An array ref must be a list of ids, not a single one and not a list with
  // a non-id in it.
  assert.throws(() => taskFieldRules({ ...valid, watchers: "u1" }), /watchers must be a string id\./);
  assert.throws(() => taskFieldRules({ ...valid, watchers: ["u1", 2] }), /watchers must be a string id\./);
  assert.doesNotThrow(() => taskFieldRules({ ...valid, watchers: [] }));
});

test("resolveReferences refuses a ref value that is present but is not an id", async () => {
  // Before: a non-string read as UNSET — the copies were nulled, no query was
  // made, and the write went through carrying whatever the value was.
  const spec = taskWithRefs();
  const records = {
    project: [{ projectId: "p1", status: "active", isArchived: false, title: "Alpha" }],
    "project/milestone": [{ milestoneId: "m1", project: "p1" }],
    user: [{ userId: "u1" }],
  };
  const { resolveReferences, calls } = loadReferences(spec, records);

  for (const value of [123, { id: "p1" }, ["p1"], true]) {
    const error = await resolveReferences({ next: { project: value } }).then(() => null, (e) => e);
    assert.ok(error, `expected a refusal for ${JSON.stringify(value)}`);
    assert.equal(error.name, "BusinessRuleError");
    assert.match(error.message, /^project must be a string id$/);
    assert.deepEqual(plain(error.details), ["project"]);
  }
  for (const value of ["u1", [7], [{}]]) {
    const error = await resolveReferences({ next: { watchers: value } }).then(() => null, (e) => e);
    assert.ok(error, `expected a refusal for watchers ${JSON.stringify(value)}`);
    assert.match(error.message, /^watchers must be a string id$/);
  }
  assert.deepEqual(plain(calls), [], "nothing malformed is ever queried");

  // Clearing is still clearing, and a bulk item names its index.
  assert.deepEqual(
    plain(await resolveReferences({ next: { project: null }, previous: { project: "p1", projectTitle: "Alpha" } })),
    { projectTitle: null }
  );
  const { resolveReferencesMany } = loadReferences(spec, records);
  const bulk = await resolveReferencesMany([{ project: "p1" }, { project: 9 }]).then(() => null, (e) => e);
  assert.match(bulk.message, /^project must be a string id \(item 1\)$/);
});

test("a module without a sync ref subscribes to nothing", () => {
  const src = generateCopySync(taskWithRefs());
  new vm.Script(src);
  assert.deepEqual(plain(loadGenerated(src).subscriptions), []);
});

test("COPIES_SYNCED is an event of a module with a sync ref only", () => {
  assert.match(generateEvents(projectReferenced()), /COPIES_SYNCED: "PROJECT_COPIES_SYNCED"/);
  assert.doesNotMatch(generateEvents(taskWithRefs()), /COPIES_SYNCED/);
});

test("the schema stores refs as indexed strings and indexes the display field", () => {
  const src = generateSchema(taskWithRefs());
  new vm.Script(src);
  assert.match(src, /project: \{ type: String, required: true, index: true \},/);
  assert.match(src, /watchers: \{ type: \[String\], index: true, default: \[\] \},/);
  assert.match(src, /projectTitle: \{ type: String, trim: true \},/);
  assert.match(src, /schema\.index\(\{ title: 1 \}\);/);
});

test("validators coerce ref ids and refuse anything that is not one", () => {
  const v = loadValidators({
    name: "task",
    fields: { title: "string!", project: "ref(project)!", watchers: "ref(user)[]" },
  });
  assert.deepEqual(v.validateCreateTask({ title: "t", project: " p1 ", watchers: [" u1 "] }), {
    title: "t",
    project: "p1",
    watchers: ["u1"],
  });
  assert.throws(() => v.validateCreateTask({ title: "t", project: 7 }), /project must be a string id\./);
  assert.throws(() => v.validateCreateTask({ title: "t", project: { id: "p1" } }), /project must be a string id\./);
  assert.throws(() => v.validateCreateTask({ title: "t", project: "p1", watchers: "u1" }), /watchers must be a string id\./);
  assert.throws(() => v.validateCreateTask({ title: "t", project: "p1", watchers: [7] }), /watchers must be a string id\./);
  assert.throws(() => v.validateUpdateTask({ taskId: "t1", project: 7 }), /project must be a string id\./);
  // Clearing an optional ref stays possible.
  assert.deepEqual(v.validateUpdateTask({ taskId: "t1", project: null }), { taskId: "t1", project: null });
});

test("a module without refs generates the same validators as before", () => {
  const before = generateValidators(SPEC);
  assert.doesNotMatch(before, /string id/);
});

test("every module gets a /lookup route with its read permission", () => {
  const src = generateActionRegistry(taskWithRefs());
  new vm.Script(src);
  assert.match(src, /\{ key: "lookupTasks", name: "lookup", target: "query", method: "get", path: "lookup", permission: "task:read" \}/);
  assert.match(src, /buildMakeLookup/);
  assert.match(src, /Tasks lookup completed\./);
  assert.match(src, /actionControllers = Object\.freeze\(\{\n\s+lookupTasks:/);
  // Routed before any custom action.
  const withAction = generateActionRegistry(invoiceWithActions());
  assert.ok(withAction.indexOf('key: "lookupInvoices"') < withAction.indexOf('key: "issueInvoice"'));
});

test("a module without a read permission gets no lookup route", () => {
  const spec = { ...nsA({ name: "tag", actions: ["create"] }), corePath: "../../../core", usesSpecs: {} };
  const src = generateActionRegistry(spec);
  assert.doesNotMatch(src, /lookup/);
  assert.match(src, /actionRoutes = Object\.freeze\(\[\]\)/);
});

test("lookup is reserved as a custom action path", () => {
  const { RESERVED_ACTION_PATHS } = require("../utils/customActions");
  assert.ok(RESERVED_ACTION_PATHS.includes("lookup"));
  assert.throws(
    () => nsA({ name: "invoice", statuses: ["draft", "issued"], customActions: { pick: { target: "query", path: "lookup" } } }),
    /path "lookup" is reserved/
  );
});

test("the derived routes test expects the lookup route", () => {
  assert.match(generateRoutesTest(taskWithRefs()), /\["get", "\/lookup", "task:read"\],/);
});

test("the lookup controller passes ids and q through and answers the standard envelope", async () => {
  const src = generateActionRegistry(taskWithRefs());
  const built = [];
  const { actionControllers, actionServices } = loadGenerated(src, {
    "../../../core": {
      buildMakeLookup: (deps) => {
        built.push(deps);
        return async ({ actor, input }) => ({ data: [{ id: input.ids, label: input.q, actor }] });
      },
      enforcePolicy: () => true,
      handleControllerError: (error) => ({ statusCode: 422, body: { message: error.message } }),
    },
    "../repositories": { taskRepository: { name: "repo" } },
    "../policies": { assertCanAccessTask: () => true },
  });

  const response = await actionControllers.lookupTasks({
    query: { ids: "a,b", q: "al", junk: "x" },
    user: { userId: "u1" },
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.message, "Tasks lookup completed.");
  assert.deepEqual(plain(response.body.data), [{ id: "a,b", label: "al", actor: { userId: "u1" } }]);
  // Built once, from the module's own repository, policy and display fields.
  assert.equal(built.length, 1);
  assert.equal(built[0].repository.name, "repo");
  assert.deepEqual(plain(built[0].display), ["title"]);
  assert.equal(built[0].idField, "taskId");
  // A `uses` caller reaches the same lookup without a request.
  assert.deepEqual(plain(await actionServices.lookupTasks({ input: { q: "al" } })), {
    data: [{ label: "al", actor: null }],
  });
});

/** A task whose milestones are a list inside its project. */
function taskWithArrayWithin() {
  const project = nsA({
    name: "project",
    fields: { title: "string!" },
    statuses: ["draft", "active", "closed", "archived"],
  });
  const milestone = nsA(
    { name: "milestone", fields: { project: { type: "string", parent: true }, title: "string!" } },
    { modulePath: "project/milestone" }
  );
  const refTargets = {
    project: refTarget(project, "project"),
    "project/milestone": refTarget(milestone, "project/milestone"),
  };
  const raw = {
    name: "task",
    fields: {
      title: "string!",
      project: { type: "ref", to: "project", required: true, copy: { projectTitle: "title" } },
      milestones: { type: "ref", to: "project/milestone", array: true, within: "project" },
    },
  };
  return {
    ...withPaths(nsA(raw, { modulePath: "task", refTargets }), 0),
    modulePath: "task",
    refTargets,
    referencedBy: [],
  };
}

test("moving the within partner re-checks every id an array ref already holds", async () => {
  const spec = taskWithArrayWithin();
  const records = {
    project: [
      { projectId: "p1", status: "active", isArchived: false, title: "Alpha" },
      { projectId: "p2", status: "active", isArchived: false, title: "Beta" },
    ],
    "project/milestone": [
      { milestoneId: "m1", project: "p1" },
      { milestoneId: "m2", project: "p2" },
      { milestoneId: "m3", project: "p2" },
    ],
  };
  const { resolveReferences, calls } = loadReferences(spec, records);
  const previous = { project: "p1", milestones: ["m1"], projectTitle: "Alpha" };

  // The array is untouched, but its ids are no longer inside the new project.
  const stale = await resolveReferences({ next: { project: "p2" }, previous }).then(() => null, (e) => e);
  assert.ok(stale, "a stale milestone must be refused");
  assert.match(stale.message, /^milestones m1 belongs to project p1, not p2$/);

  // Adding one that *is* inside the new project does not excuse the old one.
  const mixed = await resolveReferences({
    next: { project: "p2", milestones: ["m1", "m2"] },
    previous,
  }).then(() => null, (e) => e);
  assert.match(mixed.message, /^milestones m1 belongs to project p1, not p2$/);

  // Moving every milestone along with the project is allowed.
  assert.deepEqual(
    plain(await resolveReferences({ next: { project: "p2", milestones: ["m2"] }, previous })),
    { projectTitle: "Beta" }
  );

  // With the partner unchanged, only the ids this write adds are checked.
  calls.length = 0;
  await resolveReferences({
    next: { milestones: ["m2", "m3"] },
    previous: { project: "p2", milestones: ["m2"] },
  });
  const milestoneCall = calls.find((c) => c.target === "project/milestone");
  assert.deepEqual(plain(milestoneCall.ids), ["m3"]);
});

test("a ref left unset on create contributes no copies and no query", async () => {
  const client = nsA({ name: "client", fields: { name: "string!" } });
  const refTargets = { client: refTarget(client, "client") };
  const spec = {
    ...withPaths(
      nsA(
        {
          name: "task",
          fields: {
            title: "string!",
            client: { type: "ref", to: "client", copy: { clientName: "name" } },
          },
        },
        { modulePath: "task", refTargets }
      ),
      0
    ),
    modulePath: "task",
    refTargets,
    referencedBy: [],
  };
  const { resolveReferences, resolveReferencesMany, calls } = loadReferences(spec, { client: [] });

  assert.deepEqual(plain(await resolveReferences({ next: { title: "t" } })), {});
  assert.deepEqual(plain(await resolveReferencesMany([{ title: "a" }, { title: "b" }])), [{}, {}]);
  assert.deepEqual(plain(calls), [], "nothing to look up");
});

test("copy on an array ref is refused at load", () => {
  assert.throws(
    () => nsA({ name: "task", fields: { watchers: { type: "ref", to: "user", array: true, copy: { names: "fullName" } } } }),
    /field "watchers": copy is not allowed on an array ref\./
  );
});

/* ---------- 3.3.0 Task 5: the checks wired into use cases and actions ---------- */

const { actionFileList: actionFileList5 } = require("../generators/actionFiles");

/** A task spec with refs, its reverse index filled in so both checks apply. */
function taskReferenced() {
  const subtask = nsA({ name: "subtask", fields: { task: "ref(task)!" } });
  return taskWithRefs({
    referencedBy: [
      { module: "subtask", moduleNaming: subtask.naming, field: "task", array: false, onDelete: "restrict", onArchive: "restrict" },
    ],
  });
}

test("create resolves references before the entity is built and merges the copies", () => {
  const src = useCaseList(taskWithRefs()).find((u) => u.export === "createTask").source;
  assert.match(src, /const copies = await resolveReferences\(\{ next: data \}\);/);
  assert.match(src, /const entity = makeTask\(\{ \.\.\.data, \.\.\.copies, createdBy: actor, lastModifiedBy: actor \}\);/);
  // The check runs before anything is constructed or written.
  assert.ok(src.indexOf("resolveReferences({") < src.indexOf("makeTask({"), "checked before construction");
  assert.ok(src.indexOf("resolveReferences({") < src.indexOf("taskRepository.create"), "checked before the write");
  assert.match(src, /^  resolveReferences,$/m, "receives resolveReferences");
});

test("bulk create resolves every item's references in one batch", () => {
  const src = useCaseList({ ...taskWithRefs(), bulk: true }).find((u) => u.export === "createTasks").source;
  assert.match(src, /const copies = await resolveReferencesMany\(items\);/);
  assert.match(src, /items\.map\(\(data, index\) =>/);
  assert.match(src, /\.\.\.copies\[index\],/);
  assert.ok(src.indexOf("resolveReferencesMany(items)") < src.indexOf("taskRepository.createMany"));
});

test("update checks the record as it will be and applies the copies with the changes", () => {
  const src = useCaseList(taskWithRefs()).find((u) => u.export === "updateTask").source;
  assert.match(
    src,
    /const copies = await resolveReferences\(\{ next: \{ \.\.\.previous, \.\.\.changes \}, previous \}\);/
  );
  assert.match(src, /const applied = \{ \.\.\.changes, \.\.\.copies \};/);
  assert.match(src, /makeTask\(previous\)\.update\(applied, actor\)/);
  assert.match(src, /changes: applied,/, "the event carries what was applied");
  // Policy first, then the reference checks, then the write (3.2.0 order kept).
  assert.ok(src.indexOf("enforcePolicy(") < src.indexOf("resolveReferences({"));
  assert.ok(src.indexOf("resolveReferences({") < src.indexOf("taskRepository.updateById"));
});

test("archive and delete refuse a record other modules still reference", () => {
  const cases = useCaseList({ ...taskReferenced(), bulk: true });
  for (const [name, operation] of [["archiveTask", "archive"], ["deleteTask", "delete"]]) {
    const src = cases.find((u) => u.export === name).source;
    assert.match(src, new RegExp(`await assertNotReferenced\\(\\{ id: taskId, operation: "${operation}" \\}\\);`), name);
    assert.match(src, /^  assertNotReferenced,$/m, `${name} receives assertNotReferenced`);
    assert.ok(src.indexOf("enforcePolicy(") < src.indexOf("assertNotReferenced({"), `${name}: policy first`);
    assert.ok(
      src.indexOf("assertNotReferenced({") < src.indexOf(operation === "archive" ? "makeTask(previous).archive" : "taskRepository.deleteById"),
      `${name}: checked before the write`
    );
  }
  // The bulk variants go through the single use case, so they inherit the check.
  for (const name of ["archiveTasks", "deleteTasks"]) {
    const src = cases.find((u) => u.export === name).source;
    assert.doesNotMatch(src, /assertNotReferenced/, name);
    assert.match(src, new RegExp(`await ${name.replace(/s$/, "")}\\(`), name);
  }
  // restore never refuses: the record was already referenced while archived.
  assert.doesNotMatch(cases.find((u) => u.export === "restoreTask").source, /assertNotReferenced/);
});

test("the barrel requires the derived reference files and injects them", () => {
  const src = generateUseCaseIndex({ ...taskReferenced(), bulk: true });
  assert.match(src, /const \{ resolveReferences, resolveReferencesMany \} = require\("\.\.\/_generated\/references"\);/);
  assert.match(src, /const \{ assertNotReferenced \} = require\("\.\.\/_generated\/referencedBy"\);/);
  assert.match(src, /const baseDeps = \{[^}]*\n  resolveReferences,\n  resolveReferencesMany,\n  assertNotReferenced,/);
  new vm.Script(src);
  for (const uc of useCaseList({ ...taskReferenced(), bulk: true })) new vm.Script(uc.source, { filename: uc.file });
});

test("a module with no relations emits none of the calls and no requires", () => {
  const spec = { ...noRefs(), bulk: true };
  for (const uc of useCaseList(spec)) {
    assert.doesNotMatch(uc.source, /resolveReferences|assertNotReferenced/, uc.file);
  }
  const index = generateUseCaseIndex(spec);
  assert.doesNotMatch(index, /_generated\/references|_generated\/referencedBy/);
  assert.doesNotMatch(index, /resolveReferences|assertNotReferenced/);
});

test("a module referenced only with onDelete: allow and onArchive: allow gets no guard", () => {
  const subtask = nsA({ name: "subtask", fields: { task: { type: "ref", to: "task", onDelete: "allow" } } });
  const spec = taskWithRefs({
    referencedBy: [
      { module: "subtask", moduleNaming: subtask.naming, field: "task", array: false, onDelete: "allow", onArchive: "allow" },
    ],
  });
  for (const uc of useCaseList(spec)) assert.doesNotMatch(uc.source, /assertNotReferenced/, uc.file);
  assert.doesNotMatch(generateUseCaseIndex(spec), /referencedBy/);
});

test("a sub-module create checks its parent through the reference checks, not a hand-rolled helper", () => {
  const project = nsA({ name: "project", fields: { title: "string!" } });
  const refTargets = { project: refTarget(project, "project") };
  const spec = {
    ...withPaths(
      nsA({ name: "milestone", fields: { project: { type: "string", required: true, parent: true }, title: "string" } }, {
        modulePath: "project/milestone",
        refTargets,
      }),
      1
    ),
    parentSpec: project,
    modulePath: "project/milestone",
    refTargets,
    referencedBy: [],
    bulk: true,
  };
  const cases = useCaseList(spec);
  const create = cases.find((u) => u.export === "createMilestone").source;
  assert.doesNotMatch(create, /assertParentExists/);
  assert.doesNotMatch(create, /projectRepository/);
  assert.match(create, /const copies = await resolveReferences\(\{ next: data \}\);/);
  const many = cases.find((u) => u.export === "createMilestones").source;
  assert.doesNotMatch(many, /assertParentExists/);
  assert.match(many, /await resolveReferencesMany\(items\)/);
  const index = generateUseCaseIndex(spec);
  assert.doesNotMatch(index, /projectRepository/);
  assert.doesNotMatch(index, /\.\.\.baseDeps, projectRepository/);
  new vm.Script(index);
});

/** The same task spec, with a record action that moves its `project` ref. */
function taskWithAction() {
  const base = taskReferenced();
  return {
    ...base,
    ...nsA(
      {
        name: "task",
        fields: {
          title: "string!",
          project: { type: "ref", to: "project", required: true, status: ["active"], copy: { projectTitle: "title" } },
          milestone: { type: "ref", to: "project/milestone", within: "project" },
          watchers: "ref(user)[]",
        },
        customActions: { reassign: { input: { project: "string!" }, set: { project: "input.project" }, event: "REASSIGNED" } },
      },
      { modulePath: "task", refTargets: base.refTargets }
    ),
    corePath: base.corePath,
    modulesPath: base.modulesPath,
    dbPath: base.dbPath,
    modulePath: "task",
    refTargets: base.refTargets,
    referencedBy: base.referencedBy,
    usesSpecs: {},
  };
}

test("a record action re-checks a reference its hook changed", () => {
  const files = actionFileList5(taskWithAction());
  const useCase = files.find(([p]) => p.endsWith("reassignTask.js"))[1];
  assert.match(useCase, /const REF_FIELDS = \["project", "milestone", "watchers"\];/);
  assert.match(
    useCase,
    /Object\.assign\(\s*changes,\s*await resolveReferences\(\{ next: \{ \.\.\.previous, \.\.\.changes \}, previous, session \}\)\s*\);/
  );
  assert.match(useCase, /resolveReferences,/, "the factory takes resolveReferences");
  // After the reserved-changes guard, before the entity is built.
  assert.ok(useCase.indexOf("RESERVED_CHANGES.includes") < useCase.indexOf("resolveReferences({"));
  assert.ok(useCase.indexOf("resolveReferences({") < useCase.indexOf("makeTask(previous).update"));
  new vm.Script(useCase);
});

test("a record action on a module with no refs is unchanged", () => {
  const spec = {
    ...nsA({ name: "tag", fields: { label: "string!" }, customActions: { touch: { event: "TOUCHED" } } }),
    usesSpecs: {},
    referencedBy: [],
  };
  const useCase = actionFileList5(spec).find(([p]) => p.endsWith("touchTag.js"))[1];
  assert.doesNotMatch(useCase, /resolveReferences|REF_FIELDS/);
});

test("the action registry injects the reference functions only when they do something", () => {
  const withRefs = generateActionRegistry(taskWithAction());
  assert.match(withRefs, /const references = require\("\.\/references"\);/);
  assert.match(withRefs, /const \{ assertNotReferenced \} = require\("\.\/referencedBy"\);/);
  assert.match(withRefs, /resolveReferences: references\.resolveReferences,/);
  assert.match(withRefs, /resolveReferencesMany: references\.resolveReferencesMany,/);
  assert.match(withRefs, /assertNotReferenced,/);
  new vm.Script(withRefs);

  const plainRegistry = generateActionRegistry({
    ...nsA({ name: "tag", fields: { label: "string!" }, customActions: { touch: { event: "TOUCHED" } } }),
    corePath: "../../../core",
    usesSpecs: {},
    referencedBy: [],
  });
  assert.doesNotMatch(plainRegistry, /resolveReferences|assertNotReferenced/);
});

test("a sub-module create refuses a missing parent through the derived reference checks", async () => {
  const errors = require("../templates/core/builders/errors/types");
  const project = nsA({ name: "project", fields: { title: "string!" } });
  const refTargets = { project: refTarget(project, "project") };
  const spec = {
    ...withPaths(
      nsA({ name: "milestone", fields: { project: { type: "string", required: true, parent: true }, title: "string" } }, {
        modulePath: "project/milestone",
        refTargets,
      }),
      1
    ),
    parentSpec: project,
    modulePath: "project/milestone",
    refTargets,
    referencedBy: [],
  };
  const { resolveReferences, calls } = loadReferences(spec, { project: [{ projectId: "p1", title: "One" }] });
  const source = useCaseList(spec).find((u) => u.export === "createMilestone").source;
  const m = { exports: {} };
  new Function("module", "exports", source)(m, m.exports);
  const writes = [];
  const createMilestone = m.exports({
    milestoneRepository: { create: async (x) => { writes.push(x); return x; } },
    makeMilestone: (x) => ({ toObject: () => x }),
    eventsHandler: { publish() {} },
    MilestoneEvents: { CREATED: "C" },
    makeEvent: (e) => e,
    resolveReferences,
    handleServiceError: (error) => { throw error; },
  });

  await assert.rejects(
    () => createMilestone({ actor: { userId: "u" }, data: { project: "p9", title: "t" } }),
    (error) => error instanceof errors.BusinessRuleError && /project p9 does not exist/.test(error.message)
  );
  assert.deepEqual(writes, [], "nothing was written for a parent that does not exist");

  // A query operator is never passed to the lookup, so it cannot probe.
  await createMilestone({ actor: { userId: "u" }, data: { project: "p1", title: "t" } });
  assert.deepEqual(plain(calls.map((c) => c.ids)), [["p9"], ["p1"]]);
  assert.equal(writes.length, 1);
});

/* ---------- 3.3.0 Task 5 review: inputOnly refs, and what create checks ---------- */

test("inputOnly is refused on a ref, however the ref is declared", () => {
  for (const field of [
    { type: "ref", to: "project", inputOnly: true },
    { type: "ref", to: "project", array: true, inputOnly: true },
    { type: "string", parent: true, inputOnly: true },
  ]) {
    assert.throws(
      () => nsA({ name: "task", fields: { project: field } }),
      (error) => error.message === 'field "project": inputOnly is not allowed on a ref.',
      JSON.stringify(field)
    );
  }
  // A non-ref field may still be inputOnly (a plaintext password).
  assert.ok(nsA({ name: "user", fields: { password: { type: "string", inputOnly: true } } }));
});

test("create checks the whole validated input, not what is left after inputOnly is stripped", () => {
  const client = nsA({ name: "client", fields: { name: "string!" } });
  const refTargets = { client: refTarget(client, "client") };
  const spec = {
    ...withPaths(
      nsA(
        {
          name: "task",
          fields: {
            title: "string!",
            password: { type: "string", inputOnly: true },
            client: { type: "ref", to: "client", copy: { clientName: "name" } },
          },
        },
        { modulePath: "task", refTargets }
      ),
      0
    ),
    modulePath: "task",
    refTargets,
    referencedBy: [],
    bulk: true,
  };
  const create = useCaseList(spec).find((u) => u.export === "createTask").source;
  // `data`, never `persistable`: bulk create checks its items as they
  // arrived, and the two paths must agree about what a write refers to.
  assert.match(create, /const copies = await resolveReferences\(\{ next: data \}\);/);
  assert.doesNotMatch(create, /resolveReferences\(\{ next: persistable \}\)/);
  // The entity is still built from what is persistable, plus the copies.
  assert.match(create, /const \{ password, \.\.\.persistable \} = data;/);
  assert.match(create, /makeTask\(\{ \.\.\.persistable, \.\.\.copies, createdBy: actor, lastModifiedBy: actor \}\)/);
  // The check runs after the strip (so `data` is still whole) and before
  // anything is constructed.
  assert.ok(create.indexOf("...persistable } = data;") < create.indexOf("resolveReferences({"));
  assert.ok(create.indexOf("resolveReferences({") < create.indexOf("makeTask({"));

  const many = useCaseList(spec).find((u) => u.export === "createTasks").source;
  assert.match(many, /await resolveReferencesMany\(items\)/);
  assert.match(many, /makeTask\(\{ \.\.\.persistable, \.\.\.copies\[index\], createdBy: actor, lastModifiedBy: actor \}\)/);
  for (const uc of useCaseList(spec)) new vm.Script(uc.source, { filename: uc.file });
});

/* ---------- 3.3.0 Task 6: derived documentation and reference tests ---------- */

const { referencesTable, referencedByTable } = require("../generators/docs");
const { lookupAction } = require("../utils/customActions");

/** A project spec whose client ref copies a synced label, and which tasks refer to. */
function projectWithSyncAndReferrers() {
  const client = nsA({
    name: "client",
    fields: { name: "string!" },
    statuses: ["active", "inactive", "archived"],
  });
  const task = nsA({ name: "task", fields: { title: "string!", project: "ref(project)!" } });
  const refTargets = { client: refTarget(client, "client") };
  const project = nsA(
    {
      name: "project",
      fields: {
        title: "string!",
        client: {
          type: "ref",
          to: "client",
          required: true,
          status: ["active"],
          copy: { clientName: "name" },
          mode: "sync",
        },
      },
      statuses: ["draft", "active", "closed", "archived"],
    },
    { modulePath: "project", refTargets }
  );
  return {
    ...withPaths(project, 0),
    modulePath: "project",
    refTargets,
    referencedBy: [
      {
        module: "task",
        moduleNaming: task.naming,
        field: "project",
        array: false,
        onDelete: "restrict",
        onArchive: "restrict",
      },
    ],
  };
}

/** The `components.schemas` map from a generated OpenAPI file (it is JSON). */
function swaggerSchemas(source) {
  const block = source
    .split("\n\n")
    .find((chunk) => chunk.includes('"components"'));
  const json = block
    .split("\n")
    .filter((line) => !/^\/\*\*$|^ \* @swagger$|^ \*\/$/.test(line))
    .map((line) => line.replace(/^ \* ?/, ""))
    .join("\n");
  return JSON.parse(json).components.schemas;
}

test("a ref is documented as a string carrying x-kimepop-ref, with no misleading example", () => {
  const sw = generateSwagger(taskWithRefs());
  const schemas = swaggerSchemas(sw);

  assert.deepEqual(schemas.Task.properties.project, {
    type: "string",
    "x-kimepop-ref": "project",
    description: "projectId of a project",
  });
  // A sub-module target is named by its module path, and the description by
  // its own entity — not by the path.
  assert.deepEqual(schemas.Task.properties.milestone, {
    type: "string",
    "x-kimepop-ref": "project/milestone",
    description: "milestoneId of a milestone",
  });
  // An array ref is an array of such strings.
  assert.deepEqual(schemas.Task.properties.watchers, {
    type: "array",
    items: { type: "string", "x-kimepop-ref": "user", description: "userId of an user" },
  });
  // Requests carry the ref, so a client can set it.
  assert.ok(schemas.CreateTaskRequest.properties.project);
  assert.ok(schemas.UpdateTaskRequest.properties.project);
});

test("a copy field is readOnly in the record schema and absent from request schemas", () => {
  const sw = generateSwagger(taskWithRefs());
  const schemas = swaggerSchemas(sw);

  assert.equal(schemas.Task.properties.projectTitle.readOnly, true);
  assert.equal(schemas.Task.properties.projectTitle.type, "string");
  assert.ok(!("projectTitle" in schemas.CreateTaskRequest.properties));
  assert.ok(!("projectTitle" in schemas.UpdateTaskRequest.properties));
});

test("every module with a read permission documents GET /lookup and its item schema", () => {
  const sw = generateSwagger(taskWithRefs());
  assert.match(sw, /\/api\/v1\/tasks\/lookup:/);
  assert.match(sw, /operationId: lookupTasks/);
  assert.match(sw, /in: query, name: ids/);
  assert.match(sw, /in: query, name: q/);
  // q searches the first display field only; the label joins all of them.
  assert.match(sw, /name: q, [^\n]*description: 'Case-insensitive prefix of the first display field \(`\w+`\);/);
  assert.match(sw, /items: \{ \$ref: '#\/components\/schemas\/TaskLookupItem' \}/);
  assert.match(sw, /Requires task:read\./);

  const schemas = swaggerSchemas(sw);
  // Named per module so merging every module's components cannot let one
  // module's status enum overwrite another's; `title` keeps the shared name.
  assert.equal(schemas.TaskLookupItem.title, "LookupItem");
  assert.deepEqual(Object.keys(schemas.TaskLookupItem.properties), ["id", "label", "isArchived"]);
  // With statuses, the item carries the enum.
  const withStatuses = swaggerSchemas(generateSwagger(projectWithSyncAndReferrers()));
  assert.deepEqual(withStatuses.ProjectLookupItem.properties.status, {
    type: "string",
    enum: ["draft", "active", "closed", "archived"],
  });
});

test("an array copy field is documented read-only as a whole, not per item", () => {
  // A copy field takes its source field's type, so a copy of an array field
  // is an array. readOnly/writeOnly on the items said "a writable array of
  // read-only strings", which is the opposite of what a server-owned copy is.
  const client = nsA({ name: "client", fields: { name: "string!", tags: "string[]" } });
  const refTargets = { client: refTarget(client, "client") };
  const spec = {
    ...withPaths(
      nsA(
        {
          name: "project",
          fields: {
            title: "string!",
            secrets: { type: "string", array: true, inputOnly: true },
            client: { type: "ref", to: "client", required: true, copy: { clientTags: "tags" } },
          },
        },
        { modulePath: "project", refTargets }
      ),
      0
    ),
    modulePath: "project",
    refTargets,
    referencedBy: [],
  };
  const schemas = swaggerSchemas(generateSwagger(spec));
  const tags = schemas.Project.properties.clientTags;
  assert.equal(tags.type, "array");
  assert.equal(tags.readOnly, true);
  assert.ok(!("readOnly" in tags.items), "readOnly belongs on the array, not its items");

  const secrets = schemas.CreateProjectRequest.properties.secrets;
  assert.equal(secrets.type, "array");
  assert.equal(secrets.writeOnly, true);
  assert.ok(!("writeOnly" in secrets.items), "writeOnly belongs on the array, not its items");
});

test("a module with no read permission documents no lookup", () => {
  const spec = withPaths(nsA({ name: "tag", actions: ["create"], fields: { label: "string!" } }));
  assert.equal(lookupAction(spec), null);
  assert.doesNotMatch(generateSwagger(spec), /lookup/);
});

test("API.md carries the References and Referenced by tables and the lookup route", () => {
  const doc = generateApiDoc(taskWithRefs());
  assert.match(doc, /\| Field \| Target \| Many \| Checks \| Copies \| On delete \| On archive \|/);
  assert.match(doc, /\| `project` \| `project` \| no \| exists, status `active` \| `projectTitle` ← `title` \(snapshot\) \| restrict \| allow \|/);
  assert.match(doc, /\| `milestone` \| `project\/milestone` \| no \| exists, within `project` \| — \| restrict \| allow \|/);
  assert.match(doc, /\| `watchers` \| `user` \| yes \| exists \| — \| restrict \| allow \|/);
  assert.match(doc, /\| GET \| `\/api\/v1\/tasks\/lookup` \| `task:read` \|/);
  // The Fields table names the target too, and marks the copy as copied.
  assert.match(doc, /\| `project` \| ref \| yes \| → `project` \|/);
  assert.match(doc, /\| `projectTitle` \| string \| no \| copied from `project\.title` \|/);

  const referenced = generateApiDoc(projectWithSyncAndReferrers());
  assert.match(referenced, /\| Module \| Field \| On delete \| On archive \|/);
  assert.match(referenced, /\| `task` \| `project` \| restrict \| restrict \|/);
  // The refusal example uses this module's own labels.
  assert.match(referenced, /project <id> is referenced by 14 tasks/);
  assert.match(referenced, /`clientName` ← `name` \(sync\)/);
});

test("both reference tables are omitted when the spec declares no relations", () => {
  assert.equal(referencesTable(SPEC), "");
  assert.equal(referencedByTable(SPEC), "");
  const doc = generateApiDoc(SPEC);
  assert.doesNotMatch(doc, /## References/);
  assert.doesNotMatch(doc, /## Referenced by/);
});

test("a check: false ref documents that nothing is checked", () => {
  const refTargets = { legacy: refTarget(nsA({ name: "legacy", fields: { code: "string!" } }), "legacy") };
  const spec = {
    ...withPaths(
      nsA(
        { name: "task", fields: { title: "string!", external: { type: "ref", to: "legacy", check: false } } },
        { modulePath: "task", refTargets }
      ),
      0
    ),
    modulePath: "task",
    refTargets,
    referencedBy: [],
  };
  assert.match(referencesTable(spec), /\| `external` \| `legacy` \| no \| none \(`check: false`\) \| — \| restrict \| allow \|/);
});

test("a referenced-by section that restricts nothing says the references dangle", () => {
  const spec = projectWithSyncAndReferrers();
  const allowing = {
    ...spec,
    referencedBy: spec.referencedBy.map((entry) => ({
      ...entry,
      onDelete: "allow",
      onArchive: "allow",
    })),
  };
  assert.match(referencedByTable(allowing), /the references are simply left dangling/);
  assert.doesNotMatch(referencedByTable(allowing), /is referenced by/);
});

test("the derived reference test drives the module's own generated files", () => {
  const src = generateReferencesTest(taskWithRefs());
  new vm.Script(src);
  assert.match(src, /require\("\.\.\/\.\.\/_generated\/references"\)/);
  assert.match(src, /require\("\.\.\/\.\.\/_generated\/referencedBy"\)/);
  assert.match(src, /require\("\.\.\/\.\.\/_generated\/copySync"\)/);
  // Injection is the derived files' own optional `repositories` argument —
  // no jest.doMock of relative paths.
  assert.match(src, /resolveReferences\(\{ next, previous, repositories \}\)/);
  assert.doesNotMatch(src, /jest\.doMock/);

  // Every case design §3 lists, for the refs this module actually declares.
  assert.match(src, /refuses an id no record carries/);
  assert.match(src, /refuses an archived target/);
  assert.match(src, /refuses a target outside the statuses the spec allows/);
  assert.match(src, /refuses a target that belongs to a different partner record on create/);
  assert.match(src, /re-checks it when an update moves only the partner reference/);
  assert.match(src, /returns every copied value from the target it points at/);
  assert.match(src, /does not query a reference the update leaves alone/);
  // Guards: this task is referenced by nothing, so the no-op contract is asserted.
  assert.match(src, /is referenced by nothing, so neither archive nor delete is guarded/);
  assert.match(src, /declares no synced copies, so it subscribes to nothing/);
  // The lookup, built from core with this module's display fields.
  assert.match(src, /buildMakeLookup\(\{/);
  assert.match(src, /display: \["title"\]/);
  assert.match(src, /asks for at most 20 matches/);
});

test("the derived reference test covers guards and copy sync where the spec has them", () => {
  const src = generateReferencesTest(projectWithSyncAndReferrers());
  new vm.Script(src);
  assert.match(src, /const \{ ProjectEvents \} = require\("\.\.\/\.\.\/events"\)/);
  assert.match(src, /refuses a delete while other records reference this project, naming the counts/);
  assert.match(src, /expect\(error\.message\)\.toBe\("project project-1 is referenced by 1 tasks"\)/);
  assert.match(src, /refuses an archive only for refs declaring onArchive restrict/);
  assert.match(src, /rewrites only the copied fields, never version/);
  assert.match(src, /publishes COPIES_SYNCED once, with the rows it touched/);
  // The handler is found by the ref it belongs to, never by position: a sync
  // ref whose target publishes no event it can follow contributes no
  // subscription, and the cases for it are skipped rather than crashing on
  // `handles[index]` being undefined.
  assert.match(src, /handles\.set\(entry\.field, entry\.handle\)/);
  assert.match(src, /const handle = handles\.get\(sync\.field\);/);
  assert.match(src, /const when = handle \? it : it\.skip;/);
  assert.match(src, /await handle\(event\(values\), \{ repositories \}\)/);
  // The target here is another module, so its event names can never be this
  // module's COPIES_SYNCED — that assertion is emitted only for a ref that
  // points back at this module, where it can actually fail.
  assert.doesNotMatch(src, /a sync of this module cannot loop/);
  // The no-op assertions belong only to a module that declares none of these.
  assert.doesNotMatch(src, /declares no reference fields/);
  assert.doesNotMatch(src, /declares no synced copies/);
});

test("a module with no relations still gets a passing reference test", () => {
  const src = generateReferencesTest(noRefs());
  new vm.Script(src);
  assert.match(src, /declares no reference fields, so nothing is resolved/);
  assert.match(src, /is referenced by nothing/);
  assert.match(src, /declares no synced copies/);
  // It still has a lookup, so there is more than the no-op block.
  assert.match(src, /describe\("lookup"/);
  assert.doesNotMatch(src, /const REFS = /);
  assert.doesNotMatch(src, /const REFERRERS = /);
});

test("a ref whose status list covers every target status gets no wrong-status case", () => {
  const client = nsA({ name: "client", fields: { name: "string!" }, statuses: ["active", "archived"] });
  const refTargets = { client: refTarget(client, "client") };
  const spec = {
    ...withPaths(
      nsA(
        {
          name: "task",
          fields: {
            title: "string!",
            client: { type: "ref", to: "client", status: ["active", "archived"] },
          },
        },
        { modulePath: "task", refTargets }
      ),
      0
    ),
    modulePath: "task",
    refTargets,
    referencedBy: [],
  };
  const src = generateReferencesTest(spec);
  new vm.Script(src);
  // describe.each refuses an empty table, so the block must not be emitted.
  assert.doesNotMatch(src, /const STATUS_REFS = /);
  assert.doesNotMatch(src, /const WITHIN_REFS = /);
});

test("the no-op block's UNTOUCHABLE proxy refuses a guard that does have entries", async () => {
  // A derived reference test generated before a sibling gained its ref, run
  // against the guard as it is *after* — the exact staleness that, without
  // the override, reached another module's mongoose model and hung a jest run
  // on a buffering timeout instead of failing.
  const spec = projectReferenced();
  const stale = generateReferencesTest({ ...spec, referencedBy: [] });
  assert.match(stale, /is referenced by nothing/);

  // The proxy the stale test would use, taken from the emitted source rather
  // than rebuilt here, so this measures what actually ships.
  const declaration = stale.match(/const UNTOUCHABLE = new Proxy\([\s\S]*?\n  \);/);
  assert.ok(declaration, "no UNTOUCHABLE declaration in the no-op block");
  const holder = { exports: {} };
  vm.runInNewContext(`${declaration[0]}\nmodule.exports = UNTOUCHABLE;`, { module: holder });

  const { assertNotReferenced } = loadGenerated(generateReferencedBy(spec), {
    "../../../core": require("../templates/core/builders/errors/types"),
  });

  for (const operation of ["delete", "archive"]) {
    await assert.rejects(
      () => assertNotReferenced({ id: "p1", operation, repositories: holder.exports }),
      /nothing should be queried here, but task was/,
      `${operation} must refuse rather than query`
    );
  }
});
