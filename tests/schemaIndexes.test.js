const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const mongoose = require("mongoose");

const { normalizeSpec } = require("../utils/spec");
const { withPaths } = require("../utils/modulePaths");
const {
  generateSchema,
  modelIndexes,
  indexName,
  indexNameCollisions,
} = require("../generators/schema");
const coreSchemas = require("../templates/core/schemas");

/**
 * MongoDB names an index after its keys unless told otherwise, and refuses
 * a second index under a name already taken ("An existing index has the same
 * name as the requested index"). The generator adds a plain index on the
 * first display field for GET /lookup; a spec that declared its own index on
 * that key got both, under one name, and the model failed at startup.
 */

const PARTIAL = { number: { $type: "string" } };

function invoiceSpec(indexes, fields = {}) {
  return withPaths(
    normalizeSpec({
      name: "invoice",
      fields: { number: "string", client: "string!", ...fields },
      display: ["number"],
      statuses: ["draft", "issued", "archived"],
      indexes,
    })
  );
}

/** The mongoose schema a module's model builds from the generated file. */
function realSchema(spec) {
  const module = { exports: {} };
  vm.runInNewContext(generateSchema(spec), {
    module,
    require: (id) => {
      if (id === "mongoose") return mongoose;
      if (id.endsWith("/schemas")) return coreSchemas;
      throw new Error(`unstubbed require: ${id}`);
    },
  });
  const { invoiceFields, applyInvoiceIndexes, invoiceSchemaOptions } = module.exports;
  return applyInvoiceIndexes(new mongoose.Schema(invoiceFields, invoiceSchemaOptions));
}

const realNames = (spec) =>
  realSchema(spec)
    .indexes()
    .map(([fields, options]) => indexName({ fields, options }));

const duplicates = (names) => names.filter((n, i) => names.indexOf(n) !== i);

