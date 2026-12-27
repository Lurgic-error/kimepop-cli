const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { DatabaseSync } = require("node:sqlite"),
  { execFileSync } = require("node:child_process");
const { chromium } = require("playwright");
const inspectRevision = process.env.KP_RESTORE_HISTORY === "1";
for (const runtime of ["node", "go"])
  test(runtime + " preserve the selected snapshot and reconcile lost restore responses", async (t) => {
    const previous = { ...process.env };
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-backup-ui-")));
    process.env.KIMEPOP_GUI_HOME = path.join(dir, "private");
    process.env.DATABASE_URL = "app.db";
    const root = path.join(dir, "ledger");
    t.after(() => {
      process.env = previous;
      fs.rmSync(dir, { recursive: true, force: true });
    });
    const [exe, ...args] =
      runtime === "go" ? [process.env.KIMEPOP_GO] : [process.execPath, require.resolve("../../bin/cli")];
    execFileSync(exe, [...args, "new", "ledger", "--db", "sqlite"], { cwd: dir, stdio: "pipe" });
    if (inspectRevision) {
      const env = {
        ...require("../../scripts/verify-gui.cjs").testEnvironment(process.env, dir),
        DB_DRIVER: "sqlite", DATABASE_URL: path.join(root, "app.db"),
        GOMAXPROCS: "2", GOFLAGS: "-p=1", GOPROXY: "off", NODE_ENV: "test",
      };
      const run = (...command) => execFileSync(exe, [...args, ...command], { cwd: root, env, stdio: "pipe" });
      run("m", "ticket", "-f", "title:string!");
      run("migrate", "create", "tickets");
      run("migrate", "apply");
      run("m", "zone", "-f", "title:string!");
      run("migrate", "create", "zones");
    }
    const source = new DatabaseSync(path.join(root, "app.db"));
    source.exec("create table fixture(n INTEGER);insert into fixture values (17)");
    source.close();
    const host = await require("../../gui/server")({ port: "0", chooseFolder: async () => root });
    t.after(() => host.close());
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 930 }, reducedMotion: "reduce" });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.setDefaultTimeout(5500);
    const btn = (name) => page.getByRole("button", { name, exact: true }).last(),
      click = (name) => btn(name).click();
    const see = (text) => page.getByText(text).first().waitFor();
    const capture = async (name) => {
      assert.ok(
        await page.evaluate(
          () =>
            document.body.scrollWidth <= innerWidth &&
            Array.from(document.querySelectorAll("dialog[open]")).every(
              (d) => d.scrollWidth <= d.clientWidth + 1,
            ),
        ),
      );
      assert.ok(
        await page.evaluate(() =>
          Array.from(document.querySelectorAll("dialog[open] footer,.data-page .data-actions")).every(
            (parent) => {
              const rows = new Map();
              for (const child of parent.querySelectorAll(":scope > button")) {
                const { top, height } = child.getBoundingClientRect();
                if (rows.has(top) && rows.get(top) !== height) return false;
                rows.set(top, height);
              }
              return true;
            },
          ),
        ),
      );
      if (process.env.KP_EVIDENCE)
        await page.screenshot({
          path: path.join(process.env.KP_EVIDENCE, "backup-" + runtime + "-" + name + ".png"),
        });
    };
    const posts = [],
      lookups = [],
      copyChecks = [];
    let session;
    let challenge = false;
    let lost = false,
      hold = false,
      allowLookup = false;
    await page.route("**/database", async (route) => {
      session = route.request().headers()["x-kimepop-session"];
      const request = route.request().postDataJSON();
      if (request.action === "commit") {
        posts.push(request.id);
        if (challenge) {
          challenge = false;
          const home = process.env.KIMEPOP_GUI_HOME;
          const privateDir = path.join(home, fs.readdirSync(home)[0]);
          fs.writeFileSync(path.join(privateDir, request.id + ".db"), "existing data", { flag: "wx" });
        }
      }
      if (request.action === "status") lookups.push(request.id);
      if (request.action === "verify-copy") {
        copyChecks.push(request);
        if (copyChecks.length === 1) return route.abort();
      }
      if (lost && request.action === "commit") {
        await route.fetch();
        return route.abort();
      }
      if (hold && request.action === "prepare") {
        hold = false;
        return route.abort();
      }
      if (lost && request.action === "status" && !allowLookup) return route.abort();
      return route.continue();
    });
    await page.goto("http://127.0.0.1:" + host.address().port + "/");
    for (const name of ["Open project", "Choose folder…", "Console", "Backups & restore"]) await click(name);
    await see(/No backups yet/);
    await click("Create backup");
    await click("Back up app.db");
    await see("Backup verified");
    const before = await page.evaluate(async () =>
      fetch("/database", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Kimepop-Session": location.hash.split("=")[1] },
        body: JSON.stringify({ action: "read" }),
      }).then((r) => r.json()),
    );
    const snapshot = before.history[0];
    await capture("wide");
    await click("Details");
    await see(snapshot.id);
    await page.keyboard.press("Escape");
    assert.ok(await btn("Details").evaluate((e) => e === document.activeElement));
    await click("Restore copy");
    const field = page.getByLabel("New database name", { exact: true });
    assert.ok(
      await btn("Review restore").evaluate(
        (b) => b.type === "submit" && b.form === document.querySelector("dialog[open] form"),
      ),
    );
    await field.fill("copyAlpha");
    await page.evaluate(() => history.back());
    await click("Keep editing");
    assert.match(page.url(), /view=backups/);
    assert.equal(await field.inputValue(), "copyAlpha");
    await page.setViewportSize({ width: 768, height: 680 });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.keyboard.press("Escape");
    await click("Keep editing");
    hold = true;
    await click("Review restore");
    await see(/Review unavailable/);
    await btn("Review restore").waitFor();
    assert.equal(await btn("Review restore").isEnabled(), true);
    assert.equal(await field.inputValue(), "copyAlpha");
    await capture("draft");
    await field.press("Enter");
    await btn("Restore copyAlpha").waitFor();
    assert.match(await page.getByRole("dialog").last().innerText(), new RegExp(snapshot.id));
    await capture("versions");
    const verdict = inspectRevision ? "Snapshot is behind" : "Migration history not verified";
    const summary = await page.getByRole("dialog").last().innerText();
    assert.ok(summary.includes(verdict), "Restore must distinguish absent history from an older database");
    if (inspectRevision)
      assert.ok(summary.includes("Snapshot revision 1") && summary.includes("Project revision 2"));
    assert.ok(await btn("Restore copyAlpha").evaluate((button) =>
      button.getBoundingClientRect().bottom <= button.closest("dialog").getBoundingClientRect().bottom),
      "The action must fit the 768 × 680 review viewport");
    await page.keyboard.press("Escape");
    assert.equal(await field.inputValue(), "copyAlpha");
    await click("Review restore");
    challenge = true;
    await click("Restore copyAlpha");
    await see(/destination already exists/);
    assert.equal(await field.inputValue(), "copyAlpha");
    assert.equal(posts.length, 2);
    await capture("rejected");
    await page.setViewportSize({ width: 320, height: 410 });
    await page.emulateMedia({ forcedColors: "active" });
    await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
    await field.fill("invalid name");
    await click("Review restore");
    await see(/unused database name/);
    assert.ok(
      await page
        .locator("dialog [role=alert]")
        .last()
        .evaluate(
          (e) => e.getBoundingClientRect().top >= 0 && e.getBoundingClientRect().bottom <= innerHeight,
        ),
    );
    await capture("invalid");
    await field.fill("recoveryOne");
    await click("Review restore");
    await btn("Restore recoveryOne").waitFor();
    await page.getByText(verdict, { exact: true }).scrollIntoViewIfNeeded();
    await capture("short-version");
    await btn("Restore recoveryOne").scrollIntoViewIfNeeded();
    assert.ok(
      await btn("Restore recoveryOne").evaluate(
        (e) => e.getBoundingClientRect().top >= 0 && e.getBoundingClientRect().bottom <= innerHeight,
      ),
    );
    assert.ok(
      await page.evaluate(() => {
        const ids = Array.from(document.querySelectorAll("dialog[open] [id]")).map((e) => e.id);
        return ids.length === new Set(ids).size;
      }),
    );
    await capture("short");
    const db = new DatabaseSync(path.join(root, "app.db"));
    db.exec("UPDATE fixture SET n=99");
    db.close();
    lost = true;
    await click("Restore recoveryOne");
    await btn("Check status").waitFor();
    await page.reload();
    await btn("Check status").waitFor();
    assert.ok(await btn("Create backup").isDisabled());
    assert.ok(await btn("Restore copy").isDisabled());
    await capture("lookup");
    allowLookup = true;
    await click("Check status");
    await see(/Restored recoveryOne/);
    assert.equal(posts.length, 3);
    assert.equal(new Set(posts).size, 3);
    assert.ok(lookups.length >= 3 && lookups.every((id) => id === posts[2]));
    const home = process.env.KIMEPOP_GUI_HOME;
    const stateDir = path.join(home, fs.readdirSync(home)[0]);
    const config = JSON.parse(fs.readFileSync(path.join(stateDir, "settings.json")));
    assert.equal(config.active, "");
    assert.equal(config.profiles.length, 1);
    const copy = new DatabaseSync(config.profiles[0].uri, { readOnly: true });
    assert.equal(copy.prepare("select n from fixture").get().n, 17);
    copy.close();
    const history = JSON.parse(fs.readFileSync(path.join(stateDir, "backups.json")));
    assert.equal(fs.readFileSync(path.join(stateDir, posts[1] + ".db"), "utf8"), "existing data");
    assert.equal(history.length, 2);
    assert.equal(history[0].id, posts[2]);
    assert.equal(history[0].backup, snapshot.id);
    await capture("confirmed");
    await page.setViewportSize({ width: 1440, height: 930 });
    await page.emulateMedia({ forcedColors: "none", colorScheme: "light" });
    await page.evaluate(() => document.documentElement.style.removeProperty("font-size"));
    await page.locator('[data-return-key="snapshot-' + posts[2] + '"]').getByRole("button", { name: "Details" }).click();
    await see("At restore review · " + verdict);
    await capture("receipt");
    await page.keyboard.press("Escape");
    await btn("Check copy").focus();
    await page.keyboard.press("Enter");
    await see("Copy check unavailable");
    await click("Check again");
    const outcome = inspectRevision ? "Copy is behind" : "No migration files";
    await see(outcome);
    await see("Copy bytes match the backup.");
    assert.equal(copyChecks.length, 2);
    assert.equal(copyChecks[1].id, posts[2]);
    assert.deepEqual(Object.keys(copyChecks[1]).sort(), ["action", "id", "revision", "source"]);
    await capture("copy-check");
    await page.setViewportSize({ width: 768, height: 680 });
    await page.emulateMedia({ colorScheme: "dark" });
    await capture("copy-check-dark");
    const edited = new DatabaseSync(config.profiles[0].uri);
    edited.exec("UPDATE fixture SET n=18");
    edited.close();
    await click("Check again");
    await see("Copy bytes differ from the backup.");
    await see(outcome);
    await page.setViewportSize({ width: 320, height: 410 });
    await page.emulateMedia({ forcedColors: "active" });
    await page.evaluate(() => document.documentElement.style.fontSize = "200%");
    const retry = btn("Check again");
    await retry.focus();
    const response = page.waitForResponse((r) => r.url().endsWith("/database") &&
      r.request().postDataJSON()?.action === "verify-copy");
    await page.keyboard.press("Enter");
    assert.equal((await response).status(), 200);
    await see("Copy bytes differ from the backup.");
    assert.equal(copyChecks.length, 4);
    assert.ok(await retry.evaluate((button) => document.activeElement === button),
      "The focused Check again button must stay reachable after a keyboard retry");
    await btn("Done").scrollIntoViewIfNeeded();
    assert.ok(await retry.evaluate((button) => {
      const rect = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
    }));
    await capture("copy-check-short");
    await page.keyboard.press("Escape");
    assert.ok(await btn("Check copy").evaluate((b) => b === document.activeElement));
    assert.equal(JSON.parse(fs.readFileSync(path.join(stateDir, "settings.json"))).active, "");
    assert.equal(posts.length, 3, "A copy check must never dispatch a write");
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(stateDir, "backups.json"))), history);
    await page.setViewportSize({ width: 1440, height: 930 });
    await page.emulateMedia({ forcedColors: "none", colorScheme: "light" });
    await page.evaluate(() => document.documentElement.style.removeProperty("font-size"));
    // Pause the real SQLite backup before bytes are copied. Reload while
    // the global host is busy, then recover the same attempt via status.
    lost = false;
    const sqlite = require("node:sqlite"),
      originalBackup = sqlite.backup;
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    let started;
    const running = new Promise((resolve) => {
      started = resolve;
    });
    sqlite.backup = async (...args) => {
      started();
      await gate;
      return originalBackup(...args);
    };
    try {
      await click("Create backup");
      await click("Back up app.db");
      await running;
      // A busy host can still reconcile another request in this folder. No
      // permission to schedule work, or to look up other sessions, is implied.
      const origin = new URL(page.url()).origin;
      const id = require("node:crypto").randomUUID();
      const operation = (action, key = session) =>
        fetch(origin + "/operations", {
          method: "POST",
          headers: { Origin: origin, "Content-Type": "application/json", "X-Kimepop-Session": key },
          body: JSON.stringify({ action, id }),
        });
      assert.equal((await operation("lookup", "expired")).status, 403);
      assert.equal((await operation("schedule")).status, 409);
      const receipt = await operation("lookup");
      assert.equal(receipt.status, 200);
      assert.equal((await receipt.json()).received, false);
      await page.reload();
      await see(/Running · backup/);
      assert.equal(await btn("Create backup").count(), 0);
      await capture("running");
    } finally {
      release();
      sqlite.backup = originalBackup;
    }
    for (
      let i = 0;
      i < 100 && JSON.parse(fs.readFileSync(path.join(stateDir, "backups.json")))[0].status === "running";
      i++
    )
      await new Promise((r) => setTimeout(r, 25));
    await click("Check status");
    await see(/Backup verified/);
    const completed = JSON.parse(fs.readFileSync(path.join(stateDir, "backups.json")));
    assert.equal(posts.length, 4);
    assert.equal(lookups.at(-1), posts[3]);
    assert.equal(completed.length, 3);
    assert.equal(completed[0].id, posts[3]);
    assert.equal(completed[0].status, "complete");
    // A second review in another tab invalidates the first. The old
    // confirmation must close and offer a fresh review, never a stale resend.
    await click("Create backup");
    await btn("Back up app.db").waitFor();
    const replacement = await page.evaluate(async () => {
      const call = async (data) =>
        fetch("/database", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Kimepop-Session": location.hash.split("=")[1] },
          body: JSON.stringify(data),
        }).then((r) => r.json());
      const settings = await call({ action: "read" });
      const plan = await call({ action: "prepare", operation: "backup", revision: settings.revision });
      return plan.id;
    });
    await click("Back up app.db");
    await see(/Review a fresh database operation/);
    assert.equal(await page.locator("dialog[open]").count(), 0);
    assert.notEqual(posts[4], replacement);
    assert.equal(JSON.parse(fs.readFileSync(path.join(stateDir, "backups.json"))).length, 3);
    await click("Create backup");
    await btn("Back up app.db").waitFor();
    await page.keyboard.press("Escape");
    assert.deepEqual(errors, []);
  });
