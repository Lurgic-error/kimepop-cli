const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const gui = require("../../gui/server");

async function setup(t) {
  const host = await gui({ port: "0", chooseFolder: null });
  t.after(() => host.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 950 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const go = async (view) => page.goto("http://127.0.0.1:" + host.address().port + "/?view=" + view);
  const btn = (name) => page.getByRole("button", { name, exact: true });
  const editor = page.locator(".schema-inline");
  const name = editor.getByLabel("Field name", { exact: true });
  const type = async (owner, previous, value) => {
    await btn("Type for " + owner + " · " + previous).press("Enter");
    assert.equal(await page.getByRole("option").count(), 42);
    await page.getByRole("option", { name: value, exact: true }).press("Enter");
  };
  const read = () => page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")));
  const product = async () => (await read()).modules.find((m) => m.name === "product");
  const screen = async (key) => {
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "schema-edit-" + key + ".png") });
  };
  await go("schema");
  await btn("Add field to product").waitFor();
  return { page, errors, btn, editor, name, type, read, product, screen };
}

test("schema edits fields live, keeps one undo step per edit, and restores valid changes on reload", async (t) => {
  const { page, errors, btn, editor, name, type, product, screen } = await setup(t);
  await screen("start");
  await btn("Add field to product").click();
  assert.equal(
    new URL(page.url()).searchParams.get("view"),
    "schema",
    "Adding a field must stay on the canvas",
  );
  await name.fill("rating");
  assert.match(await page.locator("#preview").innerText(), /rating:string/);
  await type("product", "string", "integer");
  await editor.getByRole("checkbox", { name: "Required", exact: true }).check({ force: true });
  await editor.getByRole("checkbox", { name: "Array", exact: true }).check({ force: true });
  assert.match(await page.locator("#preview").innerText(), /rating:integer\[\]!/);
  assert.equal((await product()).fields.at(-1).array, true);
  assert.match(await page.locator(".schema-stats").innerText(), /14 fields/);
  await screen("field");
  await name.press("Enter");
  assert.equal(await editor.count(), 0);
  assert.ok(await btn("Edit product.rating").evaluate((el) => el === document.activeElement));
  await btn("Undo").click();
  assert.equal((await product()).fields.length, 5);
  await btn("Redo").click();
  assert.equal((await product()).fields.at(-1).type, "integer");
  await btn("Edit product.rating").click();
  await name.fill("quality");
  await btn("Done").click();
  await page.reload();
  await btn("Edit product.quality").waitFor();
  assert.match(await page.locator("#preview").innerText(), /quality:integer\[\]!/);
  await btn("Fields").click();
  assert.equal(await page.getByLabel("Field name 6", { exact: true }).inputValue(), "quality");
  assert.deepEqual(errors, []);
});

test("schema rejects duplicate and cyclic edits, protects a draft and supports precise removal", async (t) => {
  const { page, errors, btn, editor, name, type, product } = await setup(t);
  await btn("Edit product.sku").click();
  await name.fill("name");
  assert.match(await editor.getByRole("alert").innerText(), /Duplicate/);
  assert.equal((await product()).fields[1].name, "sku");
  await btn("Fields").click();
  await btn("Keep editing").click();
  assert.equal(await name.inputValue(), "name");
  await name.fill("code");
  await btn("Cancel").click();
  assert.equal((await product()).fields[1].name, "sku");
  await btn("Add field to product").click();
  await name.fill("group");
  await type("product", "string", "ref");
  await editor.getByRole("button", { name: /^Related module ·/ }).click();
  await page.getByRole("option", { name: "category", exact: true }).click();
  await page.locator(".diagram .connections [data-link]").first().waitFor({ state: "attached" });
  await btn("Done").click();
  assert.match(await page.locator("#preview").innerText(), /group:ref\(category\)/);
  await btn("Add field to category").click();
  await name.fill("loop");
  await type("category", "string", "ref");
  await editor.getByRole("button", { name: /^Related module ·/ }).click();
  await page.getByRole("option", { name: "product", exact: true }).click();
  assert.match(await editor.getByRole("alert").innerText(), /Circular/);
  await btn("Cancel").click();
  await btn("Edit product.group").click();
  await btn("Remove product.group").click();
  const dialog = page.getByRole("dialog");
  assert.match(await dialog.innerText(), /1 field[\s\S]*product\.group/);
  await dialog.getByRole("button", { name: "Remove field", exact: true }).click();
  assert.equal((await product()).fields.length, 5);
  assert.equal(await page.locator(".diagram .connections [data-link]").count(), 0);
  await btn("Undo").click();
  await btn("Edit product.group").waitFor();
  assert.deepEqual(errors, []);
});

