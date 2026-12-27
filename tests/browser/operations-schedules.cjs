const { test } = require("node:test");
const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { execFileSync } = require("node:child_process");
const { chromium } = require("playwright");
for (const runtime of ["node", "go"])
  test(
    runtime + " GUI backups, scoped event subscriptions and uncertain response recovery",
    { timeout: 160000 },
    async (t) => {
      const prev = { ...process.env },
        dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-scheduled-")));
      t.after(() => {
        process.env = prev;
        fs.rmSync(dir, { recursive: true, force: true });
      });
      const go = runtime === "go",
        root = path.join(dir, "demo");
      for (const key of [
        "TENANT_ID",
        "JWT_ISSUER",
        "JWT_AUDIENCE",
        "KIMEPOP_ACCOUNT_POLICY",
        "KIMEPOP_TENANT_MODE",
      ])
        delete process.env[key];
      Object.assign(process.env, {
        KIMEPOP_GUI_HOME: path.join(dir, "private"),
        APP_ENV: "development",
        AUTH_MODE: "dev",
        NODE_ENV: "test",
        LOG_LEVEL: "silent",
        DB_DRIVER: "sqlite",
        DATABASE_URL: path.join(root, "app.db"),
        GOMAXPROCS: "1",
      });
      const run = (cwd, ...args) =>
        execFileSync(
          go ? process.env.KIMEPOP_GO : process.execPath,
          go ? args : [require.resolve("../../bin/cli"), ...args],
          { cwd, stdio: "pipe" },
        );
      run(dir, "new", "demo", "--db", "sqlite");
      for (const name of ["ticket", "team"]) run(root, "m", name, "-f", "name:string!");
      if (go) {
        run(root, "migrate", "create", "initial");
        run(root, "migrate", "apply");
      } else execFileSync(process.execPath, ["src/db.js", "migrate"], { cwd: root, stdio: "pipe" });
      const gui = await require("../../gui/server")({ port: "0", chooseFolder: async () => root });
      const browser = await chromium.launch();
      t.after(async () => {
        await browser.close();
        gui.close();
      });
      const page = await browser.newPage({ viewport: { width: 1440, height: 940 } });
      page.setDefaultTimeout(13500);
      const btn = (name) => page.getByRole("button", { name, exact: true }).last(),
        click = (name) => btn(name).click();
      const capture = async (name) => {
        if (process.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(process.env.KP_EVIDENCE, "ops-schedules-" + runtime + "-" + name + ".png"),
          });
      };
      const base = "http://127.0.0.1:" + gui.address().port;
      const errors = [];
      page.on("pageerror", (err) => errors.push(err.name));
      await page.goto(base + "/");
      await click("Open project");
      await click("Choose folder…");
      await btn("Review changes").waitFor();
      const hash = new URL(page.url()).hash;
      const open = (view) => page.goto(base + "/?view=" + view + hash);
      const act = (action, fields = {}) =>
        page.evaluate(
          async ({ action, fields }) => {
            const headers = {
              "Content-Type": "application/json",
              "X-Kimepop-Session": new URLSearchParams(location.hash.slice(1)).get("project"),
            };
            const send = (url, d) => fetch("/" + url, { method: "POST", headers, body: JSON.stringify(d) });
            const { revision } = await (await send("project", {})).json();
            const response = await send("operations", {
              action,
              id: crypto.randomUUID(),
              confirmed: true,
              revision,
              ...fields,
            });
            return response.ok ? response.json() : { error: response.status };
          },
          { action, fields },
        );
      const wait = async (check) => {
        for (let i = 0; i < 230; i++) {
          const state = await act("status");
          if (check(state)) return state;
          await page.waitForTimeout(300);
        }
        throw Error("Task timeout");
      };
      const sizing = async (name, submit) => {
        for (const width of [1440, 768, 320]) {
          await page.setViewportSize({ width, height: 950 });
          await page.emulateMedia({
            colorScheme: width === 1440 ? "light" : "dark",
            reducedMotion: "reduce",
            forcedColors: width === 320 ? "active" : "none",
          });
          await page.evaluate(
            (w) => (document.documentElement.style.fontSize = w === 320 ? "200%" : ""),
            width,
          );
          const dialog = page.locator("dialog[open]").last();
          assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
          const buttons = await dialog
            .locator("footer button")
            .evaluateAll((els) => els.map((b) => ({ y: b.offsetTop, height: b.offsetHeight })));
          assert.equal(buttons.length, 2);
          if (buttons[0].y === buttons[1].y) assert.equal(buttons[0].height, buttons[1].height);
          await btn(submit).scrollIntoViewIfNeeded();
          await capture(name + "-" + width);
        }
        await page.setViewportSize({ width: 1440, height: 940 });
        await page.emulateMedia({ colorScheme: "light", forcedColors: "none" });
        await page.evaluate(() => (document.documentElement.style.fontSize = ""));
      };
      await open("jobs");
      await click("Schedule backup");
      await page.getByLabel("Private destination name").fill("Nightly");
      await page.getByLabel("Snapshots to keep").fill("3");
      await click("Schedule backup");
      await page.getByText(/Confirm the retention/).waitFor();
      await page.getByRole("checkbox", { name: /After a successful backup/ }).press("Space");
      await sizing("schedule", "Schedule backup");
      // A failed receipt write must stop before the host receives a schedule.
      // Deny only the first attempt in this tab, then retry the same draft.
      let schedules = 0;
      page.on("request", (req) => {
        if (req.url().endsWith("/operations") && req.postDataJSON()?.action === "schedule") schedules++;
      });
      await page.evaluate(() => {
        const write = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
          if (this === sessionStorage && key === "kimepop.operation." + location.hash) {
            Storage.prototype.setItem = write;
            throw new DOMException("Storage full", "QuotaExceededError");
          }
          return write.call(this, key, value);
        };
      });
      await click("Schedule backup");
      const blocked = page
        .getByRole("dialog")
        .getByRole("alert")
        .filter({ hasText: /tab storage/i });
      await blocked.or(btn("Back up now")).or(btn("Check status")).first().waitFor();
      assert.equal(schedules, 0, "The host must not receive a schedule without a recovery ID");
      assert.equal((await act("status")).schedules.length, 0);
      assert.ok(await blocked.evaluate((alert) => alert === document.activeElement));
      assert.equal(await page.getByLabel("Private destination name").inputValue(), "Nightly");
      assert.equal(await page.getByLabel("Snapshots to keep").inputValue(), "3");
      assert.ok(await page.getByRole("checkbox", { name: /After a successful backup/ }).isChecked());
      await sizing("receipt-blocked", "Schedule backup");
      await click("Schedule backup");
      await btn("Back up now").waitFor();
      assert.equal(schedules, 1);
      assert.equal((await act("status")).schedules.length, 1);
      await click("Back up now");
      let submissions = 0;
      await page.route("**/operations", async (route) => {
        if (route.request().postDataJSON()?.task !== "backup") return route.continue();
        submissions++;
        await route.fetch();
        await route.abort();
      });
      await click("Create backup");
      await btn("Check status").waitFor();
      await page.reload();
      const state = await wait((s) => s.runs[0]?.finished);
      assert.equal(state.runs[0].status, "Passed", state.runs[0].message);
      assert.ok(state.runs[0].backup);
      assert.equal(submissions, 1);
      await click("Backups");
      await page.getByText(/Scheduled · Nightly/).waitFor();
      await capture("backups");
      await open("events");
      await click("Event settings");
      await page.getByRole("checkbox", { name: "Domain events" }).press("Space");
      const trigger = btn("Event matching · Contains");
      await trigger.press("ArrowDown");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Escape");
      assert.ok(await trigger.evaluate((el) => document.activeElement === el));
      await trigger.press("Enter");
      await page.keyboard.press("Home");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      await click("Event matching · Exact name");
      await page.getByRole("option", { name: "Contains", exact: true }).click();
      await click("Event matching · Contains");
      await page.getByRole("option", { name: "Action suffix", exact: true }).click();
      await page.getByLabel("Event action suffix").fill("created");
      await page.getByLabel("Filter modules").fill("tick");
      await page.getByRole("checkbox", { name: /^ticket/ }).press("Space");
      await sizing("events", "Save settings");
      await page.keyboard.press("Escape");
      await click("Keep editing");
      let preferenceWrites = 0;
      await page.route("**/operations", async (route) => {
        if (route.request().postDataJSON()?.action !== "notify") return route.fallback();
        preferenceWrites++;
        await route.fetch();
        await route.abort();
      });
      await click("Save settings");
      await btn("Check status").waitFor();
      await page.reload();
      await page.getByText(/The host received the previous operation/).waitFor();
      assert.equal(preferenceWrites, 1);
      await page.reload();
      await page
        .getByText(/Modules · ticket/)
        .first()
        .waitFor();
      const begin = Date.now() - 1500;
      await act("start");
      const started = await wait((s) => s.runs[0]?.kind === "start" && s.runs[0].finished);
      assert.equal(started.server.status, "Running", started.runs[0]?.message);
      for (const endpoint of ["teams", "tickets"]) {
        const r = await fetch(started.server.origin + "/api/v1/" + endpoint, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: "private-contents-" + endpoint }),
        });
        assert.equal(r.status, 201);
      }
      await page.waitForTimeout(400);
      const inbox = (await act("status")).inbox;
      assert.equal(inbox.length, 1, JSON.stringify(inbox.map((e) => e.kind)));
      assert.equal(inbox[0].module, "ticket");
      assert.match(inbox[0].message, /TICKET_CREATED/);
      assert.ok(!JSON.stringify(inbox).includes("private-contents"));
      await page.reload();
      await page
        .getByText(/TICKET_CREATED/)
        .first()
        .waitFor();
      const { scope } = await act("desktopStatus");
      assert.equal((await act("claimDesktop", { since: begin, scope })).domain, 1);
      assert.equal((await act("claimDesktop", { since: begin, scope })).domain, 0);
      await click("Mark read");
      await page.getByText("Read", { exact: true }).first().waitFor();
      await page.reload();
      assert.equal((await act("status")).inbox[0].read, true);
      await act("stop");
      await wait((s) => s.server.status === "Stopped");
      assert.deepEqual(errors, []);
    },
  );
