const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { connect, hasTransactions } = require('./mongo');
const buildMakeRepository = require('../../templates/core/builders/buildMakeRepository');
const { handleRepositoryError } = require('../../templates/core/builders/errors/repositoryError');
const { withTransaction } = require('../../templates/core/db/withTransaction');

/**
 * The repository inside a real transaction. Both cases need a replica set:
 * a standalone server has no transactions to get wrong.
 */

function makeWidgets(connection) {
  const schema = new mongoose.Schema({
    widgetId: { type: String, required: true, unique: true },
    name: String,
    isArchived: { type: Boolean, default: false },
    version: { type: Number, default: 1 },
  }, { timestamps: { createdAt: 'createdAt', updatedAt: 'lastModifiedAt' } });
  return connection.model('Widget', schema);
}

test('the repository inside a MongoDB transaction', async t => {
  // The pool size a generated project connects with (src/config): transactions
  // queueing for a connection is what makes overlapping operations collide.
  const connection = await connect(t, { replicaSet: true, options: { maxPoolSize: 10 } });
  if (!(await hasTransactions(connection))) {
    t.skip('KIMEPOP_TEST_MONGO_URI is a standalone server; transactions need a replica set');
    return;
  }
  const Widget = makeWidgets(connection);
  await Widget.init();
  // What withTransaction asks of mongoose, answered by this test's own connection.
  const db = { connection, startSession: () => connection.startSession() };

  await t.test('findAll is safe as the first operation of a transaction', async () => {
    await Widget.deleteMany({});
    await Widget.create(Array.from({ length: 30 }, (_, i) => ({ widgetId: `w${i}`, name: `Widget ${i}` })));
    // The error is passed through and nothing retries, so a failed read
    // cannot be papered over by the driver running the callback again.
    const repository = buildMakeRepository({ model: Widget, idField: 'widgetId', handleRepositoryError: e => { throw e; } });

    const failures = [];
    let started = 0;
    const listInTransaction = async () => {
      const session = await connection.startSession();
      try {
        session.startTransaction();
        const page = await repository.findAll({ session, limit: 10 });
        await session.commitTransaction();
        assert.equal(page.data.length, 10);
        assert.equal(page.meta.total, 30);
      } catch (error) {
        failures.push(error);
        if (session.inTransaction()) await session.abortTransaction().catch(() => {});
      } finally {
        await session.endSession();
      }
    };
    // Overlapping operations only collide when the server sees them out of
    // order, which takes sustained load: workers queueing for the pool, over
    // enough transactions that the losing order is certain to turn up.
    const worker = async () => {
      while (started < 3000) {
        started += 1;
        await listInTransaction();
      }
    };
    await Promise.all(Array.from({ length: 50 }, worker));

    assert.equal(failures.length, 0, `${failures.length} of ${started} transactions failed, first: ${failures[0]?.message}`);
  });

  await t.test('a write conflict reaches the driver, which retries the transaction', async () => {
    await Widget.deleteMany({});
    await Widget.create({ widgetId: 'w1', name: 'Initial' });
    const repository = buildMakeRepository({ model: Widget, idField: 'widgetId', handleRepositoryError });

    // Another writer holds w1 in an open transaction.
    const holder = await connection.startSession();
    try {
      holder.startTransaction();
      await repository.updateById('w1', { name: 'Holder' }, { session: holder });

      let attempts = 0;
      const saved = await withTransaction(db, async session => {
        attempts += 1;
        // The first attempt conflicts with the holder (WriteConflict, labelled
        // TransientTransactionError); the holder commits before the retry.
        if (attempts === 2) await holder.commitTransaction();
        return repository.updateById('w1', { name: 'Retried' }, { session });
      });

      assert.equal(attempts, 2);
      assert.equal(saved.name, 'Retried');
      assert.equal((await repository.findById('w1')).name, 'Retried');
    } finally {
      // An open transaction would hold its lock past the end of the test.
      if (holder.inTransaction()) await holder.abortTransaction();
      await holder.endSession();
    }
  });
});