test("schema edits nested arrays and orders fields with the keyboard on small screens", async (t) => {
  const { page, errors, btn, editor, name, type, product, screen } = await setup(t);
  await btn("Node.js").click();
  await btn("Add field to product").click();
  await name.fill("variants");
  await type("product", "string", "object");
  await btn("Add property").click();
  await editor.getByLabel("Property name 1", { exact: true }).fill("shade");
  await editor.getByRole("checkbox", { name: "Array", exact: true }).check({ force: true });
  assert.match(await page.locator("#preview").innerText(), /variants:object\(shade:string\)\[\]/);
  await btn("Done").click();
  await btn("Edit product.variants").press("Enter");
  await btn("Move product.variants up").press("Enter");
  assert.equal((await product()).fields[4].name, "variants");
  for (const [width, height, fontSize, colorScheme, forcedColors] of [
    [768, 820, "100%", "dark", "none"],
    [320, 520, "200%", "dark", "none"],
    [320, 520, "200%", "light", "active"],
  ]) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme, forcedColors });
    await page.evaluate((v) => (document.documentElement.style.fontSize = v), fontSize);
    await name.focus();
    await screen(width + "-" + forcedColors);
    const boxes = await page.evaluate(() =>
      [
        document.documentElement,
        document.querySelector("#editor"),
        document.querySelector(".schema-inline"),
      ].map((n) => n.scrollWidth - n.clientWidth),
    );
    assert.ok(
      boxes.every((n) => n <= 1),
      JSON.stringify(boxes),
    );
  }
  await btn("Done").press("Enter");
  assert.deepEqual(errors, []);
});

test("schema creates and renames a module on the canvas and undoes relationship changes", async (t) => {
  const { page, errors, btn, read } = await setup(t);
  await page.locator(".diagram-tools").getByRole("button", { name: "Add module", exact: true }).click();
  await page.getByRole("dialog").getByLabel("Module name", { exact: true }).fill("warehouse");
  await btn("Create module").click();
  await btn("Add field to warehouse").waitFor();
  await btn("Edit module warehouse").click();
  await page.getByLabel("Module name", { exact: true }).fill("location");
  await page.getByRole("dialog").getByRole("button", { name: "Apply changes", exact: true }).click();
  await btn("Add field to location").waitFor();
  await btn("Undo").click();
  assert.equal((await read()).modules.at(-1).name, "warehouse");
  await btn("Undo").click();
  assert.equal((await read()).modules.length, 3);
  assert.deepEqual(errors, []);
});

test("schema saves supplier relationships while other fields still need a name", async (t) => {
  const { page, errors, btn, read, name, screen } = await setup(t);
  await page.emulateMedia({ colorScheme: "dark" });
  await page.setViewportSize({ width: 1150, height: 1035 });
  await page.locator(".diagram-tools").getByRole("button", { name: "Add module", exact: true }).click();
  await page.getByRole("dialog").getByLabel("Module name", { exact: true }).fill("nmnm");
  await page.getByRole("button", { name: /^Parent module ·/ }).click();
  await page.getByRole("option", { name: "product", exact: true }).click();
  await btn("Create module").click();
  await btn("Open supplier fields").click();
  for (let i = 0; i < 2; i++) await btn("Add field").click();
  await btn("Schema").click();
  await btn("Connect from supplier").click();
  await page.getByRole("article", { name: "product/nmnm", exact: true }).locator(".entity-head").click();
  const dialog = page.getByRole("dialog");
  await btn("To module · product/nmnm").waitFor();
  await dialog.getByLabel("Field name", { exact: true }).fill("waserwa");
  await dialog.locator("label.box").filter({ hasText: "Required" }).click();
  await dialog.getByRole("button", { name: "Add relationship", exact: true }).click();
  await screen("supplier");
  assert.equal(
    await dialog.count(),
    0,
    (await dialog.count()) ? await dialog.getByRole("alert").innerText() : "",
  );
  const supplier = async () => (await read()).modules.find((m) => m.name === "supplier");
  assert.deepEqual(
    (await supplier()).fields.slice(4).map((f) => f.name),
    ["", "", "waserwa"],
  );
  assert.equal((await supplier()).fields.at(-1).arg, "product/nmnm");
  assert.equal((await supplier()).fields.at(-1).required, true);
  assert.match(await page.locator("#preview").innerText(), /supplier · Field 5 · Enter a field name/);
  assert.ok(await page.locator("#copy").isDisabled());
  assert.equal(await page.locator(".schema-unnamed").count(), 2);
  await page.reload();
  await btn("Edit supplier.waserwa").waitFor();
  await btn("Edit supplier.Field 5").click();
  await name.fill("city");
  await name.press("Enter");
  assert.match(await page.locator("#preview").innerText(), /supplier · Field 6/);
  await btn("Edit supplier.Field 6").click();
  await name.fill("region");
  await name.press("Enter");
  await screen("supplier-repaired");
  assert.match(await page.locator("#preview").innerText(), /waserwa:ref\(product\/nmnm\)!/);
  assert.ok(await page.locator("#copy").isEnabled());
  assert.deepEqual(errors, []);
});

