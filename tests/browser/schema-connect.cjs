const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const gui = require("../../gui/server");
const checkIAMCard = require("./fixture-iam-card.cjs");

async function workspace(t, width = 1440, project) {
  const server = await gui({ port: "0", chooseFolder: project ? async () => project : null });
  t.after(() => server.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: true });
  page.setDefaultTimeout(3500);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, []));
  const button = (name) => page.getByRole("button", { name, exact: true });
  const base = "http://127.0.0.1:" + server.address().port + "/";
  if (project) {
    await page.goto(base);
    await button("Open project").last().click();
    // This click also awaits the generated project's source inspection.
    await button("Choose folder…").click({timeout:60000});
    await button("Review changes").waitFor({timeout:60000});
  }
  await page.goto(base + "?view=schema" + new URL(page.url()).hash);
  const card = (name) => page.getByRole("article", { name, exact: true });
  const source = button("Connect from product");
  const focused = (control) => control.evaluate((e) => e === document.activeElement);
  const screenshot = async (label) => {
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "connect-" + label + ".png") });
  };
  const review = async (target) => {
    await page.getByRole("dialog", { name: "Add relationship" }).waitFor();
    await button("From module · product").waitFor();
    await button("To module · " + target).waitFor();
    assert.equal(await page.locator(".schema-linking, .schema-wire").count(), 0);
  };
  await button("Add field to product").waitFor();
  await screenshot(project ? "initial-existing" : "initial-" + width);
  assert.equal(await source.count(), 1, "each editable module can start a connection on the canvas");
  for (const name of project ? ["product"] : ["product", "category", "supplier"])
    await checkHeights(card(name));
  return { page, source, button, card, focused, review, screenshot };
}

async function checkHeights(card) {
  const rows = await card.locator(".entity-head > button").evaluateAll((buttons) => {
    const sizes = {};
    for (const button of buttons) {
      const { y, height } = button.getBoundingClientRect();
      if (height) (sizes[Math.round(y + height / 2)] ??= []).push(height);
    }
    return Object.values(sizes);
  });
  assert.ok(rows.some((row) => row.length > 1));
  for (const heights of rows) assert.equal(new Set(heights).size, 1, "actions in a row share a height");
}

test("drag a relationship to review it, then save a selected pair and reopen the design", async (t) => {
  const { page, source, button, card, focused, review, screenshot } = await workspace(t);
  await source.scrollIntoViewIfNeeded();
  const start = await source.boundingBox();
  const dest = await card("supplier").boundingBox();
  await page.mouse.move(start.x + 15, start.y + 15);
  await page.mouse.down();
  await page.mouse.move(dest.x + 20, dest.y + 30, { steps: 8 });
  const wire = page.locator(".schema-wire path");
  assert.ok(await wire.getAttribute("d"));
  assert.ok(await card("supplier").evaluate((e) => e.classList.contains("schema-destination")));
  await screenshot("drag");
  await page.mouse.up();
  await review("supplier");
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  assert.ok(await focused(source));
  assert.equal(await page.locator(".schema-row.relation").count(), 0);

  await source.click();
  await card("category").click();
  await review("category");
  const field = page.getByLabel("Field name", { exact: true });
  const save = page.getByRole("dialog").getByRole("button", { name: "Add relationship" });
  await field.fill("name");
  await save.click();
  assert.ok(await page.locator("dialog [role=alert]").innerText());
  assert.equal(await field.inputValue(), "name");
  await review("category");
  await field.fill("categoryRef");
  await save.click();
  await button("Configure product.categoryRef").waitFor();
  await page.reload();
  await button("Configure product.categoryRef").waitFor();
  assert.match(await page.locator("#preview").innerText(), /categoryRef:ref\(category\)/);
  await source.click();
  await button("Cancel connection from product").click();
  assert.equal(await page.locator(".schema-linking, .schema-wire").count(), 0);
  assert.equal(await page.locator(".schema-row.relation").count(), 1);
});

