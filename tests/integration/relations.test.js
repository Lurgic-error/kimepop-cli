const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const mongoose = require('mongoose');
const { connect, hasTransactions } = require('./mongo');
const { normalizeSpec } = require('../../utils/spec');
const { withPaths } = require('../../utils/modulePaths');
const { useCaseList } = require('../../generators/useCases');
const { generateReferences, generateCopySync } = require('../../generators/references');
const { generateSchema } = require('../../generators/schema');
const buildMakeRepository = require('../../templates/core/builders/buildMakeRepository');
const buildMakeEntity = require('../../templates/core/builders/buildMakeEntity');
const buildMakeLookup = require('../../templates/core/builders/buildMakeLookup');
const errors = require('../../templates/core/builders/errors/types');
const { enforcePolicy } = require('../../templates/core/utils/policy');

function load(source, imports = {}) {
  const module = { exports: {} };
  vm.runInNewContext(source, { module, exports: module.exports, require(id) {
    if (id in imports) return imports[id];
    throw new Error(`Unexpected import ${id}`);
  } });
  return module.exports;
}

const clientSpec = withPaths(normalizeSpec({ name: 'client', fields: { name: 'string!' } }));
const refTargets = { client: { ...clientSpec, modulePath: 'client' } };
const spec = { ...withPaths(normalizeSpec({ name: 'invoice', fields: {
  title: 'string!', client: { type: 'ref', to: 'client', copy: { clientName: 'name' }, mode: 'sync' },
  reviewer: { type: 'ref', to: 'client', copy: { reviewerName: 'name' }, mode: 'sync' },
} }, { modulePath: 'invoice', refTargets })), modulePath: 'invoice', refTargets, referencedBy: [] };

function makeModel(connection, spec) {
  const { naming } = spec;
  const generated = load(generateSchema(spec), {
    '../../../core/schemas': require('../../templates/core/schemas'),
    mongoose,
  });
  const schema = new mongoose.Schema(generated[`${naming.camelSingular}Fields`], generated[`${naming.camelSingular}SchemaOptions`]);
  generated[`apply${naming.singular}Indexes`](schema);
  return connection.model(naming.singular, schema);
}
const repositoryFor = (model, idField) => buildMakeRepository({ model, idField, handleRepositoryError: e => { throw e; } });
const actor = { userId: 'u1' };

test('generated writes require an active audit transaction before any data is stored', async t => {
  const connection = await connect(t);
  const Client = makeModel(connection, clientSpec);
  const repository = repositoryFor(Client, 'clientId');
  const record = { clientId: 'c1', name: 'Private' };
  if (!await hasTransactions(connection)) {
    await assert.rejects(repository.create(record), /replica set or mongos/);
  }
  const session = await connection.startSession();
  try {
    await assert.rejects(repository.create(record, { session }), /require a transaction/);
    assert.equal(await Client.countDocuments({}), 0);
    assert.equal(await connection.collection('auditlogs').countDocuments({}), 0);
  } finally { await session.endSession(); }
});

