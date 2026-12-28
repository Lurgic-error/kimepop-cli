const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const template = path.resolve(__dirname, "../../internal/scaffold/project/designer.html.tmpl");
async function setup(t) {
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 610 } });
  page.setDefaultTimeout(3600);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.name));
  t.after(() => assert.deepEqual(errors, []));
  await page.setContent(fs.readFileSync(process.env.KP_WORKFLOW_HTML || template, "utf8"));
  return page;
}
const capture = async (page, stage) => {
  if (process.env.KP_EVIDENCE)
    await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "offline-" + stage + ".png") });
};
test("offline stage actions and group labels fit enlarged text and retain answers", async (t) => {
  const page = await setup(t);
  const actions = page.locator(".controls button");
  await page.getByLabel("Workflow name").fill("intake");
  await page.getByLabel("Department").fill("investigations");
  await page.locator("#add").click();
  await actions.nth(3).press("Enter");
  assert.equal(await page.getByLabel("Department").nth(1).inputValue(), "investigations");
  for (const [width, scale] of [
    [320, 200],
    [768, 100],
    [1440, 100],
  ]) {
    await page.setViewportSize({ width, height: 730 });
    await page.evaluate((s) => (document.documentElement.style.fontSize = s + "%"), scale);
    await page
      .locator("article")
      .first()
      .evaluate((n) => n.scrollIntoView({ block: "start" }));
    await capture(page, width);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    assert.ok(
      await actions.evaluateAll((btns) =>
        btns.every((n) => n.scrollWidth <= n.clientWidth + 1 && n.offsetHeight >= 44),
      ),
      "every stage action fits",
    );
    assert.ok(
      await page
        .getByLabel("Department")
        .first()
        .evaluate((n, scale) => parseFloat(getComputedStyle(n).fontSize) >= scale * 0.15, scale),
      "fields respect text enlargement",
    );
  }
});
test("offline validation identifies the exact duplicate and exports only the corrected stages", async (t) => {
  const page = await setup(t);
  const download = page.locator("#download");
  await page.getByLabel("Workflow name").fill("intake");
  await page.getByRole("button", { name: "Add review group" }).click();
  const second = page.getByLabel("Group ID").nth(1);
  await second.fill("group1");
  await download.click();
  await capture(page, "duplicate");
  assert.equal(await second.getAttribute("aria-invalid"), "true");
  assert.ok(
    await second.evaluate(
      (n) =>
        n === document.activeElement &&
        document.getElementById(n.getAttribute("aria-describedby"))?.textContent.includes("Group ID"),
    ),
  );
  await second.fill("local");
  assert.equal(await second.getAttribute("aria-invalid"), null);
  await page.getByLabel("Permission").nth(1).fill("   ");
  await download.press("Enter");
  assert.equal(await page.getByLabel("Permission").nth(1).getAttribute("aria-invalid"), "true");
  await page.getByLabel("Permission").nth(1).fill("request:confirm");
  const file = page.waitForEvent("download");
  await download.press("Enter");
  const data = JSON.parse(fs.readFileSync(await (await file).path(), "utf8"));
  assert.equal(data.name, "intake");
  assert.deepEqual(
    data.stages[0].groups.map((g) => [g.id, g.permission]),
    [
      ["group1", "request:approve"],
      ["local", "request:confirm"],
    ],
  );
});
