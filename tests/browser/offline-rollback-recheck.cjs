const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const { bookshop, go } = require("../fixtures/offline-rollback.cjs");

for (const runtime of ["go", "node"])
  test(
    runtime + " rechecks offline rollback after the missing revision is saved, without a database write",
    { skip: runtime === "go" && !go, timeout: 90000 },
    async (t) => {
      const ctx = await bookshop(t, runtime);
      const browser = await browserType.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({
        viewport: { width: 320, height: 640 },
        reducedMotion: "reduce",
        colorScheme: runtime === "go" ? "dark" : "light",
      });
      page.setDefaultTimeout(15000);
      const calls = [],
        errors = [];
      page.on("pageerror", (e) => errors.push(e.name));
      page.on("response", (response) => {
        const route = new URL(response.url()).pathname;
        if (route.startsWith("/fields/") && response.request().method() === "POST")
          calls.push([route, response.status(), response.request().postDataJSON()]);
      });
      const original = await ctx.input();
      await page.goto(ctx.server.origin + "/?view=migrations#project=" + (await ctx.server.open()));
      const open = page.getByRole("button", { name: "Offline rollback plan", exact: true });
      await open.waitFor();
      await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
      await open.press("Enter");
      const dialog = page.locator("dialog[open]").last();
      async function checkLayout(step) {
        if (process.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(process.env.KP_EVIDENCE, runtime + "-recheck-" + step + ".png"),
          });
        const metrics = await dialog.evaluate((node) => ({
          overflow: node.scrollWidth - node.clientWidth,
          actions: [...node.querySelectorAll("footer button")].map((b) => {
            // Use the computed size. Subtracting viewport coordinates in
            // Firefox introduces different floating-point tails per row.
            const height = parseFloat(getComputedStyle(b).height);
            const { top, left, right, bottom } = b.getBoundingClientRect();
            return {
              height,
              overflow: b.scrollWidth - b.clientWidth,
              outside: Math.max(-top, -left, right - innerWidth, bottom - innerHeight),
            };
          }),
        }));
        assert.ok(
          metrics.overflow <= 1 &&
            metrics.actions.length > 0 &&
            new Set(metrics.actions.map((b) => b.height)).size === 1 &&
            metrics.actions.every((b) => b.height > 0 && b.overflow <= 1 && b.outside <= 1),
          step + " controls at 320 px with enlarged text " + JSON.stringify(metrics),
        );
      }
      const error = dialog.getByRole("alert");
      await error.waitFor();
      assert.match(await error.innerText(), /No saved revision/);
      assert.deepEqual(calls, [["/fields/revision", 422, original]]);

      // Simulate the developer saving a revision from another terminal.
      ctx.create("initial");
      const files = ctx.revisions();
      const saved = await ctx.input();
      assert.notEqual(saved.revision, original.revision);
      const retry = dialog.getByRole("button", { name: "Check again", exact: true });
      await retry.focus();
      assert.ok(await retry.evaluate((b) => b === document.activeElement));
      await checkLayout("missing");
      await page.keyboard.press("Enter");
      await error.waitFor();
      assert.match(await error.innerText(), /project changed/i);
      await checkLayout("changed");
      assert.equal(await retry.count(), 0, "Repeating the stale revision cannot succeed");
      const reload = dialog.getByRole("button", { name: "Reload project", exact: true });
      const url = page.url();
      await Promise.all([page.waitForEvent("load"), reload.press("Enter")]);
      await open.waitFor();
      await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
      assert.equal(page.url(), url);
      assert.equal(await dialog.count(), 0);
      await open.press("Enter");
      await dialog.getByRole("heading", { name: "Offline rollback plan", exact: true }).waitFor();
      assert.equal(await error.count(), 0);
      assert.match(await dialog.innerText(), /000001-initial\.json/);
      assert.match(await dialog.innerText(), /No database was checked/i);
      await checkLayout("review");
      assert.equal(await dialog.getByRole("button", { name: /Apply|Roll back|Create revision/ }).count(), 0);
      assert.deepEqual(calls, [
        ["/fields/revision", 422, original],
        ["/fields/revision", 422, original],
        ["/fields/revision", 200, saved],
      ]);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      assert.ok(await open.evaluate((b) => b === document.activeElement));
      assert.deepEqual(ctx.revisions(), files);
      assert.ok(ctx.databaseAbsent());
      assert.deepEqual(errors, []);
    },
  );