test('relations remain correct with real MongoDB writes', async t => {
  const connection = await connect(t, { replicaSet: true });
  const Invoice = makeModel(connection, spec);
  const Client = makeModel(connection, clientSpec);
  const repository = repositoryFor(Invoice, 'invoiceId');
  const clientRepository = repositoryFor(Client, 'clientId');
  const references = load(generateReferences(spec), {
    '../../../core': errors, '../../client/repositories': { clientRepository },
  });
  const core = { eventsHandler: { publish() {} }, makeEvent: e => e };
  const sync = load(generateCopySync(spec), {
    '../../../core': core, '../../client/events': { ClientEvents: { UPDATED: 'CLIENT_UPDATED' } },
    '../events': { InvoiceEvents: { COPIES_SYNCED: 'COPIES_SYNCED' } },
    '../repositories': { invoiceRepository: repository },
  });
  const handle = sync.subscriptions.find(s => s.field === 'client').handle;
  const event = (name, version) => ({ previous: { name: 'Before' }, entity: { clientId: 'c1', name, version } });
  const makeInvoice = buildMakeEntity({ entityName: 'Invoice', ID: { createID: () => 'i1' }, clock: { now: () => new Date() } });
  const buildUpdate = load(useCaseList(spec).find(u => u.export === 'updateInvoice').source);
  const build = repo => buildUpdate({ invoiceRepository: repo, makeInvoice, ...references, ...core,
    enforcePolicy, assertCanAccessInvoice: () => true, InvoiceEvents: { UPDATED: 'UPDATED' }, handleServiceError: e => { throw e; },
  });
  const seed = async (values = {}) => {
    await Invoice.deleteMany({});
    await Client.deleteMany({});
    await Client.create({ clientId: 'c1', name: 'Old', version: 1 });
    await Invoice.create({ invoiceId: 'i1', title: 'Initial', client: 'c1', clientName: 'Old', version: 1, ...values });
  };

  await t.test('an unrelated edit preserves a copy refreshed since the record was read', async () => {
    await seed();
    const update = build({ ...repository, async updateById(...args) {
      await handle(event('New', 2));
      return repository.updateById(...args);
    } });
    await update({ invoiceId: 'i1', actor, changes: { title: 'Edited' } });
    const saved = await repository.findById('i1');
    assert.equal(saved.title, 'Edited');
    assert.equal(saved.clientName, 'New');
    assert.equal(saved.version, 2);
    const journal = await connection.collection('auditlogs').find({ entityId: 'i1' }).toArray();
    assert.deepEqual(journal.map(row => row.action).sort(), ['INVOICE_COPIES_SYNCED', 'INVOICE_UPDATED']);
    assert.doesNotMatch(JSON.stringify(journal), /Edited|Initial|Newest/);
  });

  await t.test('delayed older events cannot overwrite a newer sync', async () => {
    await seed();
    await handle(event('Newest', 3));
    await handle(event('Older', 2));
    const saved = await repository.findById('i1');
    assert.equal(saved.clientName, 'Newest');
    assert.equal(saved.version, 1, 'sync does not bump the user edit version');
  });

  await t.test('copies acquired on create reject older queued events and hide tracking state', async () => {
    await seed();
    await Invoice.deleteMany({});
    await Client.updateOne({ clientId: 'c1' }, { $set: { name: 'Newest', version: 4 } });
    const data = { invoiceId: 'i1', title: 'New', client: 'c1' };
    const created = await repository.create({ ...data, ...await references.resolveReferences({ next: data }) });
    assert.equal(created._copyVersions, undefined);
    await handle(event('Older', 2));
    const saved = await repository.findById('i1');
    assert.equal(saved.clientName, 'Newest');
    assert.equal(saved._copyVersions, undefined);
  });

  await t.test('reassignment writes equal labels and preserves other references revision markers', async () => {
    await seed({ reviewer: 'c1', reviewerName: 'Old' });
    const reviewer = sync.subscriptions.find(s => s.field === 'reviewer').handle;
    await reviewer(event('Reviewer newest', 8));
    await Client.create({ clientId: 'c2', name: 'Old', version: 4 });
    const update = build({ ...repository, async updateById(...args) {
      await handle(event('Concurrent old target name', 2));
      return repository.updateById(...args);
    } });
    await update({ invoiceId: 'i1', actor, changes: { client: 'c2' } });
    await handle(event('Queued old target', 3));
    await reviewer(event('Reviewer stale', 7));
    const saved = await repository.findById('i1');
    assert.equal(saved.client, 'c2');
    assert.equal(saved.clientName, 'Old', 'equal-to-previous copy is still deliberately assigned');
    assert.equal(saved.reviewerName, 'Reviewer newest');
    const tracked = await Invoice.findOne({ invoiceId: 'i1' }).select('+_copyVersions').lean();
    assert.equal(tracked._copyVersions.client.version, 4);
    assert.equal(tracked._copyVersions.reviewer.version, 8);
  });

  await t.test('clearing and assigning a reference again starts at the current target version', async () => {
    await seed();
    await handle(event('Old high version', 9));
    const update = build(repository);
    await update({ invoiceId: 'i1', actor, changes: { client: null } });
    assert.equal((await repository.findById('i1')).clientName, null);
    await Client.updateOne({ clientId: 'c1' }, { $set: { name: 'Current', version: 10 } });
    await update({ invoiceId: 'i1', actor, changes: { client: 'c1' } });
    await handle(event('Delayed', 9));
    assert.equal((await repository.findById('i1')).clientName, 'Current');
    await handle(event('Next', 11));
    assert.equal((await repository.findById('i1')).clientName, 'Next');
  });

  await t.test('an intentional copy refresh cannot lower an already synced source revision', async () => {
    await seed();
    const previous = await repository.findById('i1');
    const copies = await references.resolveReferences({ next: { client: 'c1' } });
    await handle(event('Newest', 3));
    await assert.rejects(repository.updateById('i1', { ...previous, ...copies, version: 2 }, {
      previous, changedFields: Object.keys(copies), expectedVersion: previous.version,
    }), errors.ConflictError);
    assert.equal((await repository.findById('i1')).clientName, 'Newest');
  });

  await t.test('lookup fills its result limit after excluding denied matches', async () => {
    await Client.deleteMany({});
    await Client.insertMany(Array.from({ length: 65 }, (_, i) => ({ clientId: `c${String(i).padStart(3, '0')}`, name: 'Acme' })));
    const lookup = buildMakeLookup({ repository: clientRepository, idField: 'clientId', display: ['name'],
      policy: (actor, record) => Number(record.clientId.slice(1)) >= 30, enforcePolicy });
    const { data } = await lookup({ actor, input: { q: 'Acme' } });
    assert.equal(data.length, 20);
    assert.equal(new Set(data.map(r => r.id)).size, 20);
    assert.ok(data.every(r => Number(r.id.slice(1)) >= 30));
  });
});