test("schema uses compact headers and meaningful stats at desktop width", async (t) => {
  const { page } = await setup(t);
  const stats = await page.locator(".schema-stats").innerText();
  assert.doesNotMatch(stats, /null|undefined/);
  for (const card of await page.locator(".diagram article").all()) {
    const y = await card
      .locator(".entity-head button")
      .evaluateAll((rows) => rows.map((r) => r.getBoundingClientRect().y));
    assert.ok(y.length >= 4);
    assert.equal(new Set(y).size, 1);
  }
});

test("live field counts follow the draft and discarding an invalid edit opens the chosen sibling", async (t) => {
  const { page, btn, name, editor, product, errors } = await setup(t);
  const count = page.locator(".shortcut-list button[title=product] small").first();
  assert.equal(await count.innerText(), "5 fields");
  await btn("Add field to product").click();
  await name.fill("label");
  assert.equal(await count.innerText(), "6 fields");
  await name.fill("sku");
  assert.equal(await count.innerText(), "5 fields");
  assert.ok(await btn("Undo").isDisabled());
  await btn("Edit product.name").click();
  await btn("Discard changes").click();
  assert.equal(await editor.count(), 1);
  assert.equal(await name.inputValue(), "name");
  await name.fill("fullName");
  await name.press("Enter");
  await page.keyboard.press("Control+z");
  assert.equal((await product()).fields[0].name, "name");
  await page.keyboard.press("Control+Shift+z");
  assert.equal((await product()).fields[0].name, "fullName");
  assert.deepEqual(errors, []);
});

test("clicking a relationship line edits its actual field and updates the target live", async (t) => {
  const { page, btn, editor, errors, name, product, screen } = await setup(t);
  await btn("Add relationship").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Field name", { exact: true }).fill("linkTo");
  await dialog.getByRole("button", { name: "Add relationship", exact: true }).click();
  const line = page.locator(".connections path[data-link]");
  await line.waitFor({ state: "attached" });
  await page.locator(".diagram").scrollIntoViewIfNeeded();
  const { x, y } = await line.evaluate((path) => {
    const p = path.getPointAtLength(path.getTotalLength() / 2);
    return new DOMPoint(p.x, p.y).matrixTransform(path.getScreenCTM()).toJSON();
  });
  await page.mouse.click(x, y);
  assert.equal(await editor.count(), 1);
  assert.equal(await name.inputValue(), "linkTo");
  await btn("Related module · category").click();
  await page.getByRole("option", { name: "supplier", exact: true }).click();
  assert.equal((await product()).fields.at(-1).arg, "supplier");
  await screen("live-link");
  assert.match(await page.locator("#preview").innerText(), /linkTo:ref\(supplier\)/);
  await name.press("Escape");
  await btn("Discard changes").click();
  assert.equal((await product()).fields.at(-1).arg, "category");
  await btn("Undo").click();
  assert.equal(await line.count(), 0);
  assert.deepEqual(errors, []);
});

test("inline type changes confirm affected properties and preserve text when cancelled", async (t) => {
  const { page, btn, name, editor, type, product, errors } = await setup(t);
  await btn("Add field to product").click();
  await name.fill("measure");
  await type("product", "string", "object");
  await btn("Add property").click();
  await editor.getByLabel("Property name 1", { exact: true }).fill("length");
  await btn("Done").click();
  await btn("Edit product.measure").click();
  await type("product", "object", "number");
  const dialog = page.getByRole("dialog");
  assert.match(await dialog.innerText(), /product.measure[\s\S]*1 property · length/);
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await btn("Type for product · object").waitFor();
  assert.equal((await product()).fields.at(-1).properties[0].name, "length");
  await type("product", "object", "number");
  await dialog.getByRole("button", { name: "Change type", exact: true }).click();
  await btn("Done").click();
  assert.equal((await product()).fields.at(-1).type, "number");
  assert.equal((await product()).fields.at(-1).properties, undefined);
  await btn("Undo").click();
  assert.equal((await product()).fields.at(-1).properties[0].name, "length");
  assert.deepEqual(errors, []);
});

