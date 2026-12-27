const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { fixture } = require("../fixtures/node-import.cjs");
const engine = process.env.KP_BROWSER || "chromium";

test(
  "choose a Node source, review public modules, save and reopen the Go service",
  { timeout: 155000 },
  async (t) => {
    const f = fixture(t, true),
      before = f.digest(f.target),
      original = f.digest(f.source);
    const { origin } = await f.launch();
    const browser = await require("playwright")[engine].launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 972 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(17500);
    const errors = [],
      sent = [];
    let writes = 0;
    page.on("pageerror", (e) => errors.push(e.name));
    page.on("request", (r) => {
      if (r.url().endsWith("/review")) sent.push(r.postDataJSON());
      if (r.url().endsWith("/apply")) writes++;
    });
    const button = (name) => page.getByRole("button", { name, exact: true }).last();
    const dialog = (name) => page.getByRole("dialog", { name, exact: true });
    const shot = async (name) => {
      if (process.env.KP_EVIDENCE)
        await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, name + ".png") });
    };
    const fits = async (parent) => {
      assert.ok(
        await parent.evaluate(
          (el) =>
            el.scrollWidth <= el.clientWidth + 1 &&
            el.getBoundingClientRect().width <= innerWidth + 1 &&
            [...el.querySelectorAll("button")]
              .filter((b) => b.offsetWidth)
              .every(
                (b) =>
                  b.getBoundingClientRect().left >= -1 && b.getBoundingClientRect().right <= innerWidth + 1,
              ),
        ),
        "Controls fit horizontally",
      );
      assert.ok(!(await parent.innerText()).includes(f.marker));
      assert.ok(
        await parent.evaluate((el) => {
          const style = getComputedStyle(el);
          const edges = ["Top", "Bottom", "Left", "Right"].map((k) => style["border" + k + "Width"]);
          const heights = [...el.querySelectorAll("footer button")].map(
            (b) => b.getBoundingClientRect().height,
          );
          return new Set(edges).size === 1 && new Set(heights).size <= 1;
        }),
        "Dialog borders and sibling action heights match",
      );
    };
    await page.goto(origin);
    await button("Open project").click();
    await button("Choose folder…").click();
    await button("Review changes").waitFor();
    await page.goto(origin + "/?view=overview" + new URL(page.url()).hash);
    await button("Project tools").press("Enter");
    const tools = dialog("Project tools");
    await tools.waitFor();
    await shot("tools-light");
    const entry = tools.getByRole("button", { name: "Import Node.js modules", exact: true });
    assert.equal(await entry.count(), 1, "Go Project tools offers a declaration-only import");
    await entry.press("Enter");
    const selecting = dialog("Import Node.js modules");
    await selecting.waitFor();
    await fits(selecting);
    await shot("source-1440-light");
    await page.keyboard.press("Escape");
    assert.ok(await entry.evaluate((b) => b === document.activeElement));
    assert.equal(f.selected(), 1);
    await entry.click();
    const choose = button("Choose Node.js folder…");
    f.pick(null);
    await selecting.locator("button:enabled.primary").waitFor();
    await choose.press("Enter");
    await page
      .getByText(/Folder selection cancelled/)
      .last()
      .waitFor()
      .catch(async (error) => {
        await shot("cancelled");
        throw error;
      });
    assert.equal(f.digest(f.target), before);
    f.pick(f.source);
    await choose.click();
    const review = dialog("Review changes");
    await button("Apply changes").waitFor();
    await fits(review);
    for (const word of ["catalogue", "warehouse", "product/note", "2 modules"])
      assert.ok((await review.innerText()).includes(word));
    assert.ok(
      sent.every((item) => item.task === "import-node" && Object.keys(item).sort().join() === "revision,task"),
    );
    await shot("review-1440-light");
    if (engine === "chromium") {
      const file = review.locator(".files details").filter({ hasText: "product/product.spec.json" }).first();
      const details = file.locator("summary");
      assert.equal(await details.locator("svg").count(), 1);
      await details.click();
      assert.equal(await file.evaluate((el) => el.open), true);
      await shot("definition-1440-light");
      await details.press("Enter");
      assert.equal(await file.evaluate((el) => el.open), false);
      const destination = review.getByRole("checkbox", { name: "Publish a separate copy", exact: true });
      await destination.press("Space");
      await button("Publish copy").waitFor();
      await destination.press("Space");
      await button("Apply changes").waitFor();
      assert.equal(writes, 0);
      await review.locator(".body").evaluate((el) => (el.scrollTop = 0));
    }
    await page.setViewportSize({ width: 768, height: 856 });
    await page.emulateMedia({ colorScheme: "dark" });
    await fits(review);
    await shot("review-768-dark");
    await page.keyboard.press("Escape");
    await selecting.waitFor();
    assert.equal(f.digest(f.target), before);
    await page.setViewportSize({ width: 320, height: 560 });
    await page.evaluate(() => document.documentElement.style.setProperty("font-size", "200%", "important"));
    await fits(selecting);
    await shot("source-320-dark-zoom");
    await choose.press("Enter");
    await button("Apply changes").waitFor();
    if (engine === "chromium") await page.emulateMedia({ forcedColors: "active" });
    await fits(review);
    await shot("review-320-zoom");
    if (engine === "chromium") {
      let observed;
      await page.route(
        "**/apply",
        async (route) => {
          observed = (await route.fetch()).status();
          await route.abort();
        },
        { times: 1 },
      );
      await button("Apply changes").click();
      await button("Check status").waitFor();
      assert.equal(observed, 200);
      assert.ok((await dialog("Source changes").innerText()).includes("Outcome unknown"));
      await shot("uncertain-320-zoom");
      const lookup = page.waitForRequest((req) => req.url().endsWith("/apply/status"));
      await page.reload();
      await lookup;
    } else {
      const applied = page.waitForResponse((r) => r.url().endsWith("/apply"));
      await button("Apply changes").click();
      assert.equal((await applied).status(), 200);
    }
    await dialog("Changes applied").waitFor();
    assert.equal(writes, 1);
    await shot(engine === "chromium" ? "recovered-320" : "saved-320-zoom");
    await page.setViewportSize({ width: 1440, height: 920 });
    await page.emulateMedia({ forcedColors: "none", colorScheme: "light" });
    await page.reload();
    await button("Project tools")
      .waitFor()
      .catch(async (e) => {
        await shot("reopen-timeout");
        throw e;
      });
    await shot("reopened-1440-light");
    assert.ok((await page.locator("body").innerText()).includes("product"));
    assert.equal(f.digest(f.source), original);
    assert.equal(fs.readFileSync(path.join(f.target, "manual.txt"), "utf8"), "unchanged");
    assert.deepEqual(errors, []);
  },
);
