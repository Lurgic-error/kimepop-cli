// Draft-only checks. No project directory, source generator or database is needed.
const assert = require("node:assert/strict");
const test = require("node:test");
const { browserType } = require("./fixture-engine.cjs");
const gui = require("../../gui/server");

let browser, host, base;
test.before(async () => {
  host = await gui({ port: "0", chooseFolder: null });
  base = "http://127.0.0.1:" + host.address().port + "/";
  browser = await browserType.launch();
});
test.after(async () => {
  await browser?.close();
  host?.close();
});

const button = (where, name) => where.getByRole("button", { name, exact: true });
async function draft(t, runtime = "go") {
  const { starter } = await import("../../gui/web/design.mjs");
  const page = await browser.newPage({
    viewport: { width: 1440, height: 940 },
    reducedMotion: "reduce",
    colorScheme: runtime === "go" ? "light" : "dark",
  });
  const errors = [];
  const writes = [];
  page.on("pageerror", (e) => errors.push(e.name));
  page.on("request", (r) => {
    if (r.method() === "POST") writes.push(new URL(r.url()).pathname);
  });
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
    assert.deepEqual(writes, [], "Editing a browser draft must not send a project or database request.");
  });
  page.setDefaultTimeout(4200);
  await page.addInitScript(
    (design) => {
      const key = "kimepop.design.1";
      if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(design));
    },
    { ...starter(), runtime },
  );
  const b = (name) => button(page, name);
  const dialog = page.locator("dialog[open]").last();
  const read = () => page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")));
  const product = async () => (await read()).modules.find((m) => m.name === "product");
  const cli = () => page.locator("#preview").innerText();
  const search = async (term) => {
    const input = page.getByLabel("Search schema", { exact: true });
    await input.fill(term);
    await input.press("Enter");
    await b("Configure " + term).waitFor();
  };
  const inspect = async () => {
    await b("Inspect selection").press("Enter");
    return dialog.locator(".si-identity strong").innerText();
  };
  await page.goto(base + "?view=schema&module=product");
  await b("Configure product.price").waitFor();
  return { page, b, dialog, read, product, cli, search, inspect };
}

async function addIndex({ page, b, dialog, product }) {
  await page.goto(base + "?view=indexes&module=product");
  await b("Add index").press("Enter");
  await b("Add column").click();
  await b("Direction 2 · Ascending").press("Enter");
  await page.getByRole("option", { name: "Descending", exact: true }).click();
  await dialog.getByText("Unique combination", { exact: true }).click();
  await b("Save index").press("Enter");
  await dialog.waitFor({ state: "hidden" });
  await b("Add index").waitFor();
  assert.deepEqual((await product()).behavior.indexes, [
    { fields: { name: 1, sku: -1 }, options: { unique: true } },
  ]);
}

for (const runtime of ["go", "node"]) {
  test(
    runtime + " composite index travels as one labelled edit across Fields, Schema and reload",
    async (t) => {
      const ctx = await draft(t, runtime);
      const { b, page, dialog, read, cli, inspect, search } = ctx;
      const initial = await read();
      const initialCLI = await cli();
      await addIndex(ctx);
      const staged = await read();
      await b("Edit fields").click();
      await b("Configure price").waitFor();
      const editedCLI = await cli();
      assert.match(editedCLI, /"indexes"/);
      assert.notEqual(editedCLI, initialCLI);
      const description = (step) => b(step).getAttribute("aria-description");
      const labels = [await description("Undo")];
      await b("Undo").press("Enter");
      assert.deepEqual(await read(), initial);
      assert.equal(await cli(), initialCLI);
      assert.ok(await b("Undo").isDisabled());
      await b("Schema").press("Enter");
      labels.push(await description("Redo"));
      await b("Redo").press("Enter");
      assert.deepEqual(await read(), staged);
      assert.equal(await cli(), editedCLI);
      await search("product.sku");
      assert.equal(await inspect(), "product.sku");
      await b("Indexes and API").click();
      assert.match(await dialog.innerText(), /name ↑, sku ↓/);
      await page.keyboard.press("Escape");
      await page.reload();
      await b("Undo").waitFor();
      labels.push(await description("Undo"));
      await b("Undo").press("Enter");
      assert.deepEqual(await read(), initial);
      assert.equal(await cli(), initialCLI);
      for (const label of labels) {
        assert.match(label, /index/i, "The next action must identify the composite index.");
        for (const name of ["product", "name", "sku"]) assert.ok(label.includes(name));
      }
    },
  );
}

