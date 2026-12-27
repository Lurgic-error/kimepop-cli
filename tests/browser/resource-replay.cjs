const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const { sample } = require("../fixtures/workflow-service.cjs");

for (const runtime of ["go", "node"])
  test(
    runtime + " keeps endpoint retries separate from business actions through review and reload",
    { timeout: 180000 },
    async (t) => {
      const gui = await require("../../gui/server")({ port: "0", chooseFolder: null });
      t.after(() => gui.close());
      const browser = await browserType.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({
        viewport: { width: 1440, height: 900 },
        colorScheme: "light",
        reducedMotion: "reduce",
      });
      const failures = [];
      page.on("pageerror", (error) => failures.push(error.name));
      page.setDefaultTimeout(12000);
      const design = await sample(runtime);
      design.database = "mysql";
      design.nodeDatabase = "mongodb";
      const [mod] = design.modules;
      mod.statuses = [];
      mod.behavior = {
        customActions: {
          rename: {
            method: "PATCH",
            path: "rename",
            from: [],
            to: [],
            event: "RENAMED",
            permission: "claim:rename",
            input: { note: { type: "string", required: true } },
            set: { evidence: "input.note" },
          },
        },
      };
      await page.addInitScript((d) => {
        if (!localStorage.getItem("kimepop.design.1"))
          localStorage.setItem("kimepop.design.1", JSON.stringify(d));
      }, design);
      const read = () =>
        page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")).modules[0].behavior);
      const base = "http://127.0.0.1:" + gui.address().port + "/?module=claim&view=";
      const dialog = page.locator("dialog[open]").last();
      const button = (name) => page.getByRole("button", { name, exact: true });
      const snap = async (name) => {
        if (process.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(process.env.KP_EVIDENCE, "retry-" + runtime + "-" + name + ".png"),
          });
      };
      await page.goto(base + "endpoints");
      await button("Edit endpoints").press("Enter");
      await snap("start");
      const window = dialog.getByLabel("Create and update replay window in seconds", { exact: true });
      assert.equal(await window.count(), 1, "The managed document database must expose request replay");
      await window.fill("0");
      await button("Review endpoints").click();
      await dialog.getByText(/1 to 2,592,000 seconds/).waitFor();
      assert.equal((await read()).idempotencySeconds, undefined);
      await window.fill("120");
      await window.press("Escape");
      await button("Keep editing").click();
      assert.equal(await window.inputValue(), "120");
      for (const [width, theme, text] of [
        [1440, "light", 100],
        [768, "dark", 100],
        [320, "light", 200],
        [768, "forced", 100],
      ]) {
        await page.setViewportSize({ width, height: 820 });
        await page.emulateMedia({
          colorScheme: theme === "dark" ? "dark" : "light",
          forcedColors: theme === "forced" ? "active" : "none",
        });
        await page.evaluate((scale) => {
          document.documentElement.style.fontSize = scale + "%";
        }, text);
        await window.focus();
        await window.scrollIntoViewIfNeeded();
        await snap(width + "-" + theme + "-" + text);
        const fit = await window.evaluate((input) => {
          const r = input.getBoundingClientRect(),
            d = input.closest("dialog");
          return (
            r.x >= 0 &&
            r.right <= innerWidth + 1 &&
            r.y >= 0 &&
            r.bottom <= innerHeight + 1 &&
            d.scrollWidth <= d.clientWidth + 2 &&
            document.documentElement.scrollWidth <= innerWidth + 1
          );
        });
        assert.ok(fit, "replay input fits at " + width + " and " + text + "% text");
        assert.equal(await window.inputValue(), "120");
      }
      await page.emulateMedia({ colorScheme: "light", forcedColors: "none" });
      await button("Review endpoints").press("Enter");
      await dialog.getByText(/120 seconds/).waitFor();
      await button("Apply endpoints").click();
      await page.reload();
      await button("Edit endpoints").waitFor();
      assert.equal((await read()).idempotencySeconds, 120);
      await page.goto(base + "actions");
      await button("Edit action rename").click();
      const action = dialog.getByLabel("Replay window in seconds", { exact: true });
      if (runtime === "node") {
        assert.equal(await action.count(), 0, "unsupported action retries must remain unavailable");
        await button("Cancel").click();
        assert.equal((await read()).idempotencySeconds, 120);
        assert.deepEqual(failures, []);
        return;
      }
      await action.fill("900");
      await button("Save action").click();
      await dialog.getByText(/Replay for 900 s/).waitFor();
      await button("Apply action").click();
      await page.reload();
      await button("Edit action rename").waitFor();
      const saved = await read();
      assert.equal(saved.idempotencySeconds, 120);
      assert.equal(saved.customActions.rename.replaySeconds, 900);
      assert.deepEqual(failures, []);
    },
  );
