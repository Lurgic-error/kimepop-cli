const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");

const { normalizeSpec } = require("../utils/spec");
const { withPaths } = require("../utils/modulePaths");
const { generateSwagger } = require("../generators/swagger");
const { generateFieldRules } = require("../generators/fieldRules");
const { generateEntityTest, generateValidatorTest } = require("../generators/tests");

/**
 * What a spec author types freely — a description, an example — reaches two
 * places that have a grammar of their own: the YAML inside a `@swagger`
 * comment, and the fixtures the derived tests are built from. Each test here
 * is a value a real project declared and the generator mishandled.
 */

const specOf = (raw) => withPaths(normalizeSpec(raw));

/** The `@swagger` blocks of a generated file, each as its unwrapped YAML. */
function swaggerBlocks(source) {
  return [...source.matchAll(/\/\*\*\n \* @swagger\n([\s\S]*?)\n \*\//g)].map((m) =>
    m[1].replace(/^ \* ?/gm, "")
  );
}

/* ---------- 1. free text in the swagger YAML ---------- */

// swagger-jsdoc drops a block it cannot parse with nothing but a console
// warning, so a description that is not a valid plain scalar silently removes
// the module's tag from the document.
const AWKWARD_DESCRIPTIONS = [
  "One billable item on an invoice: a time entry, a milestone or a manual line.",
  "Tracks assets # including the ones nobody remembers buying",
  "[Draft] not agreed yet",
  "{placeholder}",
  "*starred* and &anchored, !tagged, |piped, >folded, %directive, @at, `tick`",
  '"Quoted" by the client',
  "'Single' quoted",
  "- starts like a list item",
  "? starts like a complex key",
  "yes",
  "Paths such as src/**/*.js are globs",
  "A back\\slash and a\nline break",
];

for (const description of AWKWARD_DESCRIPTIONS) {
  test(`the swagger tag description survives ${JSON.stringify(description)}`, () => {
    const source = generateSwagger(
      specOf({ name: "invoiceLine", description, fields: { label: "string!" } })
    );

    // A `*/` in the text must not close the comment the YAML lives in.
    assert.doesNotThrow(() => new vm.Script(source));

    const [tags] = swaggerBlocks(source);
    assert.match(tags, /^tags:\n/, "the first block is the tag declaration");
    const line = tags.split("\n").find((l) => l.startsWith("    description: "));
    assert.ok(line, `no tag description line in:\n${tags}`);

    // A double-quoted YAML scalar is read the way JSON reads a string, so
    // parsing it back as JSON is what swagger-jsdoc will see.
    const scalar = line.slice("    description: ".length);
    assert.match(scalar, /^".*"$/, `the description is not a quoted scalar: ${scalar}`);
    assert.equal(JSON.parse(scalar), description);
  });
}

test("a field description or example containing */ cannot close the swagger comment", () => {
  const source = generateSwagger(
    specOf({
      name: "rule",
      fields: {
        glob: {
          type: "string",
          required: true,
          description: "A glob: src/**/*.js matches every script.",
          example: "src/**/*.js",
        },
      },
    })
  );

  assert.doesNotThrow(() => new vm.Script(source));

  // The schema block is JSON, and JSON is YAML: it has to read back whole.
  const schemas = swaggerBlocks(source).find((b) => b.startsWith("{"));
  const { glob } = JSON.parse(schemas).components.schemas.Rule.properties;
  assert.equal(glob.description, "A glob: src/**/*.js matches every script.");
  assert.equal(glob.example, "src/**/*.js");
});

test("a query action's input description containing */ cannot close the swagger comment", () => {
  const source = generateSwagger(
    specOf({
      name: "rule",
      fields: { label: "string!" },
      customActions: {
        matching: {
          target: "query",
          input: {
            glob: { type: "string", description: "A glob: src/**/*.js", example: "lib/**/*.js" },
          },
        },
      },
    })
  );

  assert.doesNotThrow(() => new vm.Script(source));
  const line = source.split("\n").find((l) => l.includes("in: query, name: glob"));
  assert.ok(line, "the query parameter line is missing");
  const schema = JSON.parse(line.slice(line.indexOf("schema: ") + "schema: ".length, -2));
  assert.equal(schema.description, "A glob: src/**/*.js");
  assert.equal(schema.example, "lib/**/*.js");
});

/* ---------- 2. an array field's example ---------- */

const PERMISSION = /^(\*|[A-Za-z][A-Za-z0-9]*:(\*|[A-Za-z][A-Za-z0-9]*))$/;

function roleSpec(example) {
  return specOf({
    name: "role",
    fields: {
      name: "string!",
      permissions: { type: "string", array: true, pattern: PERMISSION, example },
    },
  });
}

function fixtureOf(source) {
  const match = source.match(/const VALID = (\{[\s\S]*?\n\});/);
  assert.ok(match, "expected a VALID fixture in the generated test");
  return new Function(`return (${match[1]});`)();
}

function fieldRulesOf(spec) {
  class ValidationError extends Error {}
  const module = { exports: {} };
  vm.runInNewContext(generateFieldRules(spec), {
    module,
    require: () => ({ ValidationError }),
  });
  return module.exports.roleFieldRules;
}

test("an array field's list example becomes the derived fixtures", () => {
  const spec = roleSpec(["client:read", "invoice:*"]);

  for (const generate of [generateEntityTest, generateValidatorTest]) {
    assert.deepEqual(fixtureOf(generate(spec)).permissions, ["client:read", "invoice:*"]);
  }
});

test("the derived fixture of a patterned array field passes the field's own rules", () => {
  // The defect: the list example was ignored for ["value"], which the
  // pattern refuses — so the derived entity test failed on its own fixture.
  const spec = roleSpec(["client:read"]);
  const rules = fieldRulesOf(spec);

  assert.doesNotThrow(() => rules(fixtureOf(generateEntityTest(spec))));
});

test("an array field still accepts a single-value example", () => {
  const spec = roleSpec("client:read");

  assert.deepEqual(fixtureOf(generateEntityTest(spec)).permissions, ["client:read"]);
});

test("a list example whose items are the wrong type falls back per item", () => {
  const spec = specOf({
    name: "role",
    fields: { name: "string!", weights: { type: "number", array: true, example: [3, "heavy"] } },
  });

  assert.deepEqual(fixtureOf(generateEntityTest(spec)).weights, [3, 1]);
});

test("an empty list example falls back to one generic item", () => {
  const spec = specOf({
    name: "role",
    fields: { name: "string!", tags: { type: "string", array: true, example: [] } },
  });

  assert.deepEqual(fixtureOf(generateEntityTest(spec)).tags, ["value"]);
});

test("swagger documents a list example on the array, not on its items", () => {
  const schemaOf = (example) => {
    const source = generateSwagger(roleSpec(example));
    const schemas = swaggerBlocks(source).find((b) => b.startsWith("{"));
    return JSON.parse(schemas).components.schemas.Role.properties.permissions;
  };

  // An array as the example of a string item is not a valid example of it.
  assert.deepEqual(schemaOf(["client:read", "invoice:*"]), {
    type: "array",
    items: { type: "string" },
    example: ["client:read", "invoice:*"],
  });
  assert.deepEqual(schemaOf("client:read"), {
    type: "array",
    items: { type: "string", example: "client:read" },
  });
});
