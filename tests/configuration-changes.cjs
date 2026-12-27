const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID, randomBytes } = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const setup = require("./workspace-fixture.cjs");

test("configuration receipts survive reconnection without disclosing values or reapplying an edit", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-config-receipt-"));
  const old = process.env.KIMEPOP_GUI_HOME;
  process.env.KIMEPOP_GUI_HOME = dir;
  t.after(() => {
    if (old) process.env.KIMEPOP_GUI_HOME = old;
    else delete process.env.KIMEPOP_GUI_HOME;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const { read, pick, root, request } = await setup(t, "node");
  const { revision } = await read();
  const member = async (name, token) => (await request("/service", { name, revision }, 200, token)).session;
  const main = await member("catalog");
  const settings = (body, code = 200, session = main) => request("/settings", body, code, session);
  const check = (changeId, session) => settings({ action: "change-status", changeId }, 200, session);
  const config = () => settings({ action: "read" });
  const changeId = randomUUID();
  const secret = randomBytes(48).toString("hex");
  const mutation = {
    action: "update",
    values: { JWT_SECRET: secret, LOG_LEVEL: "warn" },
    confirmed: true,
    revision: (await config()).revision,
    changeId,
  };
  await settings({ action: "change-status", changeId: "invalid" }, 422);
  assert.equal((await check(changeId)).status, "unreceived");
  await settings({ ...mutation, confirmed: false }, 422);
  assert.equal((await check(changeId)).status, "rejected");
  await settings(mutation, 422);
  mutation.changeId = randomUUID();
  const updated = await settings(mutation);
  assert.equal(updated.values.LOG_LEVEL, "warn");
  assert.ok(!JSON.stringify(updated).includes(secret));
  const saved = await check(mutation.changeId);
  assert.equal(saved.status, "saved");
  assert.equal(saved.action, "update");
  assert.ok(!JSON.stringify(saved).includes(secret));
  const fresh = await member("catalog", await pick());
  assert.equal((await check(mutation.changeId, fresh)).status, "saved");
  await settings({ ...mutation, revision: updated.revision, values: { LOG_LEVEL: "debug" } }, 422, fresh);
  assert.equal((await check(mutation.changeId, await member("vendors"))).status, "unreceived");
  const cancel = randomUUID();
  await settings({ action: "cancel-change", changeId: cancel, confirmed: false }, 422);
  await settings({ action: "cancel-change", changeId: cancel, confirmed: true });
  await settings({ ...mutation, revision: updated.revision, changeId: cancel }, 422);
  assert.equal((await check(cancel)).status, "cancelled");
  assert.equal((await config()).revision, updated.revision);

  new DatabaseSync(path.join(root, "services/catalog/check.db")).close();
  const profile = async (action, changes) => {
    const changeId = randomUUID();
    const result = await request(
      "/database",
      { action, changeId, confirmed: true, revision: (await config()).revision, ...changes },
      200,
      main,
    );
    const receipt = await check(changeId);
    assert.equal(receipt.action, action);
    assert.equal(receipt.status, "saved");
    assert.ok(!JSON.stringify(receipt).includes("check.db"));
    return result;
  };
  const { active: id } = await profile("connect", { name: "Local", uri: "check.db" });
  assert.ok(id);
  assert.equal((await check(mutation.changeId)).status, "newer");
  await profile("activate", { id: "" });
  await profile("remove", { id });
  assert.equal((await config()).profiles.length, 0);
  assert.ok(fs.existsSync(path.join(root, "services/catalog/check.db")));
});

function receiptFixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-config-outcome-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let state = {};
  const changes = require("../gui/configuration-changes")(() => state, dir);
  const changeId = randomUUID();
  return {
    changeId,
    run: (apply) => changes.run("settings", { changeId, action: "update" }, apply),
    status: () => changes.status({ action: "change-status", changeId }),
    commit() {
      const next = {};
      changes.commit(next, changeId);
      state = next;
    },
    replace(data) {
      state = data;
    },
  };
}

test("failure rebuilding the view after a committed setting must lead to status lookup", async (t) => {
  const { UserError } = require("../utils/project");
  const change = receiptFixture(t);
  const write = change.run(() => {
    assert.equal(change.status().status, "running");
    change.commit();
    throw new UserError("New settings are unavailable for this view.");
  });
  await assert.rejects(write, (err) => !(err instanceof UserError) && /check status/i.test(err.message));
  assert.equal(change.status().status, "saved");
  await assert.rejects(
    change.run(() => assert.fail("must not replay")),
    /already recorded/,
  );
  const rejected = receiptFixture(t);
  await assert.rejects(
    rejected.run(() => {
      throw new UserError("Review this value.");
    }),
    UserError,
  );
  assert.equal(rejected.status().status, "rejected");
});

test("a malformed private settings receipt cannot return stored values as public metadata", (t) => {
  const { changeId, replace, status } = receiptFixture(t);
  for (const [action, time] of [
    ["private", Date.now()],
    ["update", { detail: "private" }],
    ["activate", -1],
  ]) {
    replace({ changes: [{ id: changeId, action, time }], latestChange: changeId });
    assert.deepEqual(status(), { status: "unknown" });
  }
});
