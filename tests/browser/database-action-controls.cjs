const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { databaseControls, button } = require("../fixtures/database-controls.cjs");

function prepare({ sqlite }) {
  const db = sqlite();
  db.exec("create table notes (id integer primary key); insert into notes values (24)");
  db.close();
}
const label = (scope, name) => scope.getByLabel(name, { exact: true });

for (const runtime of ["node", "go"]) {
  test(
    runtime + " database profile actions preserve target, schema return and real saved state",
    async (t) => {
      const { page, dialog, errors, waitFor, open, enter, press, state, dropRead, observe, sqlite, shot } =
        await databaseControls(t, runtime, { prepare });
      const dropped = await dropRead("read", "/database");
      await open("connections", "Reload settings");
      await dropped();
      await observe("read", () => press("Reload settings"), "/database");
      await press("Add connection");
      await label(dialog, "Connection name").fill("Local profile");
      await label(dialog, "Database file").fill("review.db");
      await observe("connect", () => press("Test and activate", dialog), "/database");
      await button(page, "Rename Local profile").waitFor();
      const before = await state();
      const id = before.active;
      assert.ok(id);
      assert.deepEqual(
        before.profiles.map((row) => row.id),
        [id],
      );
      await press("Rename Local profile");
      await label(dialog, "Connection name").fill("Temporary name");
      const change = await observe("rename", () => press("Save name", dialog), "/database");
      assert.equal(change.id, id);
      assert.equal(change.name, "Temporary name");
      assert.equal(change.uri, undefined);
      await button(page, "Rename Temporary name").waitFor();
      const after = await state();
      assert.equal(after.active, id);
      assert.equal(after.profiles[0].name, "Temporary name");
      await shot("renamed-" + runtime);
      await press("Activate");
      await observe("activate", () => press("Activate connection", dialog), "/database");
      await waitFor("Connection activated");
      assert.equal((await state()).active, "");
      await press("Remove");
      assert.match(await dialog.innerText(), /Temporary name.+database and backups will stay/is);
      const removed = await observe("remove", () => press("Remove connection", dialog), "/database");
      assert.equal(removed.id, id);
      await waitFor("Connection removed");
      await page.reload();
      await button(page, "Add connection").waitFor();
      const stored = await state();
      assert.deepEqual(stored.profiles, []);
      assert.equal(stored.active, "");
      assert.equal(await button(page, "Remove").count(), 0);
      const db = sqlite();
      assert.equal(db.prepare("select id from notes").get().id, 24);
      db.close();
      await enter("Review migrations", "migrations");
      await enter("Connections", "connections", page.locator("main"));
      await enter("Back to migrations", "migrations");
      await press("Backfill numbers", page.locator("main"));
      await waitFor(/Choose a sequence field/, dialog);
      await press("Done", dialog);
      await enter("Manage backups", "backups");
      await button(page, "Create backup").waitFor();
      assert.deepEqual(errors, []);
    },
  );

  test(
    runtime + " recovery compares the original attempt, rejects a replaced source, then restores one copy",
    async (t) => {
      const {
        page,
        dialog,
        errors,
        copied,
        waitFor,
        open,
        press,
        reply,
        state,
        sqlite,
        directory,
        root,
        shot,
        seen,
      } = await databaseControls(t, runtime, { prepare });
      const dbFile = path.join(root, "review.db");
      await open("backups", "Create backup");
      await press("Create backup");
      await button(dialog, "Back up review.db").waitFor();
      // Same bytes and same path, different file. The old approval is invalid.
      fs.copyFileSync(dbFile, dbFile + ".replacement", fs.constants.COPYFILE_EXCL);
      fs.renameSync(dbFile + ".replacement", dbFile);
      await reply(
        "/database",
        () => press("Back up review.db", dialog),
        422,
        (p) => p.action === "commit",
      );
      await waitFor(/source changed/);
      await press("Reload settings");
      await button(page, "Create backup").waitFor();
      assert.equal((await state()).history.length, 0);
      await press("Create backup");
      const backup = await reply(
        "/database",
        () => press("Back up review.db", dialog),
        200,
        (p) => p.action === "commit",
      );
      await waitFor("Backup verified");
      assert.equal(backup.status, "complete");
      assert.equal(backup.operation, "backup");
      await press("Details");
      await copied(button(dialog, "Copy ID"), backup.id);
      await press("Done", dialog);
      await press("Restore copy");
      await button(dialog, "Cancel").click();
      await dialog.waitFor({ state: "hidden" });
      assert.equal((await state()).history.length, 1);
      await press("Restore copy");
      await label(dialog, "New database name").fill("inspection");
      await press("Review restore", dialog);
      const restored = await reply(
        "/database",
        () => press("Restore inspection", dialog),
        200,
        (p) => p.action === "commit",
      );
      await waitFor(/Restored inspection/);
      assert.equal(restored.backup, backup.id);
      await press("Check copy");
      await waitFor("Copy bytes match the backup.", dialog);
      await shot("copy-checked-" + runtime);
      await press("Done", dialog);
      await dialog.waitFor({ state: "hidden" });
      const restoredDb = sqlite(path.relative(root, path.join(directory(), restored.id + ".db")));
      assert.equal(restoredDb.prepare("select id from notes").get().id, 24);
      restoredDb.close();
      assert.deepEqual((await state()).history.map((r) => r.id).sort(), [restored.id, backup.id].sort());
      assert.equal(seen.filter((r) => r.action === "commit").length, 3);
      assert.deepEqual(errors, []);
    },
  );
}

