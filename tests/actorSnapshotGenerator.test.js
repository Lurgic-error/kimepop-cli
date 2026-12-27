const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");

const { normalizeActorConfig } = require("../utils/projectConfig");
const {
  generateActorSnapshotData,
  generateActorSwagger,
} = require("../generators/actorSnapshot");

test("the checked-in default byte-matches the zero-declaration generator output", () => {
  // templates/core/_generated/actorSnapshot.js ships inside templates/core
  // and is copied verbatim before any project declares actor fields — it
  // must be indistinguishable from what applyProjectConfig would derive for
  // an empty declaration, banner included, or a fresh project would fail
  // `kimepop doctor`'s §7.2 check before a single field is ever declared.
  const checkedIn = fs.readFileSync(
    path.join(__dirname, "..", "templates", "core", "_generated", "actorSnapshot.js"),
    "utf8"
  );
  assert.equal(checkedIn, generateActorSnapshotData([]));
});

function load(source) {
  const module = { exports: {} };
  vm.runInNewContext(source, { module, exports: module.exports });
  return module.exports;
}

test("with no declarations only the core fields are emitted", () => {
  const out = load(generateActorSnapshotData([]));
  assert.deepEqual(Array.from(out.ACTOR_FIELDS), ["userId", "fullName", "email"]);
  assert.deepEqual({ ...out.DECLARED_FIELDS }, {});
});

test("declared fields are appended after the core fields", () => {
  const fields = normalizeActorConfig({
    employeeId: { type: "string", index: true },
    office: "string",
  });
  const out = load(generateActorSnapshotData(fields));

  assert.deepEqual(Array.from(out.ACTOR_FIELDS), [
    "userId",
    "fullName",
    "email",
    "employeeId",
    "office",
  ]);
  assert.equal(out.DECLARED_FIELDS.employeeId.type, "String");
  assert.equal(out.DECLARED_FIELDS.employeeId.index, true);
  assert.equal(out.DECLARED_FIELDS.office.index, false);
});

test("the generated data module has no mongoose dependency", () => {
  const fields = normalizeActorConfig({ employeeId: "string" });
  const source = generateActorSnapshotData(fields);
  assert.doesNotMatch(source, /require\(/, "generated data must be dependency-free");
});

test("generation is deterministic", () => {
  const fields = normalizeActorConfig({ employeeId: "string", office: "string" });
  assert.equal(
    generateActorSnapshotData(fields),
    generateActorSnapshotData(fields)
  );
  assert.equal(generateActorSwagger(fields), generateActorSwagger(fields));
});

test("the OpenAPI schema documents every field with an example", () => {
  const fields = normalizeActorConfig({
    employeeId: { type: "string", example: "EMP-4417" },
  });
  const swagger = generateActorSwagger(fields);

  assert.match(swagger, /ActorSnapshot:/);
  for (const name of ["userId", "fullName", "email", "employeeId"]) {
    assert.match(swagger, new RegExp(`${name}:`), `${name} missing`);
  }
  assert.match(swagger, /EMP-4417/);
});

test("a declared field's description reaches the OpenAPI property, not just the reducer", () => {
  // normalizeActorConfig returns `description` for every field, but until
  // now neither generator rendered it — a dead field a project author could
  // set and never see reflected anywhere.
  const fields = normalizeActorConfig({
    employeeId: { type: "string", description: "The staff number issued at hire." },
  });
  const swagger = generateActorSwagger(fields);

  assert.match(swagger, /description: "The staff number issued at hire\."/);
});

test("a field with no description omits the description key rather than emitting null", () => {
  const fields = normalizeActorConfig({ employeeId: { type: "string" } });
  const swagger = generateActorSwagger(fields);

  assert.doesNotMatch(swagger, /description:\s*null/);
});

test("both generated files parse as JavaScript", () => {
  const fields = normalizeActorConfig({ tenantId: { type: "string", index: true } });
  assert.doesNotThrow(() => new vm.Script(generateActorSnapshotData(fields)));
  assert.doesNotThrow(() => new vm.Script(generateActorSwagger(fields)));
});

test("an example containing */ cannot break out of the JSDoc comment", () => {
  const fields = normalizeActorConfig({
    schedule: { type: "string", example: "5*/10 * * * *" },
  });
  const swagger = generateActorSwagger(fields);

  // The naive `*/` would terminate the /** ... */ block early, leaving the
  // rest of the file (including `module.exports = {};`) outside the comment
  // and, worse, a dangling `10 * * * * } */` fragment that is not valid JS.
  assert.doesNotThrow(
    () => new vm.Script(swagger),
    "an unescaped */ in an example must not produce invalid JavaScript"
  );

  const line = swagger.split("\n").find((l) => l.includes("schedule:"));
  assert.ok(line, "schedule field line not found in generated swagger");

  const match = line.match(/example: (".*")\s*\}$/);
  assert.ok(match, `example value not found on line: ${line}`);
  assert.equal(
    JSON.parse(match[1]),
    "5*/10 * * * *",
    "the escaped value must still round-trip to the original example"
  );
});

test("a plain / in an example is left unescaped", () => {
  const fields = normalizeActorConfig({
    reportPath: { type: "string", example: "reports/2026/q1.csv" },
  });
  const swagger = generateActorSwagger(fields);

  assert.doesNotThrow(() => new vm.Script(swagger));
  assert.match(swagger, /example: "reports\/2026\/q1\.csv"/);
});