test("keyboard users can choose a target, cancel with Escape and resume editing", async (t) => {
  const { page, source, button, focused, review, screenshot } = await workspace(t, 768);
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await source.press("Enter");
  assert.ok(await focused(button("Connect product to category")));
  await page.keyboard.press("ArrowRight");
  assert.ok(await focused(button("Connect product to supplier")));
  await screenshot("keyboard-dark");
  await page.keyboard.press("Escape");
  assert.ok(await focused(source));
  assert.equal(await page.locator(".schema-linking, .schema-wire").count(), 0);
  if (browserType.name() === "chromium") await page.emulateMedia({ forcedColors: "active" });
  await source.press("Space");
  await page.keyboard.press("End");
  if (browserType.name() === "chromium") {
    assert.ok(await page.evaluate(() => matchMedia("(forced-colors: active)").matches));
    await screenshot("forced");
  }
  await page.keyboard.press("Enter");
  await review("supplier");
  await page.keyboard.press("Escape");
  await button("Configure category.name").click();
  await button("Apply settings").waitFor();
});

test("tap a source and a separate card at 320px with enlarged text", async (t) => {
  const { page, source, card, review, screenshot } = await workspace(t, 320);
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await checkHeights(card("category"));
  await source.tap();
  await card("supplier").scrollIntoViewIfNeeded();
  await screenshot("touch");
  assert.ok(await page.locator(".diagram").evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
  await card("supplier").tap();
  await review("supplier");
});

test("dragging to the editor edge reaches modules below the fold and stops when cancelled", async (t) => {
  const { page, source, focused } = await workspace(t, 320);
  await page.setViewportSize({ width: 320, height: 500 });
  await source.evaluate((el) => el.scrollIntoView({ block: "center" }));
  const editor = page.locator("#editor");
  const start = await source.boundingBox();
  const before = await editor.evaluate((e) => e.scrollTop);
  await page.mouse.move(start.x + 15, start.y + 15);
  await page.mouse.down();
  await page.mouse.move(start.x + 15, 490, { steps: 5 });
  await page.waitForFunction((y) => document.querySelector("#editor").scrollTop > y + 280, before, {
    timeout: 2000,
  });
  await page.keyboard.press("Escape");
  await page.mouse.up();
  assert.ok(await focused(source));
  assert.ok(
    (await source.boundingBox()).y >= (await editor.boundingBox()).y,
    "cancel returns to a visible source",
  );
  const stopped = await editor.evaluate((e) => e.scrollTop);
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  assert.equal(await editor.evaluate((e) => e.scrollTop), stopped);
  assert.equal(await page.locator("dialog, .schema-linking, .schema-wire").count(), 0);
});

test("inline edits block connection mode until the draft is cancelled", async (t) => {
  const { page, source, button, card, review } = await workspace(t);
  await button("Edit product.name").click();
  await page.getByLabel("Field name", { exact: true }).fill("pendingName");
  assert.ok(await source.isDisabled());
  assert.ok(await button("Connect from category").isDisabled());
  assert.ok(await button("Connect from supplier").isDisabled());
  assert.match(await page.locator("#preview").innerText(), /pendingName/);
  await page.locator(".schema-inline").getByRole("button", { name: "Cancel", exact: true }).click();
  await button("Edit product.name").waitFor();
  assert.doesNotMatch(await page.locator("#preview").innerText(), /pendingName/);
  await source.click();
  await card("supplier").click();
  await review("supplier");
});

test("cross-service drops and Escape mid-drag neither link nor accidentally open a field", async (t) => {
  const { page, source, button, card } = await workspace(t);
  await button("Open supplier fields").click();
  await button("Edit module").click();
  await page.getByRole("button", { name: /^Placement · / }).click();
  await page.getByRole("option", { name: "Independent service", exact: true }).click();
  await page.getByLabel("Service name", { exact: true }).fill("vendors");
  await button("Apply changes").click({timeout:60000});
  await button("Schema").click();
  await source.waitFor();
  assert.equal(await button("Connect from supplier").count(), 0);
  await source.press("Enter");
  assert.equal(await button("Connect product to supplier").count(), 0);
  await page.keyboard.press("Escape");
  const before = await page.locator("#preview").innerText();
  for (const target of ["category", "supplier"]) {
    await source.hover();
    await page.mouse.down();
    const dest = await card(target).boundingBox();
    await page.mouse.move(dest.x + 20, dest.y + 26, { steps: 6 });
    assert.equal(await page.locator(".schema-linking").count(), 1);
    assert.equal(
      await card(target).evaluate((e) => e.classList.contains("schema-candidate")),
      target === "category",
    );
    if (target === "category") await page.keyboard.press("Escape");
    await page.mouse.up();
    assert.equal(await page.locator("dialog, .schema-linking, .schema-wire").count(), 0);
    assert.equal(await page.locator("#preview").innerText(), before);
  }
  await source.click();
  await button("Fields").click();
  await button("Schema").click();
  await button("Open supplier fields").waitFor();
  assert.equal(await page.locator(".schema-linking, .schema-wire").count(), 0);
});

for (const runtime of ["Go", "Node.js"]) {
  test("an existing " + runtime + " project can target IAM without exposing it as a source", async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-schema-connect-"));
    const project = path.join(dir, "inventory");
    const prior = process.env.KIMEPOP_GUI_HOME;
    process.env.KIMEPOP_GUI_HOME = path.join(dir, "state");
    t.after(() => {
      if (prior === undefined) delete process.env.KIMEPOP_GUI_HOME;
      else process.env.KIMEPOP_GUI_HOME = prior;
      fs.rmSync(dir, { force: true, recursive: true });
    });
    const [engine, ...base] =
      runtime === "Go"
        ? [process.env.KIMEPOP_GO || "kimepop-go"]
        : [process.execPath, require.resolve("../../bin/cli")];
    const cli = (cwd, ...args) => execFileSync(engine, [...base, ...args], { cwd, stdio: "pipe" });
    cli(dir, "new", "inventory", "--db", "sqlite");
    cli(project, "m", "product", "-f", "name:string!");
    cli(project, "add-iam");
    const go = runtime === "Go";
    const spec = (name) => {
      const folder = path.join(project, go ? "internal" : "src", "modules", name);
      const file = fs.readdirSync(folder).find((f) => f.includes(".spec."));
      return fs.readFileSync(path.join(folder, file), "utf8");
    };
    const managed = ["roles", "users", "sessions"];
    const original = managed.map(spec);
    const { page, source, button, card, review, screenshot } = await workspace(t, 1440, project);
    for (const name of managed) {
      await checkIAMCard(card(name), name);
      assert.equal(await button("Connect from " + name).count(), 0);
    }
    await source.click();
    assert.equal(await card("users").getByRole("button").count(), 1);
    assert.equal(await button("Resize users").count(), 0);
    await button("Connect product to users").click();
    await review("users");
    await screenshot(runtime + "-iam");
    await page.getByLabel("Field name", { exact: true }).fill("ownerRef");
    await page.getByRole("dialog").getByRole("button", { name: "Add relationship" }).click();
    await button("Configure product.ownerRef").waitFor();
    await button("Review changes").click({timeout:60000});
    await button("Apply changes").or(page.locator("dialog [role=alert]")).waitFor({ timeout: 60000 });
    await screenshot(runtime + "-review-iam");
    await button("Apply changes").click({timeout:60000});
    await button("Done").click({timeout:60000});
    const product = JSON.parse(spec("product").split("module.exports = ").at(-1).trim().replace(/;$/, ""));
    assert.equal(product.fields.ownerRef.type, "ref");
    assert.match(JSON.stringify(product.fields.ownerRef), /"users"/);
    assert.deepEqual(managed.map(spec), original);
    await page.reload();
    await button("Configure product.ownerRef").waitFor();
    await button("Manage users").waitFor();
    await checkIAMCard(card("users"), "users");
  });
}
