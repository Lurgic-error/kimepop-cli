const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const test = require("node:test");
const gui = require("../../gui/server");

async function compactEditor(page, view, width = 480) {
  await page.setViewportSize({ width, height: 620 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const picker = page.getByRole("button", { name: "Editor view · " + view, exact: true });
  assert.deepEqual(await page.locator("#heading .views button[aria-pressed]:visible").allInnerTexts(), [],
    "The compact editor must replace the wide view tabs");
  assert.ok(await picker.isVisible(), "The compact editor must identify the current " + view + " view");
  return picker;
}

test("design relationships and edit field rules in both views", async (t) => {
  const server = await gui({ port: "0", chooseFolder: null });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 940 } });
  page.setDefaultTimeout(3000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const btn = (name) => page.getByRole("button", { name, exact: true });
  await page.goto("http://127.0.0.1:" + server.address().port + "/?view=fields");
  await btn("Schema").click();
  await btn("Add relationship").click();
  await page.getByLabel("Field name", { exact: true }).fill("category");
  await page.getByRole("dialog").getByRole("button", { name: "Add relationship" }).click();
  await page.locator(".connections path").first().waitFor({ state: "attached" });
  assert.match(await page.locator("#preview").innerText(), /category:ref\(category\)/);
  await btn("Configure product.stock").click();
  await page.getByLabel("Minimum", { exact: true }).fill("5");
  await page.getByLabel("Maximum", { exact: true }).fill("1");
  await btn("Apply settings").click();
  assert.ok(await page.locator("dialog [role=alert]").innerText());
  await page.getByLabel("Minimum", { exact: true }).fill("0");
  await btn("Apply settings").click();
  await btn("Configure product.stock").click();
  await page.getByLabel("Maximum", { exact: true }).fill("10");
  await btn("Apply and edit field").click();
  await btn("Configure stock").press("Enter");
  assert.equal(await page.getByLabel("Minimum", { exact: true }).inputValue(), "0");
  assert.equal(await page.getByLabel("Maximum", { exact: true }).inputValue(), "10");
  await page.keyboard.press("Escape");
  assert.ok(await btn("Configure stock").evaluate((el) => el === document.activeElement));
  const picker = await compactEditor(page, "Fields");
  await picker.press("Enter");
  await page.getByRole("option", { name: "Schema", exact: true }).click();
  await btn("Configure product.stock").click();
  assert.equal(await page.getByLabel("Maximum", { exact: true }).inputValue(), "10");
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1440, height: 940 });
  await btn("Node.js").click();
  await page.reload();
  await page.locator("#preview code").first().waitFor();
  assert.match(await page.locator("#preview").innerText(), /--field-options.*"min":0/);
  assert.deepEqual(errors, []);
});

test("a missing editor dependency offers recovery instead of an empty shell", async (t) => {
  const server = await gui({ port: "0", chooseFolder: null });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(2000);
  await page.route("**/schema.js", (route) => route.fulfill({ status: 404 }));
  await page.goto("http://127.0.0.1:" + server.address().port + "/?view=fields");
  const retry = page.getByRole("button", { name: "Reload builder" });
  await retry.waitFor();
  assert.ok(!(await page.locator(".terminal").isVisible()));
  await page.unroute("**/schema.js");
  await retry.click();
  await page.getByRole("button", { name: "Schema", exact: true }).waitFor();
  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  await page.getByRole("button", { name: "Expand sidebar" }).click();
  assert.ok(await page.locator("#rail").isVisible());
});

test("module navigation and schema layout work at intermediate and constrained widths", async (t) => {
  const server = await gui({ port: "0", chooseFolder: null });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1013, height: 1035 } });
  const btn = (name) => page.getByRole("button", { name, exact: true });
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("http://127.0.0.1:" + server.address().port + "/?view=fields");
  await page.getByLabel("Find module").fill("supp");
  await page.getByLabel("Find module").press("Enter");
  assert.equal(await page.locator("h1").innerText(), "supplier");
  await btn("Schema").click();
  await page.locator("article").first().waitFor();
  assert.equal(await page.locator("article").count(), 3);
  const stats = page.locator(".schema-stats span");
  assert.ok(
    (await stats.nth(1).boundingBox()).x >
      (await stats.first().boundingBox()).x + (await stats.first().boundingBox()).width,
  );
  await btn("Fields").click();
  assert.equal(await page.getByLabel("Find module").inputValue(), "supp");
  await page.setViewportSize({ width: 320, height: 620 });
  for (const scale of [1, 2]) {
    await page.evaluate((scale) => (document.documentElement.style.fontSize = scale * 16 + "px"), scale);
    const flags = page.locator("tbody tr").first().locator(".flag");
    const first = await flags.first().boundingBox(),
      last = await flags.last().boundingBox();
    assert.ok(
      last.y >= first.y + first.height || last.x >= first.x + first.width,
      "Required and Array need separate space",
    );
    await (await compactEditor(page, "Fields", 320)).click();
    await page.getByRole("option",{name:"Schema",exact:true}).click();
    await btn("Configure supplier.name").click();
    await page.getByLabel("Minimum length").fill("4");
    await btn("Apply settings").click();
    await btn("Editor view · Schema").click();
    await page.getByRole("option",{name:"Fields",exact:true}).click();
    assert.equal(await page.locator("tbody .rules").innerText(), "Min length 4");
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  await btn("Project navigation").click();
  await page.keyboard.press("Escape");
  assert.ok(await btn("Project navigation").evaluate((el) => el === document.activeElement));
  assert.deepEqual(errors, []);
});