test("the index editor offers undo and redo without leaving the selected module", async (t) => {
  const ctx = await draft(t);
  const { b, read, page } = ctx;
  const initial = await read();
  await addIndex(ctx);
  const staged = await read();
  assert.ok(await b("Undo").isVisible(), "No index undo action on the Indexes page.");
  await b("Undo").press("Enter");
  assert.deepEqual(await read(), initial);
  await b("Add index").waitFor();
  assert.ok(await b("Redo").isEnabled());
  await b("Redo").press("Enter");
  assert.deepEqual(await read(), staged);
  await b("Undo").waitFor();
  const heights = async () => {
    const controls = await page.locator(".domain-toolbar button").evaluateAll((buttons) =>
      buttons
        .filter((button) => button.offsetHeight)
        .map((button) => {
          const { top, bottom, height } = button.getBoundingClientRect();
          return { top, bottom, height };
        }),
    );
    assert.equal(controls.length, 4);
    for (const a of controls)
      for (const b of controls) {
        if (a.top < b.bottom && b.top < a.bottom)
          assert.equal(a.height, b.height, "Toolbar controls sharing a row must have equal height.");
      }
  };
  await heights();
  await page.setViewportSize({ width: 768, height: 900 });
  await heights();
  await page.setViewportSize({ width: 320, height: 740 });
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await heights();
  if (browserType.name() === "chromium") await page.emulateMedia({ forcedColors: "active" });
  await b("Undo").focus();
  await page.keyboard.press("Control+z");
  await b("Add index").waitFor();
  assert.deepEqual(await read(), initial);
  assert.ok(await b("Redo").evaluate((el) => el === document.activeElement));
  await page.keyboard.press("Control+Shift+z");
  await b("Undo").waitFor();
  assert.deepEqual(await read(), staged);
  for (const name of ["Undo", "Redo", "Fields"]) {
    const action = b(name);
    await action.scrollIntoViewIfNeeded();
    assert.ok(
      await action.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        return (
          rect.left >= 0 &&
          rect.right <= innerWidth &&
          rect.top >= 0 &&
          rect.bottom <= innerHeight &&
          el.scrollWidth <= el.clientWidth + 1
        );
      }),
      name + " should fit at 320 CSS px and 200% text",
    );
  }
});

test("changing and removing an index have separate labels and a divergent edit clears redo", async (t) => {
  const ctx = await draft(t, "node");
  const { b, dialog, page, read, product } = ctx;
  await addIndex(ctx);
  const initial = await read();
  await b("Edit index name, sku").press("Enter");
  await b("Direction 2 · Descending").press("Enter");
  await page.getByRole("option", { name: "Ascending", exact: true }).click();
  await b("Save index").press("Enter");
  await b("Undo").waitFor();
  const revised = await read();
  assert.equal((await product()).behavior.indexes[0].fields.sku, 1);
  assert.match(await b("Undo").getAttribute("aria-description"), /Edit index product .*name, sku/);
  await b("Remove index name, sku").click();
  assert.match(await dialog.innerText(), /Remove 1 unique index on product \(name, sku\)/);
  await button(dialog, "Remove index").press("Enter");
  await b("Undo").waitFor();
  assert.deepEqual((await product()).behavior.indexes, []);
  assert.match(await b("Undo").getAttribute("aria-description"), /Remove index product .*name, sku/);
  await b("Undo").press("Enter");
  assert.deepEqual(await read(), revised);
  await b("Undo").press("Enter");
  assert.deepEqual(await read(), initial);
  await b("Edit index name, sku").click();
  await dialog.getByText("Unique combination", { exact: true }).click();
  await b("Save index").press("Enter");
  await b("Undo").waitFor();
  assert.equal((await product()).behavior.indexes[0].options, undefined);
  assert.ok(await b("Redo").isDisabled());
});

