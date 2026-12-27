const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { unzipSync } = require("fflate");
const { browserType } = require("./fixture-engine.cjs");
const gui = require("../../gui/server");

async function setup(t, runtime, view) {
  const host = await gui({ port: "0", chooseFolder: null });
  t.after(() => host.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 1440, height: 940 },
    colorScheme: runtime === "go" ? "light" : "dark",
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const { starter } = await import("../../gui/web/design.mjs");
  const design = { ...starter(), runtime, nodeDatabase: "postgres" };
  await page.addInitScript((d) => {
    if (!localStorage.getItem("kimepop.design.1")) localStorage.setItem("kimepop.design.1", JSON.stringify(d));
  }, design);
  await page.goto("http://127.0.0.1:" + host.address().port + "/?view=" + view);
  const button = (name, root = page) => root.getByRole("button", { name, exact: true });
  const screen = async (step) => {
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "naming-" + runtime + "-" + step + ".png") });
  };
  return { page, errors, button, screen };
}

test("the collection name uses domain words even when the final word is constructor", async () => {
  const { moduleNaming } = await import("../../gui/web/design.mjs");
  assert.equal(moduleNaming({ name: "productConstructor" }).path, "product-constructors");
  assert.equal(moduleNaming({ name: "productConstructors" }).plural, "productConstructors");
});

test("a stale builder gives a recovery path on a failed generation without losing the draft", async (t) => {
  const { page, errors, button } = await setup(t, "go", "schema");
  // The window load event can precede the editor's dynamic imports. Let the
  // healthy editor open its draft before simulating a stale host on reload.
  const addModule = button("Add module", page.locator(".diagram-tools"));
  await addModule.waitFor();
  const original = await page.evaluate(() => localStorage.getItem("kimepop.design.1"));
  assert.ok(original);
  await page.route("**/templates/core/utils/inflection.js", (request) => request.fulfill({ status: 404 }));
  await page.route("**/generate", (request) => request.fulfill({
    status: 400, body: "Could not generate crmFeedback. Check names, field types, references and statuses.",
  }));
  await page.reload();
  await addModule.waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem("kimepop.design.1")), original);
  await button("Generate project", page.locator("#top")).click();
  const dialog = page.locator("dialog[open]");
  await dialog.getByRole("alert").waitFor();
  assert.match(await dialog.innerText(), /Save design.*restart.*Open design/i);
  await page.keyboard.press("Escape");
  assert.equal(await page.evaluate(() => localStorage.getItem("kimepop.design.1")), original);
  const staleLink = new URL(page.url());
  staleLink.searchParams.set("memberId", "unavailable");
  await page.goto(staleLink.href);
  await page.getByText(/Save design.*restart the local builder.*service/i).waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem("kimepop.design.1")), original);
  assert.deepEqual(errors, []);
});

for (const runtime of ["go", "node"]) {
  test(runtime + " schema accepts crmFeedback, keeps the ID and builds the expected collection", async (t) => {
    const { page, errors, button, screen } = await setup(t, runtime, "schema");
    await button("Add module", page.locator(".diagram-tools")).click();
    const dialog = page.locator("dialog[open]");
    const name = dialog.getByLabel("Module name", { exact: true });
    const plural = dialog.getByLabel("Plural name (optional)", { exact: true });
    await name.fill("crmSurvey");
    assert.equal(await plural.isVisible(), false);
    await name.fill("crmFeedback");
    assert.equal(await plural.isVisible(), true);
    assert.equal(await plural.getAttribute("placeholder"), "crmFeedbackEntries");
    await screen("create");
    await plural.fill("crmFeedback");
    assert.equal(await plural.getAttribute("aria-invalid"), "true");
    await plural.press("Enter");
    assert.match(await dialog.getByRole("alert").innerText(), /plural/i);
    assert.equal(await name.inputValue(), "crmFeedback");
    assert.equal(await plural.inputValue(), "crmFeedback");
    await plural.fill("");
    assert.equal(await plural.getAttribute("aria-invalid"), null);
    await button("Create module").click();
    await button("Add field to crmFeedback").click();
    await page.locator(".schema-inline").getByLabel("Field name", { exact: true }).fill("detailRef");
    await button("Done").click();
    const preview = page.locator("#preview");
    assert.match(await preview.innerText(), /crmFeedback --plural crmFeedbackEntries/);
    await button("Edit module crmFeedback").click();
    await plural.fill("customerReplies");
    assert.match(await dialog.locator(".module-naming p").innerText(), /\/customer-replies\b/);
    await button("Apply changes").click();
    await page.reload();
    await button("Edit module crmFeedback").click();
    assert.equal(await plural.inputValue(), "customerReplies");
    for (const width of [768, 320]) {
      await page.setViewportSize({ width, height: 640 });
      await page.evaluate((size) => (document.documentElement.style.fontSize = size), width === 320 ? "200%" : "100%");
      await plural.focus();
      await screen("edit-" + width);
      assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    }
    await plural.fill("");
    await button("Apply changes").click();
    await page.setViewportSize({ width: 1440, height: 940 });
    await page.evaluate(() => (document.documentElement.style.fontSize = ""));
    await page.reload();
    await button("Edit module crmFeedback").waitFor();
    const [download] = await Promise.all([
      page.waitForEvent("download", { timeout: 60000 }),
      button("Generate project", page.locator("#top")).click(),
    ]);
    const files = unzipSync(fs.readFileSync(await download.path()));
    const file = Object.keys(files).find((f) => /\/crmFeedback\.spec\.(json|js)$/.test(f));
    assert.ok(file);
    const spec = Buffer.from(files[file]).toString();
    assert.match(spec, /"plural":\s*"crmFeedbackEntries"/);
    assert.match(spec, /"detailRef"/);
    assert.ok(Object.values(files).some((data) => Buffer.from(data).includes("crmFeedbackId")));
    await dialog.getByText("Project generated", { exact: true }).waitFor();
    await screen("generated");
    assert.deepEqual(errors, []);
  });
}

test("module wizard preserves a custom plural through edit, validation, review and commit", async (t) => {
  const { page, errors, button, screen } = await setup(t, "node", "create-module");
  const main = page.locator("#editor");
  await main.getByLabel("Module name", { exact: true }).fill("equipment");
  const plural = main.getByLabel("Plural name (optional)", { exact: true });
  await plural.fill("reserved-value");
  await button("Continue").click();
  assert.equal(await plural.getAttribute("aria-invalid"), "true");
  assert.equal(await plural.evaluate((el) => el === document.activeElement), true);
  await plural.fill("assets");
  await button("Continue").click();
  await button("Review module").click();
  await main.getByText("assets", { exact: true }).waitFor();
  await screen("review");
  await button("Back", main).click();
  await button("Back", main).click();
  assert.equal(await plural.inputValue(), "assets");
  await button("Continue").click();
  await button("Review module").click();
  await button("Add module", main).click();
  await button("Edit fields", main).click();
  await page.locator("#preview").getByText("--plural", { exact: true }).waitFor();
  assert.match(await page.locator("#preview").innerText(), /equipment --plural assets/);
  assert.deepEqual(errors, []);
});
