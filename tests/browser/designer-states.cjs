const test = require("node:test");
const assert = require("node:assert/strict");
const host = require("../../gui/server");
const { browserType } = require("./fixture-engine.cjs");
const path = require("node:path");
async function start(t, width = 1120) {
  const server = await host({ port: "0", chooseFolder: null });
  t.after(() => server.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width, height: 740 },
    colorScheme: "dark",
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(4000);
  const capture = async (key) => {
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, key + ".png") });
  };
  return {
    page,
    capture,
    origin: "http://127.0.0.1:" + server.address().port,
    b: (name) => page.getByRole("button", { name, exact: true }),
  };
}
test("pending workspace, offline recovery and expired access have distinct safe actions", async (t) => {
  const { page, capture, origin, b } = await start(t, 320);
  let reads = 0;
  const wait = Promise.withResolvers();
  t.after(() => wait.resolve());
  await page.route("**/project", async (route) => {
    reads++;
    if (reads === 1) {
      await wait.promise;
      return route.abort();
    }
    return route.continue();
  });
  await page.goto(origin + "/#project=" + crypto.randomUUID(), { waitUntil: "commit" });
  await page.waitForRequest("**/project").catch(() => {});
  await page.evaluate(() => (document.documentElement.style.fontSize = "32px"));
  await capture("opening");
  const busy = await page.locator("#startup").getAttribute("aria-busy");
  wait.resolve();
  await page.getByRole("heading", { name: "Project unavailable" }).waitFor();
  await page.evaluate(() => (document.documentElement.style.fontSize = "32px"));
  await capture("offline");
  const summary = await page.locator(".state-summary").boundingBox();
  assert.ok(summary.width > 250, "The recovery message must use the available width");
  assert.ok(
    await page.getByRole("heading").evaluate((el) => parseFloat(getComputedStyle(el).fontSize) >= 32),
  );
  assert.equal(busy, "true");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await b("Retry connection").press("Enter");
  await page.getByText(/no longer active/).waitFor();
  await capture("expired");
  assert.equal(await b("Retry connection").count(), 0);
  assert.equal(await b("Open project").count(), 1);
  assert.equal(reads, 2);
});
test("empty map searches clear in place and preserve focus", async (t) => {
  const { page, origin, capture, b } = await start(t);
  await page.goto(origin + "/?view=schema");
  const search = page.getByLabel("Search schema", { exact: true });
  await search.fill("no-match-here");
  await capture("empty-search");
  await b("Clear search").filter({ visible: true }).press("Enter");
  assert.equal(await search.inputValue(), "");
  assert.ok(await search.evaluate((el) => document.activeElement === el));
});