test("linked schema headers keep title, grip and every action in one compact row", async (t) => {
  const { page, errors, read, screen } = await setup(t);
  const { field, moduleSpec } = await import("../../gui/web/design.mjs");
  const design = await read();
  const records = moduleSpec("biRecord"),
    entries = moduleSpec("biEntry");
  records.fields = [
    "kind",
    "period",
    "count",
    "total",
    "dueAt",
    "mapping",
    "late",
    "metric",
    "filterPeriod",
    "disclosureOrder",
  ].map((k) => field(k));
  entries.fields = [
    { ...field("recordId", "ref", true), arg: records.name },
    ...["kind", "recordVersion", "actorRef", "payloadHash", "recordedAt"].map((k) => field(k)),
  ];
  design.modules = [records, entries];
  await page.evaluate((d) => localStorage.setItem("kimepop.design.1", JSON.stringify(d)), design);
  await page.reload();
  const board = page.locator(".diagram.linked");
  await board.waitFor();
  for (const [width, theme, font] of [
    [1480, "dark", 100],
    [1440, "light", 100],
    [1100, "dark", 100],
    [768, "light", 100],
    [320, "dark", 100],
    [320, "dark", 200],
  ]) {
    await page.setViewportSize({ width, height: 1035 });
    await page.emulateMedia({ colorScheme: theme });
    await page.evaluate((n) => (document.documentElement.style.fontSize = n + "%"), font);
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))),
    );
    await board.scrollIntoViewIfNeeded();
    await screen("headers-" + width + "-" + font);
    const bounds = await board.locator(".entity-head").evaluateAll((heads) =>
      heads.map((head) => {
        const h = head.getBoundingClientRect();
        return {
          top: h.y,
          left: h.x,
          height: h.height,
          width: h.width,
          overflows: head.scrollWidth > head.clientWidth + 1,
          controls: [...head.querySelectorAll("button")].map((button) => {
            const r = button.getBoundingClientRect();
            const label = button.querySelector("span") || button.querySelector("svg");
            const b = label.getBoundingClientRect();
            return {
              center: r.y + r.height / 2 - h.y,
              content: b.y + b.height / 2 - h.y,
              height: r.height,
              width: r.width,
            };
          }),
        };
      }),
    );
    assert.equal(bounds.length, 2);
    for (const head of bounds) {
      const detail = width + "px · " + font + "% · " + JSON.stringify(head);
      if (font === 100) assert.ok(head.height <= 44, detail);
      assert.equal(head.controls.length, 4);
      assert.ok(!head.overflows, detail);
      assert.equal(new Set(head.controls.map((i) => i.height)).size, 1, detail);
      for (const b of head.controls) {
        assert.ok(Math.abs(b.center - head.height / 2) < 0.51, detail);
        assert.ok(Math.abs(b.content - head.height / 2) < 1.01, detail);
        assert.ok(b.width >= 24 && b.height >= 24, detail);
      }
    }
    if (bounds[0].left !== bounds[1].left) assert.equal(bounds[0].top, bounds[1].top);
  }
  assert.deepEqual(errors, []);
});

test("schema flags incomplete rows before moving them and offers removal of stale reference targets", async (t) => {
  const { page, btn, editor, name, product, read, errors } = await setup(t);
  const { field } = await import("../../gui/web/design.mjs");
  const design = await read();
  design.modules[0].fields.push(field(), { ...field("source", "polymorphicRef"), arg: "category,missing" });
  await page.evaluate((d) => localStorage.setItem("kimepop.design.1", JSON.stringify(d)), design);
  await page.reload();
  await btn("Edit product.Field 6").click();
  assert.ok(await btn("Done").isDisabled());
  assert.ok(await btn("Move product.Field 6 up").isDisabled());
  assert.match(await editor.getByRole("alert").innerText(), /Enter a field name/);
  await name.fill("office");
  await btn("Done").click();
  await btn("Edit product.source").click();
  assert.ok(await btn("Done").isDisabled());
  assert.match(await editor.innerText(), /missing/);
  await btn("Remove unavailable target missing").click();
  assert.equal((await product()).fields.at(-1).arg, "category");
  await btn("Done").click();
  assert.equal((await product()).fields[5].name, "office");
  assert.ok(await page.locator("#copy").isEnabled());
  assert.deepEqual(errors, []);
});

