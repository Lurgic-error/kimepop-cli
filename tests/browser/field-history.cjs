const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const test = require("node:test");
const { execFileSync } = require("node:child_process");
const { browserType } = require("./fixture-engine.cjs");
const gui = require("../../gui/server");

const button = (target, name) => target.getByRole("button", { name, exact: true });
const key = "kimepop.design.1";
const price = (design) =>
  design.modules.find((m) => m.name === "product").fields.find((f) => f.name === "price");
const changed = { min: 100, max: 250, description: "Unit selling price", index: true };
const focus = (control) => control.evaluate((node) => node === document.activeElement);

async function open(t, { runtime = "go", folder, view = "schema", select, width = 1440 } = {}) {
  const host = await gui({ port: "0", chooseFolder: folder ? async () => folder : null });
  t.after(() => host.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width, height: 900 },
    reducedMotion: "reduce",
    colorScheme: runtime === "go" ? "light" : "dark",
  });
  page.setDefaultTimeout(7000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.name + ": " + e.message + " " + e.stack?.split("\n")[0]));
  t.after(() => assert.deepEqual(errors, []));
  const { starter } = await import("../../gui/web/design.mjs");
  const design = { ...starter(), runtime };
  if (!folder) {
    price(design).options = { min: 0, max: 50, description: "Old price" };
    await page.addInitScript(
      ({ key, design }) => {
        if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(design));
      },
      { key, design },
    );
  }
  const base = "http://127.0.0.1:" + host.address().port + "/";
  const read = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), key);
  const b = (name) => button(page, name);
  const dialog = page.locator("dialog[open]").last();
  const screenshot = async (label) => {
    if (process.env.KP_EVIDENCE)
      await page.screenshot({
        path: path.join(process.env.KP_EVIDENCE, runtime + "-field-" + label + ".png"),
      });
  };
  await page.goto(base + "?view=" + view + (select ? "&module=" + select : ""));
  await b("Undo").waitFor();
  return { base, page, b, dialog, read, design, screenshot };
}

async function editPrice({ b, dialog, page }, action) {
  await b("Configure product.price").press("Enter");
  const min = dialog.getByLabel("Minimum", { exact: true });
  const max = dialog.getByLabel("Maximum", { exact: true });
  await min.fill("100");
  await max.fill("25");
  await button(dialog, "Apply settings").click();
  assert.ok(await focus(min));
  const error = dialog.locator('[role="alert"]');
  assert.equal(await min.getAttribute("aria-describedby"), await error.getAttribute("id"));
  assert.match(await error.innerText(), /Minimum cannot/);
  await max.fill("30");
  assert.match(await error.innerText(), /Minimum cannot/);
  await max.fill("250");
  assert.equal(await error.innerText(), "");
  assert.equal(await min.getAttribute("aria-invalid"), null);
  await dialog.getByLabel("Description").fill(changed.description);
  await dialog.getByText("Indexed", { exact: true }).click();
  await button(dialog, action).press("Enter");
  await dialog.waitFor({ state: "hidden" });
  if (action === "Apply and edit field") {
    await b("Configure price").waitFor();
    assert.equal(await page.locator("h1").innerText(), "product");
    await b("Schema").click();
  }
}

test("a pending schema reveal cannot take keyboard focus from Undo", async (t) => {
  const controls = await open(t, { runtime: "node", select: "category" });
  const { page, b, dialog, read, design } = controls;
  await b("Configure product.price").press("Enter");
  await dialog.getByLabel("Maximum", { exact: true }).fill("120");
  await button(dialog, "Apply and edit field").press("Enter");
  await b("Configure price").waitFor();
  // Split the focus change and the next animation frame deterministically.
  const start = Date.now();
  await page.clock.install({ time: new Date(start) });
  await page.clock.pauseAt(new Date(start + 1000));
  await b("Schema").press("Enter");
  const undo = b("Undo");
  await undo.focus();
  assert.ok(await focus(undo));
  await page.clock.runFor(100);
  assert.ok(await focus(undo), "The deferred reveal must respect a newer keyboard target.");
  await page.keyboard.press("Enter");
  assert.deepEqual(price(await read()), price(design));
  assert.ok(await b("Redo").isEnabled());
});