/** The `schema.index(...)` calls on the display field, as emitted. */
const numberIndexCalls = (spec) =>
  generateSchema(spec)
    .split("\n")
    .filter((line) => /schema\.index\(\{\s*"?number"?\s*:/.test(line))
    .map((line) => line.trim());

test("the display field is indexed for /lookup when the spec declares nothing on it", () => {
  assert.deepEqual(numberIndexCalls(invoiceSpec([])), ["schema.index({ number: 1 });"]);
});

test("a declared index on the display field replaces the automatic one", () => {
  const spec = invoiceSpec([{ fields: { number: 1 }, options: { unique: true } }]);

  assert.deepEqual(numberIndexCalls(spec), ['schema.index({"number":1}, {"unique":true});']);
  assert.deepEqual(duplicates(realNames(spec)), []);
});

test("a declared compound index led by the display field replaces the automatic one", () => {
  // The field is the index's prefix, which serves the lookup's prefix match
  // and sort just as a single-field index would.
  const spec = invoiceSpec([{ fields: { number: 1, client: 1 } }]);

  assert.deepEqual(numberIndexCalls(spec), ['schema.index({"number":1,"client":1});']);
});

test("a descending declared index on the display field replaces the automatic one", () => {
  const spec = invoiceSpec([{ fields: { number: -1 } }]);

  assert.deepEqual(numberIndexCalls(spec), ['schema.index({"number":-1});']);
});

test("a declared index that merely contains the display field does not replace the automatic one", () => {
  const spec = invoiceSpec([{ fields: { client: 1, number: 1 } }]);

  assert.deepEqual(numberIndexCalls(spec), ["schema.index({ number: 1 });"]);
});

test("a partial index on the display field keeps the automatic one, under a name of its own", () => {
  // A partial index covers only the records its filter admits, so it cannot
  // stand in for the lookup's index — both are needed, and both would have
  // been called number_1.
  const spec = invoiceSpec([
    { fields: { number: 1 }, options: { unique: true, partialFilterExpression: PARTIAL } },
  ]);

  assert.deepEqual(numberIndexCalls(spec), [
    'schema.index({ number: 1 }, {"name":"number_lookup"});',
    `schema.index({"number":1}, {"unique":true,"partialFilterExpression":${JSON.stringify(PARTIAL)}});`,
  ]);
  assert.deepEqual(duplicates(realNames(spec)), []);
});

test("a partial index that names itself leaves the automatic index as it was", () => {
  // A database built this way already holds the automatic index as number_1;
  // renaming it would be refused as the same index under a different name.
  const spec = invoiceSpec([
    {
      fields: { number: 1 },
      options: { name: "number_unique", unique: true, partialFilterExpression: PARTIAL },
    },
  ]);

  assert.equal(numberIndexCalls(spec)[0], "schema.index({ number: 1 });");
  assert.deepEqual(duplicates(realNames(spec)), []);
});

test("a text or collated index on the display field does not replace the automatic one", () => {
  for (const index of [
    { fields: { number: "text" } },
    { fields: { number: 1, client: 1 }, options: { collation: { locale: "en", strength: 2 } } },
  ]) {
    assert.equal(numberIndexCalls(invoiceSpec([index]))[0], "schema.index({ number: 1 });");
  }
});

test("modelIndexes lists what the model really declares on the spec's own and base fields", () => {
  const spec = invoiceSpec(
    [
      { fields: { client: 1, status: 1 } },
      { fields: { number: 1 }, options: { unique: true, partialFilterExpression: PARTIAL } },
    ],
    {
      reference: { type: "string", index: true },
      code: { type: "string", unique: true },
      notes: { type: "text", searchable: true },
    }
  );

  const derived = modelIndexes(spec).map(indexName).sort();
  // Sub-schemas (actor snapshots, attachments) index their own dotted paths,
  // which a spec does not declare and modelIndexes does not list.
  const real = realNames(spec)
    .filter((name) => !/^(archivedBy|lastModifiedBy|createdBy)\.userId_1$/.test(name))
    .sort();

  assert.deepEqual(derived, real);
});

test("indexNameCollisions is empty for a spec whose indexes all differ", () => {
  assert.deepEqual(indexNameCollisions(invoiceSpec([{ fields: { client: 1, status: 1 } }])), []);
});

test("indexNameCollisions names a declared index that takes a field index's default name", () => {
  const spec = invoiceSpec(
    [{ fields: { code: 1 }, options: { partialFilterExpression: { code: { $type: "string" } } } }],
    { code: { type: "string", unique: true } }
  );

  assert.deepEqual(indexNameCollisions(spec), [
    { name: "code_1", sources: ["field code", "indexes[0]"] },
  ]);
});

test("indexNameCollisions names two declared indexes on one key with different options", () => {
  const spec = invoiceSpec([
    { fields: { client: 1 }, options: { partialFilterExpression: { client: { $type: "string" } } } },
    { fields: { client: 1 }, options: { sparse: true } },
  ]);

  assert.deepEqual(indexNameCollisions(spec), [
    { name: "client_1", sources: ["indexes[0]", "indexes[1]"] },
  ]);
});

test("indexNameCollisions names a declared index that takes a base index's name", () => {
  const spec = invoiceSpec([
    { fields: { status: 1 }, options: { partialFilterExpression: { status: "issued" } } },
  ]);

  assert.deepEqual(indexNameCollisions(spec), [
    { name: "status_1", sources: ["the base field status", "indexes[0]"] },
  ]);
});

test("indexNameCollisions ignores the same index declared twice", () => {
  // Redundant, and mongoose says so, but MongoDB creates it once.
  const spec = invoiceSpec([{ fields: { reference: 1 } }], {
    reference: { type: "string", index: true },
  });

  assert.deepEqual(indexNameCollisions(spec), []);
});

test("indexNameCollisions names two indexes given the same explicit name", () => {
  const spec = invoiceSpec([
    { fields: { client: 1 }, options: { name: "by_party" } },
    { fields: { number: 1, client: 1 }, options: { name: "by_party" } },
  ]);

  assert.deepEqual(indexNameCollisions(spec), [
    { name: "by_party", sources: ["indexes[0]", "indexes[1]"] },
  ]);
});
