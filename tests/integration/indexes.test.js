const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const mongoose = require('mongoose');
const { connect } = require('./mongo');
const { normalizeSpec } = require('../../utils/spec');
const { withPaths } = require('../../utils/modulePaths');
const { generateSchema } = require('../../generators/schema');

/**
 * The display-field index against a real MongoDB: whether a model built from
 * the generated schema can create its indexes at all is something only the
 * server decides.
 */

const PARTIAL = { number: { $type: 'string' } };

function modelFor(connection, indexes) {
  const spec = withPaths(normalizeSpec({
    name: 'invoice',
    fields: { number: 'string', client: 'string!' },
    display: ['number'],
    indexes,
  }));
  const module = { exports: {} };
  vm.runInNewContext(generateSchema(spec), { module, require(id) {
    if (id === 'mongoose') return mongoose;
    if (id === '../../../core/schemas') return require('../../templates/core/schemas');
    throw new Error(`Unexpected import ${id}`);
  } });
  const { invoiceFields, applyInvoiceIndexes, invoiceSchemaOptions } = module.exports;
  const schema = applyInvoiceIndexes(new mongoose.Schema(invoiceFields, invoiceSchemaOptions));
  return connection.model('Invoice', schema);
}

const numberIndexes = async (model) =>
  (await model.collection.indexes())
    .filter((index) => Object.keys(index.key)[0] === 'number')
    .map(({ name, unique = false, partialFilterExpression = null }) => ({ name, unique, partialFilterExpression }))
    .sort((a, b) => a.name.localeCompare(b.name));

test('MongoDB refuses two different indexes under one default name', async (t) => {
  // The premise of everything below, and what the generator used to emit.
  const connection = await connect(t);
  const collection = connection.collection('premise');
  await collection.createIndex({ number: 1 });
  await assert.rejects(
    () => collection.createIndex({ number: 1 }, { unique: true, partialFilterExpression: PARTIAL }),
    /An existing index has the same name as the requested index/
  );
});

test('a unique partial index on the display field is created beside the lookup index', async (t) => {
  const connection = await connect(t);
  const Invoice = modelFor(connection, [
    { fields: { number: 1 }, options: { unique: true, partialFilterExpression: PARTIAL } },
  ]);
  await Invoice.init();

  assert.deepEqual(await numberIndexes(Invoice), [
    { name: 'number_1', unique: true, partialFilterExpression: PARTIAL },
    { name: 'number_lookup', unique: false, partialFilterExpression: null },
  ]);

  // Both do their job: drafts without a number coexist, numbers stay unique.
  await Invoice.create([{ invoiceId: 'a', client: 'c' }, { invoiceId: 'b', client: 'c' }]);
  await Invoice.create({ invoiceId: 'c', client: 'c', number: 'INV-1' });
  await assert.rejects(() => Invoice.create({ invoiceId: 'd', client: 'c', number: 'INV-1' }), /E11000/);
});

test('a unique index on the display field is the only index on it', async (t) => {
  const connection = await connect(t);
  const Invoice = modelFor(connection, [{ fields: { number: 1 }, options: { unique: true } }]);
  await Invoice.init();

  assert.deepEqual(await numberIndexes(Invoice), [
    { name: 'number_1', unique: true, partialFilterExpression: null },
  ]);
});

test('a partial index that names itself sits beside the lookup index under its default name', async (t) => {
  const connection = await connect(t);
  const Invoice = modelFor(connection, [
    { fields: { number: 1 }, options: { name: 'number_unique', unique: true, partialFilterExpression: PARTIAL } },
  ]);
  await Invoice.init();

  assert.deepEqual(await numberIndexes(Invoice), [
    { name: 'number_1', unique: false, partialFilterExpression: null },
    { name: 'number_unique', unique: true, partialFilterExpression: PARTIAL },
  ]);
});
