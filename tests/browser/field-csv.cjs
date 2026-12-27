const test = require("node:test");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const fs = require("node:fs");
const path = require("node:path");
const gui = require("../../gui/server");
const fixture = require("../field-csv-fixture.cjs");
for (const go of [false, true])
  test(
    (go ? "Go" : "Node") +
      " CSV corrections preserve selections, reject stale rows and recover a committed write",
    async (t) => {
      // Release listeners before the fixture removes its database and
      // folders, even when a browser step or later cleanup fails.
      let server, browser;
      t.after(async () => {
        try {
          await browser?.close();
        } finally {
          if (server?.listening) await new Promise(resolve => {
            server.close(resolve);
            server.closeAllConnections();
          });
        }
      });
      const { root, env, records, setVersion, audit, invoke, fill, sample } = fixture(t, go);
      process.env.DATABASE_URL = env.DATABASE_URL;
      process.env.KIMEPOP_GUI_HOME = env.KIMEPOP_GUI_HOME;
      server = await gui({ port: "0", chooseFolder: async () => root });
      browser = await chromium.launch();
      const page = await browser.newPage({ viewport: { width: 1440, height: 920 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(6500);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("dialog", (dialog) => dialog.accept());
      await page.goto("http://127.0.0.1:" + server.address().port + "/");
      const button = (name) => page.getByRole("button", { name, exact: true }).first();
      const click = (name) => button(name).click();
      const panel = page.locator("dialog.field-flow");
      const file = panel.locator("input[type=file]");
      const load = (content, name = "corrections.csv") =>
        file.setInputFiles({ name, mimeType: "text/csv", buffer: Buffer.from(content) });
      const expectText = async (text) => panel.getByText(text).first().waitFor();
      const preview = async trigger => {
        const [result] = await Promise.all([
          page.waitForResponse(r => new URL(r.url()).pathname === "/fields/preview" && r.request().method() === "POST", {timeout:40000}),
          trigger(),
        ]);
        assert.ok([200,422].includes(result.status()),"Unexpected CSV preview response "+result.status());
      };
      const review = async () => {
        await preview(() => click("Review CSV"));
        await expectText(/6 corrections.+2 records/);
        // Record IDs and fields have separate lines. Check each correction
        // against its own row, independent of wrapping and review order.
        const corrections = await panel.locator(".repair-list > div").evaluateAll((rows) =>
          rows.map((row) => [
            row.querySelector(".record-id").innerText,
            row.querySelector("bdi").innerText,
            row.querySelector("code").innerText,
          ]),
        );
        const expected = [
          ["R-01", "title", 'hello, "world"'],
          ["R-01", "units", 0],
          ["R-01", "active", false],
          ["R-02", "rate", -2.5],
          ["R-02", "memo", "first\nsecond"],
          ["R-02", "priority", "high"],
        ];
        assert.deepEqual(
          corrections.sort(),
          expected.map(([id, field, value]) => [id, field, "Correct → " + JSON.stringify(value)]).sort(),
        );
        assert.doesNotMatch(
          await panel.innerText(),
          /privateCode|never-export|valid title|archived|old|untouched/,
        );
        assert.ok(await button("Apply backfill").isDisabled());
        await page.getByLabel("Operator ID").fill("operator");
        await page.getByRole("checkbox", { name: /backup/ }).check();
      };
      t.after(async () => {
        if (!page.isClosed() && panel && (await panel.count()))
          t.diagnostic("Final dialog: " + (await panel.innerText()).slice(0, 360));
      });
      await click("Open project");
      await click("Choose folder…");
      await click("Project tools");
      await click("Schema migration");
      await preview(() => click("CSV corrections"));
      const downloaded = page.waitForEvent("download");
      await click("Download CSV template");
      const template = fs.readFileSync(await (await downloaded).path(), "utf8");
      assert.equal(template, invoke(["--csv-template"]));
      assert.doesNotMatch(template, /R-03|privateCode|never-export|valid title|_id|untouched/);
      require("../../scripts/acceptance/control-receipt.cjs").confirm("corrections-csv");
      assert.ok(await button("Review CSV").isDisabled());
      await load("invalid", "test.txt");
      await expectText(/Choose one UTF-8/);
      await load("x".repeat(262145));
      await expectText(/Choose one UTF-8/);
      await load(template + template.split("\r\n")[1] + "\r\n");
      await preview(() => click("Review CSV"));
      await expectText(/duplicated, protected or stale/);
      await click("Remove CSV");
      assert.ok(await button("Review CSV").isDisabled());
      const csv = fill(template, sample);
      await load(csv);
      await expectText(/corrections.csv/);
      await expectText(new RegExp("text/csv.*" + Buffer.byteLength(csv) + " bytes"));
      for (const width of [1440, 768, 320]) {
        await page.setViewportSize({ width, height: width === 320 ? 620 : 900 });
        await page.emulateMedia({ colorScheme: width === 1440 ? "light" : "dark" });
        if (width === 320) await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
        assert.ok(await panel.evaluate((p) => p.scrollWidth <= p.clientWidth));
        const heights = await panel
          .locator("footer button")
          .evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().height));
        assert.equal(heights.length, 2);
        assert.equal(heights[0], heights[1]);
        if (process.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(process.env.KP_EVIDENCE, (go ? "go" : "node") + "-csv-" + width + ".png"),
          });
      }
      await page.keyboard.press("Escape");
      await click("Keep editing");
      await button("Review CSV").focus();
      await preview(() => page.keyboard.press("Enter"));
      await expectText(/6 corrections.+2 records/);
      assert.ok(await panel.evaluate((p) => p.scrollWidth <= p.clientWidth));
      await panel.getByRole("button", { name: "Back", exact: true }).click();
      await expectText(/corrections.csv/);
      await panel.getByRole("button", { name: "Back", exact: true }).click();
      await click("Keep editing");
      await page.evaluate(() => (document.documentElement.style.fontSize = ""));
      await page.setViewportSize({ width: 1060, height: 800 });
      await review();
      assert.equal(audit(), 0);
      setVersion(2);
      await Promise.all([
        page.waitForResponse(r => new URL(r.url()).pathname === "/fields/apply" && r.request().method() === "POST", {timeout:60000}),
        click("Apply backfill"),
      ]);
      await expectText(/duplicated, protected or stale/);
      await expectText(/corrections.csv/);
      assert.equal(audit(), 0);
      setVersion(1);
      await review();
      let calls = 0;
      await page.route("**/fields/apply", async (route) => {
        calls++;
        const response = await route.fetch({timeout:60000});
        assert.equal((await response.json()).status, "complete");
        await route.abort("failed");
      });
      // The intercepted request first commits the real migration. Wait
      // for that request to lose its reply before checking recovery UI.
      await Promise.all([
        page.waitForEvent("requestfailed", {
          predicate: r => new URL(r.url()).pathname === "/fields/apply" && r.method() === "POST",
          timeout: 65000,
        }),
        click("Apply backfill"),
      ]);
      await button("Check status").waitFor();
      assert.equal(audit(), 2);
      const storage = await page.evaluate(() => JSON.stringify([sessionStorage, localStorage]));
      assert.doesNotMatch(storage, /corrections.csv|hello|never-export|row-[a-f0-9]{24}/);
      // Simulate unavailable, unrelated, pending and uncertain lookups independently
      // of the real commit and the final receipt read. Never resend on any of them.
      let checks = 0;
      await page.route("**/fields/status", async (route) => {
        checks++;
        const id = route.request().postDataJSON().id;
        if (checks === 1) return route.abort("failed");
        if (checks === 2)
          return route.fulfill({ json: { kind: "fields", id: "wrong", status: "complete", applied: 123 } });
        if (checks === 3)
          return route.fulfill({ json: { kind: "fields", id, target: "ticket", status: "pending" } });
        if (checks === 4)
          return route.fulfill({
            json: {
              kind: "fields",
              id,
              target: "ticket",
              status: "unconfirmed",
              message: "Receipt unavailable.",
            },
          });
        return route.continue();
      });
      await click("Check status");
      await expectText(/Status unavailable/);
      await click("Check status");
      await expectText(/matching receipt/);
      await click("Check status");
      await expectText(/still running/);
      await click("Check status");
      await expectText(/Check saved data/);
      await page.reload();
      await expectText(/2 records updated/);
      assert.equal(checks, 5);
      assert.equal(audit(), 2);
      assert.equal(calls, 1);
      assert.equal(records()[0].title, 'hello, "world"');
      assert.equal(records()[0].units, 0);
      assert.equal(records()[0].active, false);
      assert.equal(records()[1].priority, "high");
      assert.equal(records()[1].source, undefined);
      const receipts = fs
        .readdirSync(env.KIMEPOP_GUI_HOME, { recursive: true })
        .filter((f) => /migrations\/.+\.json$/.test(f))
        .map((f) => fs.readFileSync(path.join(env.KIMEPOP_GUI_HOME, f), "utf8"));
      assert.equal(receipts.length, 2);
      assert.doesNotMatch(receipts.join(""), /corrections.csv|hello|never-export|row-[a-f0-9]{24}/);
      await click("Done");
      assert.deepEqual(errors, []);
    },
  );