for (const runtime of process.env.KIMEPOP_GO ? ["node", "go"] : ["node"]) {
  test(runtime + " schema ZIP, existing-project review, apply and reopen", async (t) => {
    const fs = require("node:fs");
    const path = require("node:path");
    const tmp = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "schema-ui-"));
    t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
    const root = path.join(tmp, "inventory-api");
    const server = await gui({ port: "0", chooseFolder: async () => root });
    t.after(() => server.close());
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1013, height: 850 } });
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const button = (name) => page.getByRole("button", { name, exact: true });
    const click = (name) => button(name).click();
    await page.goto("http://127.0.0.1:" + server.address().port + "/?view=fields");
    if (runtime === "node") await click("Node.js");
    await click("Schema");
    await click("Configure product.sku");
    await page.getByLabel("Minimum length").fill("3");
    await page.getByLabel("Description", { exact: true }).fill("Supplier's code");
    await page.getByLabel("Unique", { exact: true }).check({ force: true });
    await click("Apply settings");
    assert.ok((await page.locator("#preview").innerText()).includes("Supplier'\\''s code"));
    const download = page.waitForEvent("download", { timeout: 30000 });
    await click("Generate project");
    const zip = require("fflate").unzipSync(fs.readFileSync(await (await download).path()));
    for (const [file, bytes] of Object.entries(zip)) {
      const dest = path.resolve(tmp, file);
      assert.ok(dest.startsWith(root + path.sep));
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, bytes);
    }
    const file = path.join(
      root,
      runtime === "node"
        ? "src/modules/product/product.spec.js"
        : "internal/modules/product/product.spec.json",
    );
    const text = () => fs.readFileSync(file, "utf8");
    assert.match(text(), /"minLength":\s*3/);
    assert.match(text(), /"unique":\s*true/);
    assert.match(text(), /Supplier's code/);
    await click("Close");
    await click("Open project");
    await click("Choose folder…");
    await button("Review changes").waitFor();
    await click("Schema");
    await click("Configure product.sku");
    assert.equal(await page.getByLabel("Minimum length").inputValue(), "3");
    await page.getByLabel("Minimum length").fill("5");
    await click("Apply settings");
    await click("Review changes");
    await button("Apply changes").waitFor();
    assert.match(text(), /"minLength":\s*3/);
    await click("Apply changes");
    await click("Done");
    assert.match(text(), /"minLength":\s*5/);
    await page.reload();
    await button("Review changes").waitFor();
    await click("Schema");
    await button("Configure product.sku").waitFor();
    const picker = await compactEditor(page, "Schema");
    await picker.press("Enter");
    await page.getByRole("option", { name: "Fields", exact: true }).click();
    await button("Editor view · Fields").click();
    await page.getByRole("option", { name: "Schema", exact: true }).click();
    await click("Configure product.sku");
    assert.equal(await page.getByLabel("Minimum length").inputValue(), "5");
    assert.deepEqual(errors, []);
  });
}

test("a direct schema link and skip navigation preserve the current route", async (t) => {
  const server = await gui({ port: "0", chooseFolder: null });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const url = "http://127.0.0.1:" + server.address().port + "/?view=schema#draft";
  await page.goto(url);
  await page.locator("#heading h1").waitFor({ timeout: 4000 });
  assert.equal(await page.locator(".views [aria-pressed=true]").innerText(), "Schema");
  await page.locator(".skip").press("Enter");
  assert.equal(page.url(), url);
  assert.ok(await page.locator("#editor").evaluate((node) => node === document.activeElement));
  const picker = await compactEditor(page, "Schema", 320);
  await picker.press("Enter");
  await page.keyboard.press("Escape");
  assert.ok(await picker.evaluate(node => node === document.activeElement));
  await page.locator(".skip").press("Enter");
  assert.equal(page.url(), url);
  assert.ok(await page.locator("#editor").evaluate(node => node === document.activeElement));
});
