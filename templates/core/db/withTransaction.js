const { logger } = require("../logging/logger");
const { SystemError } = require("../builders/errors/types");

/**
 * Runs `work` inside a MongoDB transaction (CLAUDE.md §8.7, §9.5).
 *
 * Any use case that writes to more than one collection must go through this.
 * Events are deliberately NOT published from inside the callback — §9.6
 * requires publication only after the transaction commits, so collect them
 * and publish from the returned value.
 *
 *   const { result, events } = await withTransaction(mongoose, async (session) => {
 *     const approved = await requestRepository.updateById(id, changes, { session });
 *     await workflowRepository.markApproved({ id }, { session });
 *     return { result: approved, events: [makeEvent({ ... })] };
 *   });
 *   events.forEach(e => eventsHandler.publish(e.eventName, e));
 *
 * Standalone MongoDB has no transaction support. Whether the deployment has
 * it is decided BEFORE `work` runs (supportsTransactions): on a standalone
 * server `work` runs once with no session and a warning is logged (once per
 * connection), so local development keeps working. When the question cannot
 * be answered (not connected, `hello` fails) a SystemError is thrown and
 * `work` does not run. `work` is never retried here after it has started — an error
 * it throws is rethrown unchanged, whatever its message says.
 *
 * The MongoDB driver itself may re-run `work` on a transient transaction
 * error, so `work` must be safe to run more than once: keep external side
 * effects (email, HTTP calls) in event handlers, which run after commit.
 */

// Keyed by connection, so a test or a second connection gets its own answer.
const supportByConnection = new WeakMap();
const warnedConnections = new WeakSet();

/**
 * True when the connected deployment is a replica set (`hello` reports
 * `setName`) or a mongos (`msg: "isdbgrid"`); false when `hello` answers
 * without either (a standalone server). Only a definite answer counts: when
 * there is no connection to ask, or `hello` throws, this throws a SystemError
 * rather than guess — guessing "unsupported" would run multi-write work with
 * no transaction. A definite answer is cached per connection; a failure is
 * not, so the next call asks again.
 */
async function supportsTransactions(mongoose) {
  const connection = mongoose && mongoose.connection;
  const cacheable = connection !== null && typeof connection === "object";
  if (cacheable && supportByConnection.has(connection)) return supportByConnection.get(connection);

  let hello;
  try {
    if (!connection || !connection.db) {
      throw new Error("MongoDB is not connected");
    }
    hello = await connection.db.admin().command({ hello: 1 });
  } catch (error) {
    const failure = new SystemError(
      `Could not tell whether MongoDB supports transactions: ${error?.message || error}`
    );
    failure.cause = error;
    throw failure;
  }
  const supported = Boolean(hello && (hello.setName || hello.msg === "isdbgrid"));
  if (cacheable) supportByConnection.set(connection, supported);
  return supported;
}

async function withTransaction(mongoose, work, { requireTransaction = false } = {}) {
  if (typeof work !== "function") {
    throw new Error("withTransaction requires a work function");
  }

  const sql = require("./sql");
  if (sql.ready()) return sql.transaction(work);
  if (!(await supportsTransactions(mongoose))) {
    if (requireTransaction) {
      throw new Error(
        "This MongoDB deployment does not support transactions; a replica set or mongos is required."
      );
    }
    const connection = mongoose && mongoose.connection;
    const key = connection !== null && typeof connection === "object" ? connection : null;
    if (!key || !warnedConnections.has(key)) {
      if (key) warnedConnections.add(key);
      logger.warn("MongoDB deployment does not support transactions; running without one");
    }
    return work(null);
  }

  const session = await mongoose.startSession();
  try {
    let outcome;
    await session.withTransaction(async () => {
      outcome = await work(session);
    });
    return outcome;
  } finally {
    await session.endSession();
  }
}

module.exports = { withTransaction, supportsTransactions };
