const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { randomUUID } = require("node:crypto");
const { writeJSON } = require("../gui/settings");
test("migration receipts bind the active settings, exclude inputs and survive host restarts", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-miglog-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const journal = require("../gui/migration-history");
  const log = journal(dir);
  const earlier = {
    id: randomUUID(),
    operation: "backup",
    status: "complete",
    revision: "current",
    sha256: "verified",
  };
  writeJSON(path.join(dir, "backups.json"), [{ ...earlier, id: randomUUID(), revision: "other" }, earlier]);
  const record = {
    id: randomUUID(),
    kind: "fields",
    target: "ticket",
    actor: "operator-private",
    revision: "source",
    settings: "current",
    values: "private-input",
    approval: "private-token",
  };
  log.begin(record);
  assert.equal(log.lookup(record.id).status, "pending");
  assert.throws(() => log.begin(record), /review|already|busy/i);
  assert.throws(() => log.begin({ ...record, id: randomUUID() }), /busy|pending|running/i);
  assert.throws(() => log.lookup("../bad"));
  log.finish({ ...record, status: "complete", applied: 0, skipped: 2, project: "private-source" });
  const result = journal(dir).lookup(record.id);
  assert.equal(result.status, "complete");
  assert.equal(result.applied, 0);
  assert.equal(result.backup, earlier.id);
  assert.doesNotMatch(JSON.stringify(result), /private/);
  assert.deepEqual(journal(dir).list(), [result]);
  assert.throws(() => log.begin(record), /review|already|busy/i);
  const unknown = { ...record, id: randomUUID(), kind: "numbers", settings: "different" };
  log.begin(unknown);
  log.finish({ ...unknown, status: "unconfirmed" });
  assert.equal(journal(dir).lookup(unknown.id).status, "unconfirmed");
  assert.equal(journal(dir).lookup(unknown.id).backup, undefined);
});
