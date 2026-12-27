const { logger } = require("../logging/logger");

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
 * Standalone MongoDB has no transaction support. Rather than fail in local
 * development, this falls back to running the work without a session and
 * logs a warning — production replica sets take the real path.
 */
async function withTransaction(mongoose, work, { requireTransaction = false } = {}) {
  if (typeof work !== "function") {
    throw new Error("withTransaction requires a work function");
  }

  let session;
  try {
    session = await mongoose.startSession();
  } catch (error) {
    if (requireTransaction) throw error;
    logger.warn(
      { err: error?.message },
      "Sessions unavailable; running without a transaction"
    );
    return work(null);
  }

  try {
    let outcome;
    await session.withTransaction(async () => {
      outcome = await work(session);
    });
    return outcome;
  } catch (error) {
    const unsupported =
      /Transaction numbers are only allowed|replica set|not supported/i.test(
        error?.message || ""
      );
    if (unsupported && !requireTransaction) {
      logger.warn(
        "Deployment does not support transactions; retrying without one"
      );
      return work(null);
    }
    throw error;
  } finally {
    await session.endSession();
  }
}

module.exports = { withTransaction };
