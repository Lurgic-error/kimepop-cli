const test = require("node:test");
const assert = require("node:assert/strict");

const buildMakeRepository = require("../templates/core/builders/buildMakeRepository");
const { handleRepositoryError } = require("../templates/core/builders/errors/repositoryError");
const { handleServiceError } = require("../templates/core/builders/errors/serviceError");
const { SystemError } = require("../templates/core/builders/errors/types");
const { logger } = require("../templates/core/logging/logger");

/**
 * A repository has to stay usable inside `withTransaction`. Two things broke
 * that: `findAll` issued its page query and its count together on one
 * session (MongoDB runs one operation at a time on a transaction's session),
 * and the error mapper turned the driver's "retry this transaction" errors
 * into a SystemError the driver could no longer recognise. The real-MongoDB
 * half of this lives in tests/integration/transactions.test.js.
 */

/** A fake model that records how many of its queries are in flight at once. */
function makeOverlapModel() {
  const state = { inFlight: 0, peak: 0, sessions: [] };
  function query(result) {
    let session;
    return {
      sort() { return this; },
      skip() { return this; },
      limit() { return this; },
      lean() { return this; },
      session(value) { session = value; return this; },
      async exec() {
        state.sessions.push(session);
        state.inFlight += 1;
        state.peak = Math.max(state.peak, state.inFlight);
        await new Promise((resolve) => setImmediate(resolve));
        state.inFlight -= 1;
        return result;
      },
    };
  }
  return {
    state,
    model: {
      modelName: "widget",
      find: () => query([{ widgetId: "w1" }]),
      countDocuments: () => query(1),
    },
  };
}

function overlapRepository() {
  const { model, state } = makeOverlapModel();
  const repository = buildMakeRepository({
    model,
    idField: "widgetId",
    handleRepositoryError: (error) => { throw error; },
  });
  return { repository, state };
}

test("findAll on a session runs its page query and its count one after the other", async () => {
  const { repository, state } = overlapRepository();
  const session = { id: "txn" };

  const result = await repository.findAll({ session });

  assert.equal(state.peak, 1, "two operations were in flight on one session");
  assert.deepEqual(state.sessions, [session, session]);
  assert.deepEqual(result.data, [{ widgetId: "w1" }]);
  assert.equal(result.meta.total, 1);
});

test("findAll without a session still issues both queries together", async () => {
  const { repository, state } = overlapRepository();

  const result = await repository.findAll();

  assert.equal(state.peak, 2);
  assert.equal(result.meta.total, 1);
});

/* ---------- retryable transaction errors ---------- */

function muteErrors(t) {
  const error = logger.error;
  const logged = [];
  logger.error = (...args) => logged.push(args);
  t.after(() => { logger.error = error; });
  return logged;
}

/** Shaped like the driver's MongoServerError: `errorLabels` plus `hasErrorLabel`. */
function driverError(message, { code, labels = [] } = {}) {
  const error = new Error(message);
  error.name = "MongoServerError";
  if (code !== undefined) error.code = code;
  error.errorLabels = labels;
  error.hasErrorLabel = (label) => labels.includes(label);
  return error;
}

function thrownBy(error) {
  try {
    handleRepositoryError(error, "Failed to list Widget");
  } catch (caught) {
    return caught;
  }
  return assert.fail("handleRepositoryError must always throw");
}

for (const label of ["TransientTransactionError", "UnknownTransactionCommitResult"]) {
  test(`a driver error labelled ${label} is rethrown untouched`, (t) => {
    const logged = muteErrors(t);
    const conflict = driverError("WriteConflict", { code: 112, labels: [label] });

    assert.equal(thrownBy(conflict), conflict);
    assert.equal(logged.length, 0, "an error the driver will retry is not a repository failure");
  });
}

test("a retryable label is recognised from errorLabels alone, and from hasErrorLabel alone", (t) => {
  muteErrors(t);
  const plain = new Error("WriteConflict");
  plain.errorLabels = ["TransientTransactionError"];
  assert.equal(thrownBy(plain), plain);

  const methodOnly = new Error("commit outcome unknown");
  methodOnly.hasErrorLabel = (label) => label === "UnknownTransactionCommitResult";
  assert.equal(thrownBy(methodOnly), methodOnly);
});

test("an unlabelled driver error still becomes a SystemError", (t) => {
  const logged = muteErrors(t);
  const failure = driverError("connection reset", { labels: ["RetryableWriteError"] });

  const caught = thrownBy(failure);

  assert.ok(caught instanceof SystemError);
  assert.equal(caught.message, "Failed to list Widget");
  assert.equal(logged.length, 1);
});

// A use case called with another action's session wraps what it catches
// with handleServiceError before the transaction that owns the session sees
// it, so the service mapper has to let the same errors through.
test("handleServiceError rethrows a retryable transaction error untouched", (t) => {
  const logged = muteErrors(t);
  const conflict = driverError("WriteConflict", { code: 112, labels: ["TransientTransactionError"] });

  assert.throws(() => handleServiceError(conflict, "Could not run release on sales"), (caught) => caught === conflict);
  assert.equal(logged.length, 0);
});

test("handleServiceError still wraps any other unexpected error", (t) => {
  muteErrors(t);
  const failure = new Error("boom");

  assert.throws(
    () => handleServiceError(failure, "Could not run release on sales"),
    (caught) => caught instanceof SystemError && caught.originalError === failure
  );
});