test("the inspector retains a selected field across editing, undo, redo and reload", async (t) => {
  const { b, dialog, page, read, product, cli, inspect, search } = await draft(t);
  const initial = await read();
  const initialCLI = await cli();
  await search("product.price");
  assert.equal(await inspect(), "product.price");
  await b("Edit settings").press("Enter");
  await dialog.getByLabel("Minimum", { exact: true }).fill("100");
  await dialog.getByLabel("Maximum", { exact: true }).fill("250");
  await dialog.getByLabel("Description").fill("Selling price");
  await dialog.getByText("Indexed", { exact: true }).click();
  await button(dialog, "Apply settings").press("Enter");
  await dialog.waitFor({ state: "hidden" });
  assert.deepEqual((await product()).fields.find((f) => f.name === "price").options, {
    min: 100,
    max: 250,
    description: "Selling price",
    index: true,
  });
  const staged = await read();
  const editedCLI = await cli();
  assert.notEqual(editedCLI, initialCLI);
  const identities = {};
  const check = async (phase, changed) => {
    identities[phase] = await inspect();
    await page.keyboard.press("Escape");
    // Check the displayed history independently of the retained selection.
    await search("product.price");
    assert.equal(await inspect(), "product.price");
    await b("Changes").press("Enter");
    const recent = await dialog.innerText();
    assert.match(recent, changed ? /Changed product\.price/ : /No recent edits to product\.price/);
    await page.keyboard.press("Escape");
    assert.equal(await cli(), changed ? editedCLI : initialCLI);
    assert.deepEqual(await read(), changed ? staged : initial);
  };
  await check("applied", true);
  await b("Undo").press("Enter");
  await check("undone", false);
  await b("Redo").press("Enter");
  await check("redone", true);
  await page.reload();
  await b("Inspect selection").waitFor();
  await check("reloaded", true);
  assert.deepEqual(identities, {
    applied: "product.price",
    undone: "product.price",
    redone: "product.price",
    reloaded: "product.price",
  });
});

test("a selected field follows Back and a later explicit choice supersedes it", async (t) => {
  const { b, dialog, page, inspect, search } = await draft(t, "node");
  await search("product.price");
  assert.equal(await inspect(), "product.price");
  await button(dialog, "Open fields").press("Enter");
  await b("Configure price").waitFor();
  await page.goBack();
  assert.equal(await inspect(), "product.price");
  await page.keyboard.press("Escape");
  await search("product.sku");
  assert.equal(await inspect(), "product.sku");
  await page.keyboard.press("Escape");
  await page.reload();
  assert.equal(await inspect(), "product.sku");
  await page.keyboard.press("Escape");
  // A second project can use an identical design and the same field names.
  const [second, stale] = await page.evaluate(() => {
    const id = crypto.randomUUID();
    localStorage.setItem("kimepop.service." + id, localStorage.getItem("kimepop.design.1"));
    return [id, history.state.schemaField];
  });
  await page.goto(base + "?view=schema&module=product&service=" + second);
  await b("Inspect selection").waitFor();
  await page.evaluate((schemaField) => history.replaceState({ ...history.state, schemaField }, ""), stale);
  await page.reload();
  assert.equal(await inspect(), "product");
});

test("schema layout history stays separate from definition changes", async (t) => {
  const { b, dialog, page, read, cli } = await draft(t);
  const original = await read();
  const commands = await cli();
  await b("Layout tools").press("Enter");
  await b("Pin selection").click();
  const pinned = page.getByRole("article", { name: "product", exact: true });
  assert.ok(await pinned.evaluate((el) => el.classList.contains("map-pin")));
  const positions = () =>
    page
      .locator(".diagram article")
      .evaluateAll((nodes) =>
        nodes.map((n) => [n.getAttribute("aria-label"), n.style.left, n.style.top, n.style.width]),
      );
  const before = await positions();
  await b("Vertical layout").click();
  await button(dialog, "Apply layout").press("Enter");
  await dialog.waitFor({ state: "hidden" });
  const after = await positions();
  assert.notDeepEqual(after, before);
  // The toolbar now offers the same layout action as the layout drawer.
  // Both must consume one shared step, never creating a definition edit.
  assert.match(await b("Undo").getAttribute("title"), /Card layout/);
  await b("Undo").press("Enter");
  assert.deepEqual(await positions(), before);
  assert.ok(await b("Undo").isDisabled());
  assert.ok(await b("Undo layout").isDisabled());
  await b("Redo").press("Enter");
  assert.deepEqual(await positions(), after);
  assert.deepEqual(await read(), original);
  await b("Undo layout").press("Enter");
  assert.deepEqual(await positions(), before);
  await b("Redo layout").press("Enter");
  assert.deepEqual(await positions(), after);
  await page.reload();
  await b("Inspect selection").waitFor();
  assert.deepEqual(await positions(), after);
  assert.ok(await b("Undo").isDisabled());
  assert.equal(await cli(), commands);
  assert.deepEqual(await read(), original);
});

