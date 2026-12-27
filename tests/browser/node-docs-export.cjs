const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const { fixture } = require("../fixtures/node-docs-export.cjs");

test(
  "Node API documentation exports all saved routes independently of list search",
  { timeout: 185000 },
  async (t) => {
    const f = fixture(t);
    f.oracle();
    const gui = await require("../../gui/server")({ port: "0", chooseFolder: async () => f.root });
    f.cleanup.push(() => gui.close());
    const browser = await browserType.launch({ env: f.env });
    f.cleanup.push(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    const base = "http://127.0.0.1:" + gui.address().port;
    const button = (name, owner = page) => owner.getByRole("button", { name, exact: true }).first();
    const launch = button("Export docs");
    const dialog = page.getByRole("dialog", { name: "Export docs", exact: true });
    const control = (name) => button(name, dialog);
    const filter = page.getByLabel("Search Generated routes", { exact: true });
    const screenshot = async (stage) => {
      if (f.env.KP_EVIDENCE)
        await page.screenshot({
          path: path.join(f.env.KP_EVIDENCE, "node-docs-" + browserType.name() + "-" + stage + ".png"),
        });
    };
    page.setDefaultTimeout(18000);
    const faults = [],
      downloads = [];
    page.on("pageerror", (e) => faults.push(e.name));
    page.on("download", (d) => downloads.push(d.suggestedFilename()));
    page.on("request", (req) => {
      if (new URL(req.url()).origin !== base) faults.push("unexpected destination");
    });
    await page.goto(base);
    await page.locator("#startup").waitFor({ state: "hidden", timeout: 30000 });
    const denial = await page.evaluate(
      async () =>
        (
          await fetch("/admin", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "exportDocs" }),
          })
        ).status,
    );
    assert.equal(denial, 403);
    await button("Open project").click();
    await button("Choose folder…").click();
    await button("Review changes").waitFor();
    const url = base + "/?view=docs" + new URL(page.url()).hash;
    await page.goto(url);
    await filter.fill("items");
    if (!(await launch.count())) await screenshot("before");
    assert.equal(await launch.count(), 1, "The saved Node service should offer a ZIP from API documentation");
    const header = launch.locator("xpath=ancestor::header[1]");
    const fits = async (surface, group) => {
      const sizes = await surface.evaluate((el, selector) => {
        const controls = [...el.querySelectorAll(selector)].filter((b) => b.offsetHeight);
        return {
          count: controls.length,
          heights: [...new Set(controls.map((b) => b.getBoundingClientRect().height))],
          fits:
            el.scrollWidth <= el.clientWidth + 1 &&
            controls.every((b) => b.scrollWidth <= b.clientWidth + 1 && b.scrollHeight <= b.clientHeight + 1),
        };
      }, group);
      assert.ok(sizes.count && sizes.fits && sizes.heights.length === 1, JSON.stringify(sizes));
      return sizes;
    };
    const open = async () => {
      await launch.press("Enter");
      await dialog.waitFor();
      assert.match(await dialog.innerText(), /All saved modules \(2\)/i);
      assert.match(await dialog.innerText(), /\/stock\/v2/);
      assert.match(await dialog.innerText(), /ignores route filters/i);
      assert.match(await dialog.innerText(), /API\.md/);
      assert.match(await dialog.innerText(), /openapi\.json/);
      assert.equal(await control("SDK").count(), 0);
    };
    const close = async (query) => {
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      assert.equal(await filter.inputValue(), query);
      assert.ok(await launch.evaluate((el) => el === document.activeElement));
    };
    for (const width of [320, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: width === 320 ? 680 : 900 });
      await page.emulateMedia({
        colorScheme: width === 1440 ? "light" : "dark",
        forcedColors: width === 768 ? "active" : "none",
      });
      await page.evaluate(
        (value) => {
          document.documentElement.style.fontSize = value;
        },
        width === 320 ? "200%" : "",
      );
      await header.scrollIntoViewIfNeeded();
      const group = await fits(header, ".adm-actions > :is(button, a)");
      assert.equal(group.count, 3);
      await screenshot("header-" + width);
      await open();
      await control("Prepare ZIP").scrollIntoViewIfNeeded();
      assert.ok(await control("Prepare ZIP").evaluate((el) => el === document.activeElement));
      await fits(dialog, "footer button");
      await screenshot("open-" + width);
      await close("items");
      t.diagnostic(width + "px · " + group.count + " header controls, " + group.heights[0] + "px each");
    }
    await open();
    // Pause the request only. The host prepares the ZIP on release.
    let release;
    const hold = (route) => {
      if (route.request().postDataJSON().action !== "exportDocs") return route.continue();
      release(route);
    };
    const pause = async () => {
      const waiting = new Promise((resolve) => {
        release = resolve;
      });
      await control("Prepare ZIP").click();
      const route = await waiting;
      const body = route.request().postDataJSON();
      assert.deepEqual(Object.keys(body).sort(), ["action", "archiveScope", "prefix", "revision"]);
      assert.equal(body.prefix, f.prefix);
      return route;
    };
    await page.route("**/admin", hold);
    const canceled = await pause();
    await control("Cancel export").click();
    await canceled.abort().catch(() => {});
    await control("Prepare ZIP").waitFor();
    assert.deepEqual(downloads, []);
    const failure = await pause();
    await failure.fulfill({ status: 422, body: "Refresh API documentation." });
    await dialog.getByRole("alert").filter({ hasText: "Refresh API documentation" }).waitFor();
    const operation = await pause();
    await control("Hide").click();
    await dialog.waitFor({ state: "detached" });
    await filter.fill("stock-shelves");
    await open();
    await control("Cancel export").waitFor();
    await operation.continue();
    await page.unroute("**/admin", hold);
    await control("Download ZIP").waitFor();
    await fits(dialog, "footer button");
    await screenshot("ready");
    assert.match(await dialog.innerText(), /2 files/);
    assert.deepEqual(downloads, []);
    await page.setViewportSize({ width: 320, height: 680 });
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "200%";
    });
    await control("Download ZIP").scrollIntoViewIfNeeded();
    await fits(dialog, "footer button");
    await screenshot("narrow-ready");
    const downloaded = page.waitForEvent("download");
    await control("Download ZIP").click();
    const result = await downloaded;
    assert.equal(await result.failure(), null);
    f.verify(fs.readFileSync(await result.path()));
    assert.deepEqual(downloads, ["store-docs.zip"]);
    await control("Discard ZIP").click();
    assert.equal(await control("Download ZIP").count(), 0);
    await close("stock-shelves");
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "";
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await open();
    await control("Prepare ZIP").click();
    await control("Download ZIP").waitFor();
    f.write(".env", "API_PREFIX=/changed/v3\n");
    await control("Download ZIP").click();
    await dialog
      .getByRole("alert")
      .filter({ hasText: /changed|refresh/i })
      .waitFor();
    assert.equal(await control("Download ZIP").count(), 0);
    assert.deepEqual(downloads, ["store-docs.zip"]);
    assert.deepEqual(faults, []);
    await close("stock-shelves");
  },
);