for (const runtime of ["go", "node"]) {
  test(
    runtime + " price rules form one named edit across panels, selection, reload and a divergent edit",
    async (t) => {
      const controls = await open(t, { runtime, select: "category" });
      const { page, b, dialog, read, design, screenshot } = controls;
      const cli = () => page.locator("#preview").innerText();
      const original = await cli();
      const undo = b("Undo"),
        redo = b("Redo");
      await editPrice(controls, "Apply and edit field");
      const edited = await cli();
      assert.deepEqual(price(await read()).options, changed);
      assert.match(edited, /Unit selling price/);
      assert.match(
        await undo.getAttribute("title"),
        /product\.price/,
        "The label must identify the edited field.",
      );
      await undo.press("Enter");
      assert.equal(await cli(), original);
      assert.deepEqual(price(await read()), price(design));
      assert.ok(await undo.isDisabled());
      await page.reload();
      await redo.waitFor();
      assert.ok(await redo.isEnabled(), "Reload must retain redo for this exact local draft.");
      await redo.press("Enter");
      assert.equal(await cli(), edited);
      assert.deepEqual(price(await read()).options, changed);
      await screenshot("restored");
      await page.reload();
      await undo.waitFor();
      assert.ok(await undo.isEnabled(), "Reload must retain undo for this exact local draft.");
      await b("Configure product.price").click();
      await dialog.getByLabel("Maximum", { exact: true }).fill("280");
      await page.keyboard.press("Escape");
      await button(dialog, "Keep editing").click();
      assert.equal(await dialog.getByLabel("Maximum", { exact: true }).inputValue(), "280");
      await page.keyboard.press("Escape");
      await button(dialog, "Discard changes").click();
      assert.equal(await cli(), edited);
      await b("Fields").click();
      await b("category").first().click();
      assert.equal(await page.locator("h1").innerText(), "category");
      await undo.press("Enter");
      assert.equal(await page.locator("h1").innerText(), "category");
      assert.equal(await cli(), original);
      assert.ok(await focus(redo), "The usable history control must retain keyboard focus in Fields.");
      await page.keyboard.press("Control+Shift+z");
      assert.equal(await cli(), edited, "Redo should work from the Fields toolbar.");
      await page.keyboard.press("Control+z");
      assert.equal(await cli(), original);
      await b("Schema").click();
      await editPrice(controls, "Apply settings");
      assert.ok(await redo.isDisabled());
      await undo.click();
      await b("Configure product.price").click();
      await dialog.getByLabel("Maximum", { exact: true }).fill("77");
      await button(dialog, "Apply settings").click();
      assert.ok(await redo.isDisabled(), "A different edit must invalidate the old future.");
      await page.reload();
      await undo.waitFor();
      assert.ok(await redo.isDisabled());
      assert.equal(price(await read()).options.max, 77);
      await undo.click();
      assert.equal(await cli(), original);
    },
  );
}

test("relationship validation binds the current error to the field and clears stale duplicate feedback", async (t) => {
  const { page, b, dialog, read, screenshot } = await open(t, { width: 768 });
  await b("Add relationship").press("Enter");
  const name = dialog.getByLabel("Field name", { exact: true });
  await name.fill("sku");
  await button(dialog, "Add relationship").press("Enter");
  const message = dialog.locator('[role="alert"]');
  assert.match(await message.innerText(), /sku.*Duplicate/i);
  assert.ok(await focus(name), "The first invalid control must receive focus.");
  assert.equal(await name.getAttribute("aria-describedby"), await message.getAttribute("id"));
  assert.equal(await name.getAttribute("aria-invalid"), "true");
  await name.fill("name");
  assert.match(await message.innerText(), /field name.*Duplicate/i);
  assert.doesNotMatch(await message.innerText(), /sku/i);
  await name.fill("categoryId");
  assert.equal(await message.innerText(), "");
  assert.equal(await name.getAttribute("aria-invalid"), null);
  assert.equal(await name.getAttribute("aria-describedby"), null);
  await screenshot("relationship-corrected");
  await button(dialog, "Add relationship").click();
  assert.match(await page.locator("#preview").innerText(), /categoryId:ref\(category\)/);
  assert.equal((await read()).modules[0].fields.filter((f) => f.name === "categoryId").length, 1);
});