test("schema confirms the exact flags, precision and fiscal settings lost before changing types", async (t) => {
  const { page, btn, type, product, read, errors } = await setup(t);
  const { field } = await import("../../gui/web/design.mjs");
  const d = await read();
  d.modules[0].fields.push(
    { ...field("amount", "quantity"), arg: "12,4" },
    { ...field("identity", "objectId"), arg: "RemoteVendor" },
    { ...field("series", "sequence"), options: { format: "INV-{fiscalYear}-{number}", fiscalMonth: 7 } },
    { ...field("tags", "string", true), array: true },
  );
  await page.evaluate((value) => localStorage.setItem("kimepop.design.1", JSON.stringify(value)), d);
  await page.reload();
  const dialog = page.getByRole("dialog");
  for (const [field, original, next, message] of [
    ["amount", "quantity", "integer", /Precision 12 · Scale 4/],
    ["identity", "objectId", "text", /External model · RemoteVendor/],
    ["series", "sequence", "string", /Fiscal start month 7/],
    ["tags", "string", "image", /Required · Array/],
  ]) {
    await btn("Edit product." + field).click();
    await type("product", original, next);
    assert.equal(await dialog.count(), 1, field);
    assert.match(await dialog.innerText(), message);
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await btn("Type for product · " + original).waitFor();
    await btn("Cancel").click();
  }
  assert.deepEqual((await product()).fields, d.modules[0].fields);
  assert.deepEqual(errors, []);
});

test("schema help describes the canvas shortcuts and returns to the focused card", async (t) => {
  const { page, btn, errors, screen } = await setup(t);
  const title = btn("Open category fields");
  await title.focus();
  await title.press("?");
  const dialog = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await dialog.waitFor();
  const content = await dialog.innerText();
  assert.match(content, /Move a module/);
  assert.match(content, /Shift \+ arrows/);
  assert.match(content, /Alt \+ Shift \+ arrows/);
  assert.match(content, /Shift \+ Space/);
  assert.match(content, /Space \+ drag/);
  assert.match(content, /Zoom at the pointer/);
  assert.match(content, /Clear a group/);
  assert.match(content, /Undo schema edit/);
  assert.match(content, /Redo schema edit/);
  await screen("help");
  await page.setViewportSize({ width: 320, height: 670 });
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  const last = dialog.getByRole("checkbox", { name: "Use ? for help" });
  await last.focus();
  await screen("help-narrow");
  assert.ok(await dialog.evaluate(n => [n, ...n.querySelectorAll(".shortcut,kbd")].every(el => el.scrollWidth <= el.clientWidth + 1)));
  assert.ok(await last.evaluate(n => n.getBoundingClientRect().bottom <= innerHeight));
  await page.keyboard.press("Escape");
  assert.ok(await title.evaluate((el) => el === document.activeElement));
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
  await btn("Fields").click();
  await btn("Add field").press("?");
  assert.doesNotMatch(await dialog.innerText(), /Move a module/);
  assert.deepEqual(errors, []);
});

test("an unfinished new field stays beside its insertion point and keeps its focused input visible", async (t) => {
  const { page, btn, editor, name, screen, errors } = await setup(t);
  await page.setViewportSize({ width: 1280, height: 720 });
  await btn("Add field to product").click();
  const siblings = () =>
    editor.evaluate(
      (el) =>
        [...el.parentNode.children].filter(
          (node) =>
            node.matches(".schema-row") &&
            node.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING,
        ).length,
    );
  assert.equal(await siblings(), 5);
  await name.fill("sku");
  assert.ok(await btn("Done").isDisabled());
  assert.equal(await siblings(), 5, "a duplicate must not move the draft above the existing fields");
  await name.fill("lastField");
  assert.equal(await siblings(), 6);
  await screen("new-last-field");
  await page.waitForFunction(
    () => {
      const bounds = document.querySelector("#editor").getBoundingClientRect();
      const form = document.querySelector(".schema-inline").getBoundingClientRect();
      return form.top >= bounds.top - 1 && form.bottom <= bounds.bottom + 1;
    },
    undefined,
    { timeout: 1500 },
  );
  await name.press("Escape");
  await btn("Discard changes").click();
  assert.equal(await btn("Edit product.lastField").count(), 0);
  assert.deepEqual(errors, []);
});
