// Run with NODE_PATH pointing to Playwright. A fresh browser context for every size.
const { chromium } = require("playwright");
const host = require("../../gui/server");
const path = require("node:path");
const assert = require("node:assert/strict");
async function benchmark() {
  const { scenario } = await import("../../examples/designer/scenario.mjs");
  const browser = await chromium.launch(),
    server = await host({ port: "0", chooseFolder: null });
  try {
    for (const size of [6, 13, 100]) {
      const design = scenario(size);
      const page = await browser.newPage({
        viewport: { width: 1807, height: 1315 },
        reducedMotion: "reduce",
      });
      page.setDefaultTimeout(9000);
      page.on("pageerror", (e) => console.log("Error", e.message));
      const b = (name) => page.getByRole("button", { name, exact: true }).first();
      await page.addInitScript((d) => localStorage.setItem("kimepop.design.1", JSON.stringify(d)), design);
      const ready = () =>
        page.evaluate(
          () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
        );
      const result = {
        services: size,
        modules: design.modules.length,
        relations: design.architecture.relations.length,
      };
      async function timed(name, run) {
        const start = performance.now();
        await run();
        await ready();
        result[name] = Math.round(performance.now() - start);
      }
      await timed("load", async () => {
        await page.goto("http://127.0.0.1:" + server.address().port + "/?view=architecture");
        await b("Select alpha").waitFor();
      });
      assert.equal(await page.locator(".arch-node").count(), size + 1);
      const search = page.getByLabel("Search services and modules");
      await timed("search", async () => {
        await search.fill("beta");
        await page.locator(".map-results button").first().waitFor();
      });
      await search.press("Escape");
      const filter = page.getByLabel("Filter relationships");
      await timed("filter", () => filter.fill("reserve"));
      assert.equal(await page.locator(".arch-list button").count(), 1);
      await filter.fill("");
      await timed("select", async () => {
        await b("Select alpha").click();
        await b("Open service").waitFor();
      });
      await b("Layout tools").click();
      await b("Horizontal layout").click();
      await timed("layout", () => b("Apply layout").click());
      await b("Undo layout").click();
      await b("Layout tools").click();
      const viewport = page.locator(".map-viewport");
      if (await viewport.evaluate((v) => v.scrollWidth === v.clientWidth)) await b("Zoom in").click();
      await viewport.evaluate((v) => v.scrollTo(0, 0));
      await ready();
      await timed("pan", () => page.locator(".map-viewport").evaluate((v) => v.scrollBy(180, 120)));
      result.scroll = await page.locator(".map-viewport").evaluate((v) => [v.scrollLeft, v.scrollTop]);
      assert.ok(result.scroll.some(Boolean));
      await viewport.evaluate((v) => v.scrollTo(0, 0));
      console.log(JSON.stringify(result));
      if (size === 13) {
        for (const [width, height, scale] of [
          [1807, 1315, 1],
          [1120, 780, 1],
          [768, 900, 1],
          [320, 740, 1],
          [320, 740, 2],
        ]) {
          await page.setViewportSize({ width, height });
          await page.emulateMedia({ colorScheme: width === 1120 || scale === 2 ? "dark" : "light" });
          await page.evaluate((s) => (document.documentElement.style.fontSize = s * 16 + "px"), scale);
          await ready();
          const metrics = await page.evaluate(() => ({
            root: getComputedStyle(document.documentElement).fontSize,
            label: getComputedStyle(document.querySelector(".arch-select")).fontSize,
            page: document.documentElement.scrollWidth,
            editor: document.querySelector("#editor").scrollWidth,
            area: document.querySelector("#editor").clientWidth,
            bar: document.querySelector(".graph-title").scrollWidth,
            available: document.querySelector(".graph-title").clientWidth,
          }));
          console.log(width, scale, JSON.stringify(metrics));
          if (process.env.KP_EVIDENCE)
            await page.screenshot({
              path: path.join(process.env.KP_EVIDENCE, "graph-" + width + "-" + scale + ".png"),
            });
        }
      }
      await page.close();
    }
  } finally {
    server.close();
    await browser.close();
  }
}
benchmark().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
