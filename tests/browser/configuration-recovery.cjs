const test = require("node:test");
const assert = require("node:assert/strict");
const { browserType } = require("./fixture-engine.cjs");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { DatabaseSync } = require("node:sqlite");
const setup = require("../workspace-fixture.cjs");

for (const runtime of ["node", "go"])
  test(
    runtime + " account policy and connection edits reconcile lost writes without re-sending",
    { timeout: 150000 },
    async (t) => {
      const home = fs.mkdtempSync(path.join(os.tmpdir(), "kp-settings-ui-"));
      const old = { ...process.env };
      t.after(() => {
        process.env = old;
        fs.rmSync(home, { recursive: true, force: true });
      });
      process.env.KIMEPOP_GUI_HOME = home;
      process.env.AUTH_MODE = "jwt";
      const { origin, root, request, read } = await setup(t, runtime, "embedded");
      const session = (await request("/service", { name: "catalog", revision: (await read()).revision }))
        .session;
      const config = () => request("/settings", { action: "read" }, 200, session);
      const browser = await browserType.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
      const btn = (name) => page.getByRole("button", { name, exact: true }).first();
      const text = (name) => page.getByText(name, { exact: true }).first();
      const label = (name) => page.getByLabel(name, { exact: true }).first();
      const errors = [];
      page.on("pageerror", (err) => errors.push(err.message));
      page.setDefaultTimeout(10000);
      async function shot(name) {
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
        if (process.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(process.env.KP_EVIDENCE, runtime + "-settings-" + name + ".png"),
          });
      }
      let writes = 0,
        unavailable = false,
        send = true;
      const intercept = async (route) => {
        const body = route.request().postDataJSON();
        if (body.action === "change-status" && unavailable) return route.abort();
        if (!["update", "remove", "activate", "connect", "rename"].includes(body.action))
          return route.continue();
        writes++;
        if (send) {
          const result = await route.fetch();
          assert.equal(result.status(), 200);
        }
        await route.abort();
      };
      await page.goto(origin + "/?view=console#project=" + session);
      await btn("Account policy").click();
      await page.getByRole("heading", { name: "Account policy", level: 1 }).waitFor();
      const secret = randomBytes(40).toString("hex");
      await label("JWT signing secret").fill(secret);
      await page.getByRole("checkbox", { name: "Enable account policy" }).check({ force: true });
      await label("Concurrent sessions").fill("6");
      await btn("Review settings").click();
      assert.ok(!(await page.getByRole("dialog").innerText()).includes(secret));
      assert.ok(
        await page.getByRole("dialog").evaluate((dialog) => {
          const header = dialog.querySelector("header").getBoundingClientRect();
          const list = dialog.querySelector(".data-list").getBoundingClientRect();
          return (
            Math.abs(list.left - header.left) < 1 &&
            Math.abs(list.width - header.width) < 1 &&
            Math.abs(list.top - header.bottom) <= 1
          );
        }),
        "the settings review uses a flush list",
      );
      await page.route("**/settings", intercept);
      await btn("Save settings").click();
      await btn("Check status").waitFor();
      assert.equal(writes, 1);
      assert.equal((await config()).policy.sessionLimit, 6);
      assert.ok(
        !(await page.evaluate(
          (v) => [sessionStorage, localStorage].some((storage) => JSON.stringify(storage).includes(v)),
          secret,
        )),
      );
      await shot("unknown");
      await page.route(
        "**/settings",
        async (route) => {
          assert.equal(route.request().postDataJSON().action, "change-status");
          await route.fulfill({ json: { status: "running" } });
        },
        { times: 1 },
      );
      await btn("Check status").click();
      await text("Running. This change is still being processed.").waitFor();
      assert.equal(await btn("Save settings").count(), 0);
      let release;
      const pause = new Promise((resolve) => {
        release = resolve;
      });
      await page.route(
        "**/settings",
        async (route) => {
          assert.equal(route.request().postDataJSON().action, "change-status");
          await pause;
          await route.abort();
        },
        { times: 1 },
      );
      const lookup = page.waitForRequest((req) => req.url().endsWith("/settings"));
      await btn("Check status").click();
      await lookup;
      await text("Checking status…").waitFor();
      await page.reload();
      release();
      unavailable = true;
      await btn("Check status").click();
      await text("Status unavailable. Check again when the console is reachable.").waitFor();
      unavailable = false;
      await page.reload();
      await btn("Check status").click();
      await text("Settings saved").waitFor();
      assert.equal(await label("Concurrent sessions").inputValue(), "6");
      assert.equal(writes, 1);
      await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
      await page.setViewportSize({ width: 768, height: 880 });
      await shot("policy");

      await page.goto(origin + "/?view=connections#project=" + session);
      new DatabaseSync(path.join(root, "services/catalog/sample.db")).close();
      await btn("Add connection").click();
      await label("Connection name").fill("Archive copy");
      await label("Database file").fill("sample");
      await btn("Test and activate").click();
      const rejection = text("Use a database filename in the project.");
      await rejection.waitFor();
      assert.equal(await label("Connection name").inputValue(), "Archive copy");
      assert.equal(await label("Database file").inputValue(), "sample");
      assert.equal(await btn("Check status").count(), 0);
      assert.equal((await config()).profiles.length, 0);
      assert.ok(
        await rejection.evaluate((element) => document.activeElement === element),
        "the confirmed error should be in focus for correction",
      );
      await page.route("**/database", intercept);
      await label("Database file").fill("sample.db");
      await btn("Test and activate").click();
      await btn("Check status").waitFor();
      await page.reload();
      await page.setViewportSize({ width: 320, height: 580 });
      await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
      await btn("Check status").waitFor();
      await btn("Check status").evaluate((node) => node.scrollIntoView({ block: "end" }));
      assert.ok(
        await btn("Check status").evaluate((node) => {
          const rect = node.getBoundingClientRect();
          return (
            rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight + 1
          );
        }),
        "the recovery action stays in reach at 200%",
      );
      await shot("small");
      await btn("Check status").click();
      await text("Archive copy").waitFor();
      assert.equal((await config()).profiles.length, 1);
      assert.equal(writes, 2);
      const active = (await config()).active;
      assert.equal(await btn("Rename Archive copy").count(), 1);
      await btn("Rename Archive copy").click();
      await label("Connection name").fill("Reporting store");
      await page.keyboard.press("Escape");
      await btn("Keep editing").click();
      assert.equal(await label("Connection name").inputValue(), "Reporting store");
      await shot("rename");
      await btn("Save name").scrollIntoViewIfNeeded();
      const buttons = await page.locator("dialog[open] footer button").evaluateAll((items) =>
        items.map((item) => {
          const { left, right, top, bottom, height } = item.getBoundingClientRect();
          return [
            height,
            left >= 0 &&
              right <= innerWidth &&
              top >= 0 &&
              bottom <= innerHeight + 1 &&
              item.clientWidth >= item.scrollWidth - 1,
          ];
        }),
      );
      await shot("rename-footer");
      assert.equal(buttons.length, 2);
      assert.ok(
        buttons.every(([height, visible]) => visible && height === buttons[0][0]),
        "short confirmation controls stay equally tall and reachable " + JSON.stringify(buttons),
      );
      await btn("Save name").click();
      await btn("Check status").waitFor();
      assert.equal(await label("Connection name").isEditable(), false);
      await page.reload();
      await btn("Check status").click();
      await btn("Rename Reporting store").waitFor();
      assert.equal((await config()).active, active);
      assert.equal((await config()).profiles[0].name, "Reporting store");
      assert.equal(writes, 3);
      send = false;
      await btn("Activate").click();
      await btn("Activate connection").click();
      await btn("Check status").click();
      await btn("Cancel unsent change").click();
      await text("Change cancelled. No settings were saved.").waitFor();
      assert.ok((await config()).active);
      assert.equal(writes, 4);
      assert.deepEqual(errors, []);
    },
  );