test("Back guards the active price form, preserving selection and the exact field draft until discard", async (t) => {
  const controls = await open(t, { view: "fields", select: "category", width: 768 });
  const { b, dialog, page, read } = controls;
  const before = page.url();
  await b("Schema").click();
  await editPrice(controls, "Apply settings");
  const expected = await page.locator("#preview").innerText();
  const location = page.url();
  await b("Configure product.price").click();
  const max = dialog.getByLabel("Maximum", { exact: true });
  await max.fill("280");
  await max.evaluate((target) => target.setSelectionRange(1, 2));
  await page.evaluate(() => history.back());
  await button(dialog, "Keep editing").press("Enter");
  assert.equal(await max.inputValue(), "280");
  assert.deepEqual(
    await max.evaluate((target) => [
      target === document.activeElement,
      target.selectionStart,
      target.selectionEnd,
    ]),
    [true, 1, 2],
  );
  assert.equal(page.url(), location);
  assert.deepEqual(price(await read()).options, changed);
  await page.evaluate(() => history.back());
  await button(dialog, "Discard changes").press("Enter");
  await button(page, "Configure code").waitFor();
  assert.equal(await page.locator("h1").innerText(), "category");
  assert.equal(page.url(), before);
  assert.equal(await page.locator("#preview").innerText(), expected);
  await b("Undo").press("Enter");
  assert.equal(price(await read()).options.max, 50);
});

test("the combined action and validation stay reachable at 320 pixels with doubled text", async (t) => {
  const { b, dialog, page, screenshot } = await open(t, { width: 320, runtime: "node" });
  await page.setViewportSize({ width: 320, height: 740 });
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await b("Configure product.price").click();
  const max = dialog.getByLabel("Maximum", { exact: true });
  await max.fill("invalid");
  await button(dialog, "Apply settings").click();
  assert.ok(await focus(max));
  await max.fill("250");
  const apply = button(dialog, "Apply and edit field");
  await apply.scrollIntoViewIfNeeded();
  await screenshot("narrow");
  assert.ok(await dialog.evaluate((root) => root.scrollWidth <= root.clientWidth + 1));
  assert.ok(
    await apply.evaluate((target) => {
      const r = target.getBoundingClientRect();
      return (
        r.left >= 0 &&
        r.right <= innerWidth &&
        r.top >= 0 &&
        r.bottom <= innerHeight &&
        target.scrollWidth <= target.clientWidth + 1
      );
    }),
  );
  await apply.press("Enter");
  await b("Configure price").waitFor();
});

test("identical designs in separate project slots keep independent history and no private snapshots", async (t) => {
  const controls = await open(t);
  const { base, page, b, read } = controls;
  await editPrice(controls, "Apply settings");
  const service = randomUUID();
  const slot = "kimepop.service." + service;
  await page.evaluate(({ key, slot }) => localStorage.setItem(slot, localStorage.getItem(key)), {
    key,
    slot,
  });
  await page.goto(base + "?view=schema&service=" + service);
  await b("Undo").waitFor();
  assert.ok(await b("Undo").isDisabled());
  assert.ok(await b("Redo").isDisabled());
  assert.ok(
    await page.evaluate((key) => sessionStorage.getItem("kimepop.edits." + key)?.length < 512 * 1024, key),
  );
  await page.goto(base + "?view=schema");
  await b("Undo").waitFor();
  assert.ok(await b("Undo").isEnabled());
  await b("Undo").click();
  assert.equal(price(await read()).options.max, 50);
  const separate = await page.evaluate((key) => JSON.parse(localStorage.getItem(key)), slot);
  assert.deepEqual(price(separate).options, changed);
  // Deny corrupt or stale history even when its active entry matches the draft.
  await page.goto(base + "?view=schema&service=" + service);
  await b("Undo").waitFor();
  await page.evaluate((key) => {
    const current = localStorage.getItem(key);
    const different = JSON.parse(current);
    different.name = "unrelated";
    sessionStorage.setItem(
      "kimepop.edits." + key,
      JSON.stringify({
        version: 1,
        cursor: 1,
        entries: [{ content: JSON.stringify(different) }, { content: current }],
      }),
    );
  }, key);
  await page.goto(base + "?view=schema");
  await b("Undo").waitFor();
  assert.ok(await b("Undo").isDisabled());
  // A private default may be part of the user's saved draft. It must never
  // acquire a second copy in session history, even for an unrelated edit.
  const sensitive = await read();
  sensitive.modules[0].fields[0].options = { default: "synthetic-private-marker" };
  await page.evaluate(({ key, sensitive }) => localStorage.setItem(key, JSON.stringify(sensitive)), {
    key,
    sensitive,
  });
  await page.reload();
  await editPrice(controls, "Apply settings");
  assert.ok(await b("Undo").isEnabled());
  await page.goto(base + "?view=schema&service=" + service);
  await b("Undo").waitFor();
  assert.equal(
    await page.evaluate(() =>
      Object.values(sessionStorage).some((v) => v.includes("synthetic-private-marker")),
    ),
    false,
  );
  await page.goto(base + "?view=schema");
  await b("Undo").waitFor();
  assert.ok(await b("Undo").isDisabled());
  assert.deepEqual(price(await read()).options, changed);
});

