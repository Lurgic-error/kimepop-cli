const test = require("node:test");
const assert = require("node:assert/strict");

const { withTransaction, supportsTransactions } = require("../templates/core/db/withTransaction");
const { logger } = require("../templates/core/logging/logger");
const { BusinessRuleError } = require("../templates/core/builders/errors/types");

/** A fake mongoose whose `hello` reply decides whether transactions exist. */
function fakeMongoose(hello, log = []) {
  return {
    log,
    connection: {
      db: {
        admin: () => ({
          command: async (cmd) => {
            log.push(["command", cmd]);
            if (hello instanceof Error) throw hello;
            return hello;
          },
        }),
      },
    },
    async startSession() {
      log.push("startSession");
      return {
        async withTransaction(fn) {
          log.push("begin");
          await fn();
          log.push("commit");
        },
        async endSession() {
          log.push("endSession");
        },
      };
    },
  };
}

function muteWarnings(t) {
  const warn = logger.warn;
  const warnings = [];
  logger.warn = (...args) => warnings.push(args);
  t.after(() => {
    logger.warn = warn;
  });
  return warnings;
}

test("supportsTransactions: a replica set or mongos supports them; a standalone does not", async () => {
  assert.equal(await supportsTransactions(fakeMongoose({ setName: "rs0", isWritablePrimary: true })), true);
  assert.equal(await supportsTransactions(fakeMongoose({ msg: "isdbgrid" })), true);
  assert.equal(await supportsTransactions(fakeMongoose({ isWritablePrimary: true })), false);
});

test("an unanswered transaction probe fails closed with a SystemError and is not cached", async () => {
  const { SystemError } = require("../templates/core/builders/errors/types");
  let ran = false;
  const work = async () => { ran = true; };

  // Not connected: no connection.db to ask.
  await assert.rejects(withTransaction({ connection: {} }, work), (error) => {
    assert.ok(error instanceof SystemError);
    assert.match(error.message, /Could not tell whether MongoDB supports transactions/);
    return true;
  });

  // hello throws: the message is named and the error attached.
  const cause = new Error("not authorized on admin");
  const mongoose = fakeMongoose(cause);
  await assert.rejects(withTransaction(mongoose, work), (error) => {
    assert.ok(error instanceof SystemError);
    assert.match(error.message, /not authorized on admin/);
    assert.equal(error.cause, cause);
    return true;
  });
  await assert.rejects(supportsTransactions(mongoose), SystemError);
  assert.equal(mongoose.log.filter((e) => e[0] === "command").length, 2, "a failed probe is asked again");
  assert.equal(ran, false, "work never runs without a definite answer");
});

test("supportsTransactions asks each connection once", async () => {
  const mongoose = fakeMongoose({ setName: "rs0" });
  await supportsTransactions(mongoose);
  await supportsTransactions(mongoose);
  assert.equal(mongoose.log.filter((e) => e[0] === "command").length, 1);
  assert.deepEqual(mongoose.log[0], ["command", { hello: 1 }]);
});

test("withTransaction without transaction support runs work once with no session and warns once", async (t) => {
  const warnings = muteWarnings(t);
  const mongoose = fakeMongoose({ isWritablePrimary: true });
  const sessions = [];
  const work = async (session) => {
    sessions.push(session);
    return "done";
  };
  assert.equal(await withTransaction(mongoose, work), "done");
  assert.equal(await withTransaction(mongoose, work), "done");
  assert.deepEqual(sessions, [null, null]);
  assert.ok(!mongoose.log.includes("startSession"));
  assert.equal(warnings.length, 1, "a standalone warns once across two calls");
});

test("withTransaction with requireTransaction refuses a deployment without transactions", async () => {
  let ran = false;
  await assert.rejects(
    withTransaction(fakeMongoose({}), async () => { ran = true; }, { requireTransaction: true }),
    /does not support transactions/
  );
  assert.equal(ran, false);
});

test("withTransaction never re-runs work whose error merely mentions 'not supported'", async (t) => {
  muteWarnings(t);
  const mongoose = fakeMongoose({ setName: "rs0" });
  let calls = 0;
  const refusal = new BusinessRuleError("Refunds are not supported for this sale.");
  await assert.rejects(
    withTransaction(mongoose, async (session) => {
      calls += 1;
      assert.ok(session, "work runs in a session");
      throw refusal;
    }),
    (error) => error === refusal
  );
  assert.equal(calls, 1);
  assert.ok(mongoose.log.includes("endSession"));
});

test("withTransaction on a replica set commits, returns the outcome and ends the session", async () => {
  const mongoose = fakeMongoose({ setName: "rs0" });
  const outcome = await withTransaction(mongoose, async (session) => {
    mongoose.log.push("work");
    assert.equal(typeof session.withTransaction, "function");
    return { result: 1, events: [] };
  });
  assert.deepEqual(outcome, { result: 1, events: [] });
  assert.deepEqual(mongoose.log.filter((e) => typeof e === "string"), ["startSession", "begin", "work", "commit", "endSession"]);
});
