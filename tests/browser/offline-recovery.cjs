// Real SQLite snapshots and private saved profiles. Only network delivery and
// the lost run marker are simulated, inside a disposable project.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { DatabaseSync } = require("node:sqlite");
const { browserType } = require("./fixture-engine.cjs");
const { host } = require("../fixtures/source-history.cjs");
const { testEnvironment } = require("../../scripts/verify-gui.cjs");

const button = (scope, name) => scope.getByRole("button", { name, exact: true });
const go = process.env.KIMEPOP_GUI_TEST_GO || process.env.KIMEPOP_GO;
const runtimes = go ? ["node", "go"] : ["node"];

function database(file, value) {
  const db = new DatabaseSync(file);
  try {
    db.exec("CREATE TABLE entry (n INTEGER)");
    db.prepare("INSERT INTO entry VALUES (?)").run(value);
  } finally {
    db.close();
  }
}
function value(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return db.prepare("SELECT n FROM entry").get().n;
  } finally {
    db.close();
  }
}

async function setup(t, runtime) {
  const previous = process.env;
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-ui-recovery-")));
  const root = path.join(dir, "ledger");
  const file = path.join(root, "app.db");
  const mode = runtime === "go";
  let gui, browser;
  t.after(async () => {
    try {
      await browser?.close();
      await gui?.close();
    } finally {
      process.env = previous;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  process.env = {
    ...testEnvironment(previous, dir),
    ...(go && { KIMEPOP_GO: go, KIMEPOP_GUI_TEST_GO: go }),
    APP_ENV: "development",
    AUTH_MODE: "dev",
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    DB_DRIVER: "sqlite",
    DATABASE_URL: file,
  };
  const cli = mode ? [go] : [process.execPath, require.resolve("../../bin/cli")];
  const command = (cwd, ...args) =>
    execFileSync(cli[0], [...cli.slice(1), ...args], { cwd, stdio: "pipe", timeout: 60000 });
  command(dir, "new", "ledger", "--db", "sqlite");
  command(root, "m", "entry", "-f", "total:integer!");
  database(file, 17);
  gui = await host(root);
  browser = await browserType.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 920 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(18000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.name));
  const request = (...args) => gui.request(...args);
  const open = (view) => page.goto(gui.origin + "/?view=" + view + "#project=" + gui.session);
  const shot = async (name) => {
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
    if (previous.KP_EVIDENCE)
      await page.screenshot({ path: path.join(previous.KP_EVIDENCE, runtime + "-" + name + ".png") });
  };
  const restart = async (change) => {
    await gui.close();
    gui = undefined;
    const home = process.env.KIMEPOP_GUI_HOME;
    const stores = fs
      .readdirSync(home)
      .map((name) => path.join(home, name))
      .filter((folder) => fs.existsSync(path.join(folder, "operations.json")));
    assert.equal(stores.length, 1);
    change(stores[0]);
    gui = await host(root);
  };
  return { root, file, request, open, page, shot, restart, errors };
}

for (const runtime of runtimes) {
  test(
    runtime +
      " removes only an inactive connection and reconciles interrupted decisions by their original ID",
    { timeout: 100000 },
    async (t) => {
      const { root, request, open, page, shot, errors } = await setup(t, runtime);
      const store = path.join(root, "other.db");
      database(store, 23);
      const config = () => request("/settings", { action: "read" });
      const profile = async (action, fields) =>
        request("/database", {
          revision: (await config()).revision,
          confirmed: true,
          changeId: randomUUID(),
          action,
          ...fields,
        });
      const { active: id } = await profile("connect", { uri: "other.db", name: "Quarterly ledger" });
      assert.ok(id);
      await open("connections");
      await button(page, "Rename Quarterly ledger").waitFor();
      assert.equal(await button(page, "Remove").count(), 0);
      const revision = (await config()).revision;
      await request(
        "/database",
        { action: "remove", id, revision, changeId: randomUUID(), confirmed: true },
        422,
      );
      assert.equal((await config()).active, id);
      const review = await request("/database", { action: "prepare", operation: "backup", revision });
      const backup = await request("/database", {
        action: "commit",
        id: review.id,
        confirmed: true,
        revision,
      });
      assert.equal(backup.status, "complete");
      await profile("activate", { id: "" });
      await page.reload();
      const remove = button(page, "Remove");
      await remove.press("Enter");
      const dialog = page.getByRole("dialog", { name: "Remove Quarterly ledger?" });
      const commit = button(dialog, "Remove connection");
      await commit.waitFor();
      assert.match(await dialog.innerText(), /database and backups will stay in place/i);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      assert.equal((await config()).profiles.length, 1);
      const attempts = [];
      const receipts = [];
      page.on("request", (req) => {
        if (!req.url().endsWith("/settings")) return;
        const { action, changeId } = req.postDataJSON();
        if (action === "change-status" || action === "cancel-change") receipts.push([action, changeId]);
      });
      await page.route("**/database", async (route) => {
        const data = route.request().postDataJSON();
        if (data.action !== "remove") return route.continue();
        attempts.push(data);
        // First request is never delivered. On the next, only the reply is lost.
        if (attempts.length === 2) assert.equal((await route.fetch()).status(), 200);
        await route.abort();
      });
      await remove.click();
      await commit.click();
      await button(dialog, "Check status").click();
      await button(dialog, "Cancel unsent change").click();
      await dialog.getByText(/Change cancelled/).waitFor();
      assert.equal(attempts.length, 1);
      assert.equal(attempts[0].id, id);
      assert.deepEqual(receipts, [
        ["change-status", attempts[0].changeId],
        ["cancel-change", attempts[0].changeId],
      ]);
      await request("/database", attempts[0], 422);
      assert.equal((await config()).profiles.length, 1);
      await page.emulateMedia({ colorScheme: "dark" });
      await page.setViewportSize({ width: 768, height: 800 });
      await shot("remove-cancelled");
      await commit.click();
      await button(dialog, "Check status").waitFor();
      assert.equal((await config()).profiles.length, 0);
      await page.reload();
      await page.setViewportSize({ width: 320, height: 580 });
      await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
      await button(page, "Check status").scrollIntoViewIfNeeded();
      await shot("remove-status");
      await button(page, "Check status").press("Enter");
      await button(page, "Add connection").waitFor();
      assert.equal(await button(page, "Rename Quarterly ledger").count(), 0);
      assert.equal(attempts.length, 2);
      assert.notEqual(attempts[0].changeId, attempts[1].changeId);
      assert.equal(attempts[1].id, id);
      assert.deepEqual(receipts.at(-1), ["change-status", attempts[1].changeId]);
      assert.equal(
        (await request("/settings", { action: "change-status", changeId: attempts[1].changeId })).status,
        "saved",
      );
      assert.equal((await config()).profiles.length, 0);
      assert.equal(value(store), 23);
      const history = (await request("/database", { action: "read" })).history;
      assert.deepEqual(
        history.map((row) => [row.id, row.operation, row.status]),
        [[backup.id, "backup", "complete"]],
      );
      const home = process.env.KIMEPOP_GUI_HOME;
      const copies = fs
        .readdirSync(home)
        .map((name) => path.join(home, name, backup.id + ".snapshot"))
        .filter(fs.existsSync);
      assert.equal(copies.length, 1);
      assert.equal(value(copies[0]), 23);
      assert.deepEqual(errors, []);
    },
  );
}

for (const runtime of runtimes) {
  test(
    runtime + " reconciles one interrupted scheduled backup from its real snapshot without replay",
    { timeout: 120000 },
    async (t) => {
      const { file, request, open, page, shot, restart, errors } = await setup(t, runtime);
      const revision = (await request("/project")).revision;
      const call = (action, data = {}, expected = 200) =>
        request("/operations", { revision, action, confirmed: true, id: randomUUID(), ...data }, expected);
      const { binding } = await call("backupTarget");
      const schedule = (
        await call("schedule", { task: "backup", destination: "Quarterly", keep: 2, minutes: 10, binding })
      ).schedules[0].id;
      const { runs } = await call("run", { task: "backup", schedule });
      assert.equal(runs.length, 1);
      let saved = runs[0];
      const limit = Date.now() + 30000;
      while (!saved.finished && Date.now() < limit) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        saved = (await call("status")).runs[0];
      }
      assert.equal(saved.status, "Passed");
      assert.ok(saved.backup);
      const lock = randomUUID();
      let marker, snapshot;
      await restart((dir) => {
        const store = path.join(dir, "operations.json");
        const ledger = JSON.parse(fs.readFileSync(store, "utf8"));
        const run = ledger.runs.find((item) => item.id === saved.id);
        // Recreate the file boundary between writing a snapshot and finishing
        // its run. The snapshot and the service's own history stay unchanged.
        run.status = "Running";
        delete run.finished;
        delete run.backup;
        fs.writeFileSync(store, JSON.stringify(ledger));
        marker = path.join(dir, "database-operation.lock");
        snapshot = path.join(dir, saved.backup + ".snapshot");
        fs.writeFileSync(marker, JSON.stringify({ id: lock, pid: 1900000000, started: Date.now() }), {
          flag: "wx",
          mode: 0o600,
        });
      });
      const abandoned = await call("status");
      assert.equal(abandoned.backupLock.id, lock);
      assert.equal(abandoned.schedules[0].enabled, false);
      assert.equal(abandoned.runs[0].status, "Outcome unknown");
      await call("recoverBackupLock", { lock: randomUUID() }, 422);
      await call("recoverBackupLock", { lock, confirmed: false }, 422);
      assert.ok(fs.existsSync(marker));
      const actions = [];
      page.on("request", (request) => {
        if (!request.url().endsWith("/operations")) return;
        const { action, run, lock, confirmed, operation, prepared } = request.postDataJSON();
        if (action === "reserveOperation") actions.push([action, operation]);
        else if (!["status", "desktopStatus"].includes(action))
          actions.push([action, run, lock, confirmed, prepared]);
      });
      await open("jobs");
      const review = button(page, "Review lock");
      await review.press("Enter");
      const dialog = page.getByRole("dialog", { name: "Release the abandoned database lock?" });
      assert.ok((await dialog.innerText()).includes(lock));
      assert.match(await dialog.innerText(), /without running the task again/);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      assert.ok(fs.existsSync(marker));
      await page.setViewportSize({ width: 768, height: 790 });
      await page.emulateMedia({ colorScheme: "dark" });
      await review.click();
      await button(dialog, "Release lock").click();
      await review.waitFor({ state: "detached" });
      assert.ok(!fs.existsSync(marker));
      assert.equal((await call("status")).runs[0].status, "Outcome unknown");
      const row = page.locator('[data-return-key="run-' + saved.id + '"]');
      await row.getByRole("button").first().click();
      const details = page.getByRole("dialog", { name: "Run details" });
      await button(details, "Check backup status").press("Enter");
      await row.getByText("Passed", { exact: true }).waitFor();
      assert.deepEqual(actions, [
        ["reserveOperation", "recoverBackupLock"],
        ["recoverBackupLock", undefined, lock, true, true],
        ["reserveOperation", "checkBackup"],
        ["checkBackup", saved.id, undefined, undefined, true],
      ]);
      await page.reload();
      await row.getByText("Passed", { exact: true }).waitFor();
      await row.getByRole("button").first().click();
      assert.equal(await button(details, "Check backup status").count(), 0);
      await button(details, "Open backups").click();
      await page.waitForURL(/view=backups/);
      const checked = await call("status");
      assert.equal(checked.runs.length, 1);
      assert.equal(checked.runs[0].id, saved.id);
      assert.equal(checked.runs[0].backup, saved.backup);
      assert.equal(checked.runs[0].schedule, schedule);
      assert.equal(checked.runs[0].status, "Passed");
      assert.equal(checked.schedules[0].enabled, false);
      assert.equal(value(file), 17);
      assert.equal(value(snapshot), 17);
      await call("checkBackup", { run: saved.id }, 422);
      const copies = (await request("/database", { action: "read" })).history;
      assert.equal(copies.length, 1);
      assert.equal(copies[0].id, saved.backup);
      await call("unschedule", { schedule, task: "backup", confirmed: false }, 422);
      await open("jobs");
      const remove = button(page, "Remove");
      await remove.press("Enter");
      const approval = page.getByRole("dialog", { name: "Remove schedule?" });
      const notice = await approval.innerText();
      assert.match(notice, /Remove one backup for Quarterly/);
      assert.match(notice, /every 10 minutes/);
      assert.match(notice, /history and snapshots stay available/);
      await page.keyboard.press("Escape");
      await approval.waitFor({ state: "detached" });
      assert.equal((await call("status")).schedules[0].id, schedule);
      await remove.click();
      const [response] = await Promise.all([
        page.waitForResponse(
          (r) => r.url().endsWith("/operations") && r.request().postDataJSON().action === "unschedule",
        ),
        button(approval, "Remove schedule").click(),
      ]);
      assert.equal(response.status(), 200);
      const removal = response.request().postDataJSON();
      assert.deepEqual(
        [removal.schedule, removal.task, removal.confirmed, removal.prepared],
        [schedule, "backup", true, true],
      );
      await remove.waitFor({ state: "detached" });
      await page.reload();
      await row.getByText("Passed", { exact: true }).waitFor();
      assert.equal(await remove.count(), 0);
      const final = await call("status");
      assert.equal(final.schedules.length, 0);
      assert.deepEqual(
        final.runs.map((run) => [run.id, run.backup, run.status]),
        [[saved.id, saved.backup, "Passed"]],
      );
      assert.deepEqual(
        (await request("/database", { action: "read" })).history.map((item) => item.id),
        [saved.backup],
      );
      assert.equal(value(snapshot), 17);
      assert.equal(value(file), 17);
      assert.deepEqual(errors, []);
    },
  );
}
