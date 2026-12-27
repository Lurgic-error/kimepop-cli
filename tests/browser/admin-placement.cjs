const { chromium } = require("playwright");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const gui = require("../../gui/server");
const path = require("node:path");

test("new designs can choose an issuer from either account or role administration", async (t) => {
  const host = await gui({ port: "0", chooseFolder: null });
  t.after(() => host.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 768, height: 922 } });
  page.setDefaultTimeout(4500);
  const base = "http://127.0.0.1:" + host.address().port + "/?view=";
  const button = (name) => page.getByRole("button", { name, exact: true });
  await page.goto(base + "roles");
  await button("External").press("ArrowRight");
  assert.equal(await button("Embedded").getAttribute("aria-pressed"), "true");
  await page.goto(base + "users");
  assert.equal(await button("Embedded").getAttribute("aria-pressed"), "true");
  await button("Standalone").click();
  assert.equal(await button("Standalone").getAttribute("aria-pressed"), "true");
  await button("IAM database · PostgreSQL").click();
  await page.getByRole("option",{name:"MySQL",exact:true}).click();
  await button("IAM database · MySQL").waitFor();
  for (const [width, scheme] of [
    [1440, "light"],
    [768, "dark"],
    [320, "dark"],
  ]) {
    await page.setViewportSize({ width, height: 920 });
    await page.emulateMedia({
      colorScheme: scheme,
      reducedMotion: "reduce",
      forcedColors: width === 320 ? "active" : "none",
    });
    await page.evaluate((width) => {
      document.documentElement.style.fontSize = width === 320 ? "200%" : "";
    }, width);
    if (width <= 480) await button("Identity placement · Standalone").waitFor();
    const heights = await page
      .locator(".placement button:visible")
      .evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().height));
    assert.equal(heights.length, width <= 480 ? 1 : 3);
    assert.equal(new Set(heights).size, 1);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (process.env.KP_EVIDENCE)
      await page.screenshot({
        path: path.join(process.env.KP_EVIDENCE, "iam-draft-" + width + ".png"),
        fullPage: true,
      });
  }
  await button("Configure IAM").click();
  await page.getByRole("dialog").getByRole("button",{name:"IAM database · MySQL"}).waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  assert.ok(await button("Configure IAM").evaluate((el) => el === document.activeElement));
  await button("Service architecture").click();
  await page.locator(".service-row").filter({ hasText: "identity" }).waitFor();
  await page.locator(".service-row").filter({hasText:"identity"}).getByText(/MySQL/).first().waitFor();
  await page.goBack();
  await button("Identity placement · Standalone").waitFor();
  assert.ok(await button("Choose project").isVisible());
});