async function relations(t, runtime, keyboard) {
  const { b, dialog, page, read, cli, product, inspect, search } = await draft(t, runtime);
  const initial = await read();
  const initialCLI = await cli();
  async function connect(target, array) {
    const start = b("Connect from product");
    if (keyboard) {
      await start.press("Enter");
      if (target === "supplier") await page.keyboard.press("ArrowRight");
      const end = b("Connect product to " + target);
      assert.ok(await end.evaluate((el) => el === document.activeElement));
      await page.keyboard.press("Enter");
    } else {
      await start.scrollIntoViewIfNeeded();
      const from = await start.boundingBox();
      const to = await page.getByRole("article", { name: target, exact: true }).boundingBox();
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
      await page.mouse.down();
      await page.mouse.move(to.x + 20, to.y + 30, { steps: 8 });
      await page.mouse.up();
    }
    const activate = async (target) => (keyboard ? target.press("Enter") : target.click());
    await button(dialog, "To module · " + target).waitFor();
    if (array) {
      if (keyboard) await dialog.getByRole("checkbox", { name: "Array", exact: true }).press("Space");
      else await dialog.getByText("Array", { exact: true }).click();
    }
    await activate(button(dialog, "Suggest field name"));
    const name = target + (array ? "Ids" : "Id");
    assert.equal(await dialog.getByLabel("Field name", { exact: true }).inputValue(), name);
    await activate(button(dialog, "On archive · Default (allow)"));
    await activate(page.getByRole("option", { name: "Restrict", exact: true }));
    assert.match(await dialog.innerText(), /Archive restrict/);
    await activate(button(dialog, "Add relationship"));
    await b("Configure product." + name).waitFor();
    const fields = (await product()).fields.filter((f) => f.name === name);
    assert.equal(fields.length, 1);
    assert.equal(fields[0].arg, target);
    assert.equal(fields[0].array, array);
    assert.equal(fields[0].options.onArchive, "restrict");
    assert.match(await b("Undo").getAttribute("aria-description"), new RegExp("product\\." + name));
  }
  await connect("category", false);
  const one = await read();
  const oneCLI = await cli();
  await connect("supplier", true);
  const two = await read();
  const bothCLI = await cli();
  for (const module of ["category", "supplier"]) {
    const declaration = bothCLI.indexOf("add-module " + module);
    assert.ok(declaration > 0 && declaration < bothCLI.indexOf("add-module product"));
  }
  await search("product.supplierIds");
  assert.equal(await inspect(), "product.supplierIds");
  await b("References").press("Enter");
  assert.match(await dialog.innerText(), /List of references/);
  await page.keyboard.press("Escape");
  await b("Undo").press("Enter");
  assert.deepEqual(await read(), one);
  assert.equal(await cli(), oneCLI);
  assert.equal(await inspect(), "product", "A removed field must not be replaced by a different one.");
  await page.keyboard.press("Escape");
  await b("Fields").click();
  await b("Undo").press("Enter");
  assert.deepEqual(await read(), initial);
  assert.equal(await cli(), initialCLI);
  await b("Redo").press("Enter");
  assert.deepEqual(await read(), one);
  await b("Schema").press("Enter");
  await b("Redo").press("Enter");
  assert.deepEqual(await read(), two);
  await page.reload();
  await b("Configure product.supplierIds").waitFor();
  assert.deepEqual(await read(), two);
  assert.equal(await cli(), bothCLI);
  await search("product.sku");
  await b("Undo").press("Enter");
  assert.equal(await inspect(), "product.sku", "Undoing an unrelated edit must retain the focused field.");
  await page.keyboard.press("Escape");
  await b("Redo").press("Enter");
  assert.equal(await inspect(), "product.sku");
  await page.keyboard.press("Escape");
  assert.deepEqual(await read(), two);
  return { two, bothCLI };
}

for (const runtime of ["go", "node"])
  test(
    runtime + " pointer and keyboard relationships survive undo, redo and reload in dependency order",
    async (t) => {
      const pointer = await relations(t, runtime, false);
      const keyboard = await relations(t, runtime, true);
      assert.deepEqual(keyboard, pointer);
    },
  );