test("history skips unexpected source metadata without changing the active design", async (t) => {
  const { page, read } = await open(t);
  const original = await read();
  const skipped = await page.evaluate(async (key) => {
    const { draftStore } = await import("./drafts.js");
    const { edits, data } = await draftStore(key);
    const result = [];
    for (const marker of [
      { sourceFiles: ["synthetic"] },
      { token: "synthetic" },
      { metadata: { privateConfig: "synthetic" } },
    ]) {
      const previous = { ...data, ...marker };
      edits.keep(data, [{ content: JSON.stringify(previous) }, { content: JSON.stringify(data) }], 1);
      result.push(sessionStorage.getItem("kimepop.edits." + key) === null);
    }
    return result;
  }, key);
  assert.deepEqual(skipped, [true, true, true]);
  assert.deepEqual(await read(), original);
});

test("opening an identical imported design starts a new checkpoint and stale storage cannot restore edits", async (t) => {
  const controls = await open(t);
  const { page, b, dialog, read, design } = controls;
  await editPrice(controls, "Apply settings");
  await page.reload();
  await b("Undo").waitFor();
  assert.ok(await b("Undo").isEnabled());
  const bytes = Buffer.from(JSON.stringify(await read()));
  await page
    .locator("#upload")
    .setInputFiles({ name: "second.json", mimeType: "application/json", buffer: bytes });
  await button(dialog, "Open design").click();
  assert.ok(
    await b("Undo").isDisabled(),
    "An explicit import replaces the active design, even if its bytes match.",
  );
  await page.reload();
  await b("Undo").waitFor();
  assert.ok(await b("Undo").isDisabled());
  await b("Configure product.price").click();
  await dialog.getByLabel("Maximum", { exact: true }).fill("251");
  await button(dialog, "Apply settings").click();
  await page.evaluate(({ key, design }) => localStorage.setItem(key, JSON.stringify(design)), {
    key,
    design,
  });
  await page.reload();
  await b("Undo").waitFor();
  assert.ok(await b("Undo").isDisabled());
  assert.ok(await b("Redo").isDisabled());
  assert.deepEqual(await read(), design);
});

