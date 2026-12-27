const test = require("node:test");
const assert = require("node:assert/strict");
const { UserError } = require("../utils/project");
const receipts = require("../gui/source-receipts");
test("uncertain disk failures cannot masquerade as a confirmed rejection", async () => {
  let writes = 0;
  const ledger = receipts({
    review: async () => ({ id: "attempt", files: [{}] }),
    apply() {
      writes++;
      throw new UserError("incomplete rollback");
    },
    read() {
      throw new UserError("unreadable project");
    },
  });
  await ledger.review({ revision: "base", design: {} });
  assert.throws(
    () => ledger.apply("attempt"),
    (error) => !(error instanceof UserError),
  );
  assert.equal(ledger.cancel("attempt").state, "unknown");
  assert.equal(ledger.apply("attempt").state, "unknown");
  assert.equal(writes, 1);
});
test("superseded, cancelled and busy requests are consumed without applying", async () => {
  let seq = 0;
  const ledger = receipts({
    review: async () => ({ id: String(++seq), files: [{}] }),
    apply() {
      throw Error("cannot write");
    },
    read() {
      throw Error("no read allowed");
    },
  });
  const draft = { revision: "base", design: { name: "stock" } };
  await ledger.review(draft);
  await ledger.review(draft);
  ledger.busy("2");
  await ledger.review(draft);
  ledger.cancel("3");
  for (const id of ["1", "2", "3"]) {
    assert.equal(ledger.status(id).state, "rejected");
    assert.deepEqual(ledger.status(id).draft, draft.design);
    assert.throws(() => ledger.apply(id), UserError);
  }
  assert.throws(() => ledger.status("other"), UserError);
});