test("database attempt reminders never clear receipts or release an interrupted operation", async (t) => {
  const { page, dialog, errors, copied, waitFor, open, press, enter, app, state, directory, seen, shot } =
    await databaseControls(t, "node", { prepare });
  const { revision } = await state();
  const plan = await app.request("/database", { action: "prepare", operation: "backup", revision });
  const storage = directory();
  const file = path.join(storage, "backups.json");
  // Model an abrupt exit after a reviewed attempt was recorded, before a
  // completion file was written. Never represent this as a successful backup.
  const journal = JSON.stringify([
    { ...plan, time: new Date().toISOString(), operation: "backup", status: "running" },
  ]);
  fs.writeFileSync(file, journal, { flag: "wx", mode: 0o600 });
  await open("backups", "Check status");
  await press("Check status");
  await waitFor(/No completion receipt/);
  await copied(button(page, "Copy ID"), plan.id);
  await press("Review unresolved attempt");
  await waitFor(plan.id, dialog);
  await press("Keep history and dismiss", dialog);
  await waitFor(/Reminder dismissed/);
  assert.equal(fs.readFileSync(file, "utf8"), journal);
  assert.equal((await state()).history[0].status, "unconfirmed");
  assert.deepEqual(
    seen.filter((r) => r.action === "status").map((r) => r.id),
    [plan.id],
  );
  // A distinct abandoned lock must continue to prevent writes.
  const lock = path.join(storage, "database-operation.lock");
  const id = randomUUID();
  const stale = JSON.stringify({ id, pid: 2147483647, started: new Date().toISOString() });
  fs.writeFileSync(lock, stale, { flag: "wx", mode: 0o600 });
  await page.reload();
  await button(page, "Review in Jobs").waitFor();
  assert.ok(await button(page, "Create backup").isDisabled());
  await shot("interrupted");
  await enter("Review in Jobs", "jobs");
  await waitFor(/Interrupted database operation/);
  assert.equal(fs.readFileSync(lock, "utf8"), stale);
  assert.equal(seen.filter((r) => r.action === "commit").length, 0);
  assert.deepEqual(errors, []);
});

test("migration history can retry a failed read, then observe the same pending receipt through completion", async (t) => {
  const {
    page,
    dialog,
    errors,
    copied,
    waitFor,
    open,
    press,
    app,
    state,
    directory,
    dropRead,
    observe,
    shot,
  } = await databaseControls(t, "go", { prepare });
  const { revision } = await app.request("/project");
  const { revision: settings } = await state();
  const id = randomUUID();
  const ledger = require("../../gui/migration-history")(directory());
  // Exercise the actual receipt writer with a synthetic pending migration.
  // Reading history must not send a second apply or mutate the receipt.
  ledger.begin({ id, kind: "fields", target: "crmSurvey", revision, settings, plan: { count: 3 } });
  const missed = await dropRead("migration-history", "/database");
  await open("migrations", "Retry history");
  await missed();
  await observe("migration-history", () => press("Retry history"), "/database");
  await waitFor(/Running/, page.locator(".data-page"));
  await press("View receipt");
  await copied(button(dialog, "Copy ID"), id);
  await shot("pending-migration");
  assert.equal(ledger.lookup(id).status, "pending");
  ledger.finish({ id, status: "complete", applied: 2, skipped: 1 });
  await observe("migration-history", () => press("Check status", dialog), "/database");
  await waitFor(/Completed/);
  await observe("migration-history", () => press("Refresh history"), "/database");
  await press("View receipt");
  await waitFor(id, dialog);
  assert.equal(await button(dialog, "Check status").count(), 0);
  assert.deepEqual(
    ledger.list().map((r) => [r.id, r.status, r.applied, r.skipped]),
    [[id, "complete", 2, 1]],
  );
  assert.deepEqual(errors, []);
});

for (const runtime of ["node", "go"]) {
  test(
    runtime + " identity routes stay scoped without local policy and Enter never submits environment edits",
    async (t) => {
      const { page, app, dialog, errors, open, enter } = await databaseControls(t, runtime, { prepare });
      const main = page.locator("main");
      const saved = await app.request("/settings", { action: "read" });
      assert.equal(Boolean(saved.policy), false);
      await open("account-policy", "Service architecture");
      await enter("Users & authentication", "users", main);
      await open("account-policy", "Service architecture");
      await enter("Service architecture", "services", main);
      const posted = [];
      page.on("request", (r) => {
        if (r.method() === "POST" && r.url() === app.origin + "/settings")
          posted.push(r.postDataJSON().action);
      });
      await open("environment", "Review settings");
      const port = label(main, "Port");
      const original = await port.inputValue();
      const draft = original === "6609" ? "6610" : "6609";
      await port.fill(draft);
      await port.press("Enter");
      assert.equal(await port.inputValue(), draft);
      assert.equal(await dialog.count(), 0);
      assert.ok(await button(page, "Review settings").isEnabled());
      assert.equal((await app.request("/settings", { action: "read" })).revision, saved.revision);
      assert.deepEqual(posted, ["read"]);
      require("../../scripts/acceptance/control-receipt.cjs").confirm("environment-enter");
      assert.deepEqual(errors, []);
    },
  );
}