test("a real rejected source review survives unrelated field corrections and clears on successful review", async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-history-"));
  const root = path.join(tmp, "sales");
  const before = process.env.KIMEPOP_GUI_HOME;
  process.env.KIMEPOP_GUI_HOME = path.join(tmp, "private");
  t.after(() => {
    if (before === undefined) delete process.env.KIMEPOP_GUI_HOME;
    else process.env.KIMEPOP_GUI_HOME = before;
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const run = (cwd, ...args) =>
    execFileSync(process.execPath, [require.resolve("../../bin/cli"), ...args], { cwd, stdio: "pipe" });
  run(tmp, "new", "sales", "--db", "sqlite");
  run(root, "m", "product", "-f", "sku:string!,price:number!");
  const authored = path.join(root, "src/modules/product/policies/product.policy.js");
  const original = fs.readFileSync(authored);
  const controls = await open(t, { runtime: "node", folder: root });
  const { page, base, b, dialog, screenshot } = controls;
  await b("Open project").last().click();
  await b("Choose folder…").click();
  await b("Review changes").waitFor({ timeout: 18000 });
  await page.goto(base + "?view=schema&module=product" + new URL(page.url()).hash);
  await editPrice(controls, "Apply settings");
  const stale = "The project changed on disk. Reopen it before editing.";
  fs.appendFileSync(authored, "\n// Synthetic external edit\n");
  const review = page.waitForResponse((r) => r.url().endsWith("/review"));
  await b("Review changes").click();
  assert.ok(!(await review).ok());
  await dialog.getByText(stale, { exact: true }).waitFor();
  await button(dialog, "Keep editing").click();
  const previous = page.locator("#editor").getByText(stale, { exact: true });
  await previous.waitFor({ timeout: 2500 });
  assert.ok(await previous.isVisible(), "Keep the unresolved server feedback after returning to the draft.");
  await b("Configure product.sku").click();
  await dialog.getByLabel("Minimum length").fill("7");
  await dialog.getByLabel("Maximum length").fill("4");
  await button(dialog, "Apply settings").click();
  await dialog.getByLabel("Maximum length").fill("12");
  assert.doesNotMatch(await dialog.innerText(), /Minimum cannot/);
  await button(dialog, "Apply settings").click();
  assert.ok(await previous.isVisible());
  await b("Fields").click();
  assert.ok(await previous.isVisible());
  await screenshot("stale-review");
  fs.writeFileSync(authored, original);
  await b("Review changes").click();
  await button(dialog, "Apply changes").waitFor({ timeout: 30000 });
  await button(dialog, "Cancel").click();
  assert.equal(await previous.count(), 0);
  assert.deepEqual(fs.readFileSync(authored), original);
  assert.equal(await page.locator(".draft-state").innerText(), "Unapplied changes");
  await b("Undo").click();
  assert.equal(await page.locator(".draft-state").innerText(), "Unapplied changes");
  await b("Undo").click();
  assert.equal(await page.locator(".draft-state").innerText(), "Project open");
  await page.reload();
  await b("Undo").waitFor();
  assert.ok(await b("Undo").isDisabled());
  assert.ok(await b("Redo").isDisabled());
  assert.equal(
    await page.evaluate(() => Object.values(sessionStorage).some((v) => v.includes("Unit selling price"))),
    false,
  );
});

test("Keep editing after closing advanced options restores the exact input and cursor", async (t) => {
  const { b, dialog, page, read, design } = await open(t);
  await b("Configure product.price").click();
  const max = dialog.getByLabel("Maximum", { exact: true });
  await max.fill("280");
  await max.evaluate((el) => el.setSelectionRange(1, 2, "backward"));
  await button(dialog, "Close").click();
  await button(dialog, "Keep editing").click();
  assert.deepEqual(
    await max.evaluate((el) => [el === document.activeElement, el.selectionStart, el.selectionEnd, el.selectionDirection]),
    [true, 1, 2, "backward"],
  );
  await page.keyboard.press("Escape");
  await button(dialog, "Discard changes").click();
  assert.deepEqual(price(await read()), price(design));
});

test("a dirty schema field returns to its cursor and discard opens the chosen sibling", async (t) => {
  const { page, b, dialog, read, design } = await open(t);
  await b("Edit product.price").click();
  const name = page.getByLabel("Field name", { exact: true });
  await name.fill("unitPrice");
  await name.evaluate((el) => el.setSelectionRange(2, 5));
  const original = page.url();
  for (const action of ["Edit product.stock", "Open project"]) {
    await b(action).click();
    await button(dialog, "Keep editing").press("Enter");
    assert.equal(page.url(), original);
    assert.equal(await name.inputValue(), "unitPrice");
    assert.deepEqual(
      await name.evaluate((el) => [el === document.activeElement, el.selectionStart, el.selectionEnd]),
      [true, 2, 5],
    );
  }
  await b("Edit product.stock").click();
  await button(dialog, "Discard changes").click();
  await name.waitFor();
  assert.equal(await name.inputValue(), "stock");
  assert.deepEqual(price(await read()), price(design));
});
