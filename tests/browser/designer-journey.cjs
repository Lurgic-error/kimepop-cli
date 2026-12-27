const test = require("node:test");
const assert = require("node:assert/strict");
const { browserType } = require("./fixture-engine.cjs");
const host = require("../../gui/server");
async function open(t, view = "schema", design) {
  const server = await host({ port: "0", chooseFolder: null });
  t.after(() => server.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1120, height: 780 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(3500);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, []));
  if (design)
    await page.addInitScript((d) => {
      if (!localStorage.getItem("kimepop.design.1"))
        localStorage.setItem("kimepop.design.1", JSON.stringify(d));
    }, design);
  await page.goto("http://127.0.0.1:" + server.address().port + "/?view=" + view);
  const b = (name) => page.getByRole("button", { name, exact: true });
  const read = () => page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")));
  return { page, b, read };
}
test("one field edit across panels, validation and both history controls", async (t) => {
  const { page, b, read } = await open(t);
  await b("Add field to product").click();
  const name = page.getByLabel("Field name", { exact: true });
  await name.fill("sku");
  assert.match(await page.locator("#schema-edit-error").innerText(), /Duplicate/);
  await name.fill("categoryId");
  assert.equal(await page.locator("#schema-edit-error").innerText(), "");
  await b("Cancel").click();
  await b("Edit product.stock").click();
  await b("Advanced settings").press("Enter");
  const d = page.getByRole("dialog");
  await d.getByLabel("Minimum", { exact: true }).fill("100");
  await d.getByLabel("Maximum", { exact: true }).fill("25");
  await b("Apply settings").click();
  assert.match(await d.innerText(), /Minimum cannot/);
  await d.getByLabel("Maximum", { exact: true }).fill("250");
  assert.doesNotMatch(await d.innerText(), /Minimum cannot/);
  await d.getByLabel("Description").fill("Warehouse count");
  await d.getByText("Indexed", { exact: true }).click();
  await b("Apply settings").click();
  await b("Done").click();
  await b("Fields").click();
  await b("Undo").click();
  const stock = async () => (await read()).modules[0].fields.find((f) => f.name === "stock");
  assert.equal((await stock()).options?.index, undefined);
  await b("Redo").click();
  assert.equal((await stock()).options.max, 250);
  assert.match(await page.locator("#preview").innerText(), /Warehouse count/);
  await b("Schema").click();
  await b("Configure product.stock").click();
  await d.getByLabel("Maximum", { exact: true }).fill("280");
  await page.keyboard.press("Escape");
  await b("Keep editing").click();
  assert.equal(await d.getByLabel("Maximum", { exact: true }).inputValue(), "280");
  await page.keyboard.press("Escape");
  await b("Discard changes").click();
  assert.equal((await stock()).options.max, 250);
});
test("qualified search, keyboard trace, zoom and personal layout survive refresh", async (t) => {
  const { starter } = await import("../../gui/web/design.mjs");
  const design = starter();
  design.modules[0].fields.push({
    name: "categoryId",
    type: "ref",
    arg: "category",
    required: false,
    array: false,
  });
  const { page, b, read } = await open(t, "schema", design);
  const search = page.getByLabel("Search schema", { exact: true });
  await search.fill("product.categoryId");
  await search.press("Enter");
  await b("Fit both").click();
  await b("Back to selection").click();
  await b("Zoom in").click();
  assert.match(await page.locator(".map-scale").innerText(), /120%/);
  await b("Layout tools").click();
  await b("Pin selection").click();
  await page.reload();
  await search.waitFor();
  assert.equal(await page.locator(".map-scale").innerText(), "120%");
  assert.deepEqual(await read(), design);
});
for (const view of ["schema", "architecture"]) {
  test(view + " enables Back to selection only while a previous map view exists", async (t) => {
    const { starter } = await import("../../gui/web/design.mjs");
    const { scenario } = await import("../../examples/designer/scenario.mjs");
    const design = view === "schema" ? starter() : scenario();
    if (view === "schema") {
      design.modules[0].fields.push({ name: "categoryId", type: "ref", arg: "category", required: false, array: false });
    }
    const { page, b, read } = await open(t, view, design);
    if (view === "schema") {
      await b("Trace relationship · All relationships").click();
      await page.getByRole("option", { name: "product.categoryId → category", exact: true }).click();
    } else {
      const side = page.getByRole("complementary", { name: "Architecture inspector" });
      await side.getByRole("button", { name: /HTTP · place/ }).first().press("Enter");
    }
    const back = b("Back to selection");
    const fit = b("Fit both");
    const zoom = () => page.locator(".map-scale").innerText();
    const offset = () => page.locator(".map-viewport").evaluate((node) => [node.scrollLeft, node.scrollTop]);
    const focused = (control) => control.evaluate((node) => node === document.activeElement);
    await fit.waitFor();
    const original = await read();
    assert.equal(await back.isDisabled(), true, "a fresh map has no return checkpoint");
    await b("Zoom in").press("Enter");
    const before = await zoom();
    const initialOffset = await offset();
    await fit.press("Enter");
    const pair = await zoom();
    assert.notEqual(pair, before);
    assert.equal(await back.isEnabled(), true);
    await b("Zoom in").click();
    // The schema can fit at exactly 100%, so one zoom step may recreate
    // the first checkpoint. Exercise two genuinely different return views.
    if ((await zoom()) === before) await b("Zoom in").click();
    const middle = await zoom();
    const middleOffset = await offset();
    assert.notEqual(middle, before);
    await fit.click();
    // Repeating an already fitted view must not consume an extra Back.
    await fit.press("Enter");
    await back.press("Enter");
    assert.equal(await zoom(), middle);
    assert.deepEqual(await offset(), middleOffset);
    assert.equal(await back.isEnabled(), true);
    assert.equal(await focused(back), true);
    await page.keyboard.press("Enter");
    assert.equal(await zoom(), before);
    assert.deepEqual(await offset(), initialOffset);
    assert.equal(await back.isDisabled(), true, "return consumed the final checkpoint");
    assert.equal(await focused(fit), true, "focus should stay in trace navigation");
    await page.keyboard.press("Enter");
    assert.equal(await zoom(), pair);
    assert.equal(await back.isEnabled(), true);
    await back.click();
    assert.equal(await zoom(), before);
    assert.deepEqual(await offset(), initialOffset);
    assert.equal(await back.isDisabled(), true);
    assert.deepEqual(await read(), original);
  });
}
test("selection inspector shows the actual field and generated declaration", async (t) => {
  const { page, b } = await open(t);
  const q = page.getByLabel("Search schema", { exact: true });
  await q.fill("product.stock");
  await q.press("Enter");
  await b("Inspect selection").click();
  const dialog = page.getByRole("dialog");
  assert.match(await dialog.innerText(), /product.stock/);
  await b("CLI declaration").click();
  assert.match(await dialog.innerText(), /stock:integer!/);
});
test("drag from a field, snap both endpoints, move the head and review reversal", async (t) => {
  const { page, b, read } = await open(t);
  const from = page.locator('article[aria-label="product"]'),
    to = page.locator('article[aria-label="category"]');
  const a = await b("Edit product.price").boundingBox(),
    z = await to.boundingBox();
  await page.mouse.move(a.x + 55, a.y + 10);
  await page.mouse.down();
  await page.mouse.move(z.x + z.width * 0.75, z.y + 3, { steps: 12 });
  assert.equal(await page.locator(".snap-preview").count(), 1);
  await page.mouse.up();
  const d = page.getByRole("dialog");
  await d.getByLabel("Field name", { exact: true }).fill("categoryId");
  await d.getByRole("button", { name: "Add relationship", exact: true }).click();
  const head = page.locator('[data-endpoint="head"]');
  await head.waitFor();
  const point = await head.boundingBox(),
    target = await to.boundingBox();
  assert.ok(Math.abs(point.y + point.height / 2 - target.y) < 4);
  await page.mouse.move(point.x + point.width / 2, point.y + point.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x + 1, target.y + target.height * 0.65, { steps: 10 });
  await page.mouse.up();
  const moved = await head.boundingBox();
  assert.ok(Math.abs(moved.x + moved.width / 2 - target.x) < 4);
  const tail = page.locator('[data-endpoint="tail"]');
  const start = await tail.boundingBox(),
    r = await from.boundingBox();
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(r.x + r.width * 0.55, r.y + r.height - 1, { steps: 10 });
  await page.mouse.up();
  const bottom = await tail.boundingBox();
  assert.ok(Math.abs(bottom.y + bottom.height / 2 - r.y - r.height) < 4);
  // Dragging out into empty space must track the pointer without silently
  // moving either anchor when released. Only a card can accept a drop.
  for (const [endpoint, index] of [[tail, 0], [head, 1]]) {
    const before = await endpoint.boundingBox();
    const x = Math.round((r.x + r.width + target.x) / 2);
    const y = Math.round(target.y + 30);
    await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
    await page.mouse.down();
    await page.mouse.move(x, y, { steps: 8 });
    const preview = await page.locator(".snap-preview circle").nth(index).boundingBox();
    assert.ok(Math.abs(preview.x + preview.width / 2 - x) < 2, "free endpoint follows pointer");
    await page.mouse.up();
    assert.equal(await page.locator(".snap-preview").count(), 0);
    assert.equal(await d.count(), 0);
    assert.deepEqual(await endpoint.boundingBox(), before);
  }
  assert.equal(await b("Tail · Bottom").count(), 1);
  assert.equal(await b("Arrowhead · Left").count(), 1);
  assert.ok(
    await b("Arrowhead · Left")
      .locator(".choice")
      .evaluate((el) => el.offsetHeight < 30),
  );
  const position = page.getByRole("slider", { name: "Tail position" });
  assert.equal(await position.count(), 1);
  assert.equal(await position.inputValue(), "55");
  const beforeMove = await read();
  await position.press("ArrowRight");
  assert.equal(await position.inputValue(), "60");
  assert.ok(Math.abs((await tail.boundingBox()).x - bottom.x - r.width * 0.05) < 2);
  assert.deepEqual(await read(), beforeMove);
  await tail.scrollIntoViewIfNeeded();
  if (process.env.KP_EVIDENCE) await page.screenshot({ path: process.env.KP_EVIDENCE + "/snapped.png" });
  await page.reload();
  await head.waitFor();
  assert.ok(Math.abs((await head.boundingBox()).x - moved.x) < 4);
  assert.equal(await position.inputValue(), "60");
  await page.setViewportSize({ width: 320, height: 740 });
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  const tip = page.getByRole("slider", { name: "Arrowhead position" });
  await tip.press("Home");
  assert.equal(await tip.inputValue(), "5");
  assert.ok((await tip.boundingBox()).width > 60);
  if (process.env.KP_EVIDENCE) await page.screenshot({ path: process.env.KP_EVIDENCE + "/ports-320.png" });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
  await page.setViewportSize({ width: 1120, height: 780 });
  await b("Reverse product.categoryId").click();
  await d.getByLabel("New reference name").fill("productId");
  await b("Reverse relationship").click();
  const data = await read();
  assert.equal(data.modules[1].fields.at(-1).arg, "product");
  assert.equal(
    data.modules[0].fields.some((f) => f.name === "categoryId"),
    false,
  );
  await b("Undo").click();
  assert.equal((await read()).modules[0].fields.at(-1).name, "categoryId");
});

test("architecture preserves the provider through impact, editing and reload", async (t) => {
  const { scenario } = await import("../../examples/designer/scenario.mjs");
  const design = scenario();
  const { page, b, read } = await open(t, "architecture", design);
  const side = page.getByRole("complementary", { name: "Architecture inspector" });
  const contract = side.getByRole("button", { name: /HTTP · place/ }).first();
  await contract.press("Enter");
  await b("Schema · entry.rating").click();
  await b("Edit entry.rating").waitFor();
  assert.equal(await page.locator(".diagram article").count(), 1);
  assert.equal(new URL(page.url()).searchParams.get("memberId"), design.architecture.services[1].id);
  await b("Edit entry.rating").click();
  await b("Advanced settings").click();
  const dialog = page.locator("dialog[open]").last();
  await dialog.getByText("Indexed", { exact: true }).click();
  await b("Apply settings").click();
  await b("Done").click();
  const saved = await read();
  assert.equal(
    saved.modules
      .filter((m) => m.fields[1].options?.index)
      .map((m) => m.service)
      .join(","),
    "beta",
  );
  await b("Undo").click();
  await page.goBack();
  await b("Schema · entry.rating").waitFor();
  await b("Edit dependency").press("Enter");
  await dialog.getByLabel("Contract or topic").fill("replacement");
  await b("Save to draft").press("Enter");
  assert.equal((await read()).architecture.relations[0].contract, "replacement");
  await b("Undo").click();
  assert.equal((await read()).architecture.relations[0].contract, "place");
  await b("Redo").click();
  await page.reload();
  await side
    .getByRole("button", { name: /HTTP · replacement/ })
    .first()
    .click();
  await b("Remove dependency").press("Enter");
  await b("Remove from draft").press("Enter");
  assert.equal((await read()).architecture.relations.length, 8);
  await b("Undo").click();
  assert.equal((await read()).architecture.relations.length, 9);
  const url = new URL(page.url());
  url.searchParams.append("edge", design.architecture.relations[0].id);
  url.searchParams.append("edge", design.architecture.relations[1].id);
  await page.goto(url.toString());
  await page.getByText(/link is missing, conflicting/).waitFor();
});

test("mobile inspector stays reachable and filters the underlying relationships", async (t) => {
  const { scenario } = await import("../../examples/designer/scenario.mjs");
  const { page } = await open(t, "architecture", scenario());
  await page.setViewportSize({ width: 320, height: 740 });
  await page.evaluate(() => (document.documentElement.style.fontSize = "32px"));
  const side = page.getByRole("complementary", { name: "Architecture inspector" });
  await side.getByRole("searchbox").fill("reserve");
  assert.equal(await side.locator(".arch-list button").count(), 1);
  await side.getByRole("button", { name: /HTTP · reserve/ }).press("Enter");
  await side.getByRole("button", { name: "Schema · entry.rating" }).waitFor();
});

test("an automatic connection retains its other anchor when adjusted after reload", async (t) => {
  const { starter } = await import("../../gui/web/design.mjs");
  const d = starter();
  d.modules[0].fields.push({ name: "categoryId", type: "ref", arg: "category", required: false, array: false });
  const { page, read } = await open(t, "schema", d);
  await page.locator("#schema-trace-select").click();
  await page.getByRole("option", { name: /product.categoryId/ }).click();
  const tip = page.getByRole("slider", { name: "Arrowhead position" });
  const tail = page.locator('[data-endpoint="tail"]');
  await page.reload();
  await tip.waitFor();
  const before = await read();
  async function relativeAnchor() {
    const box = await tail.boundingBox();
    const card = await page.locator('article[aria-label="product"]').boundingBox();
    return { x: box.x - card.x, y: box.y - card.y };
  }
  const box = await relativeAnchor();
  await tip.press("End");
  assert.equal(await tip.inputValue(), "95");
  const after = await relativeAnchor();
  assert.ok(Math.abs(after.x - box.x) < 3 && Math.abs(after.y - box.y) < 3, "keep the stored reference end in place");
  assert.deepEqual(await read(), before);
});

test("dragging an existing arrowhead to another module requires review and is undoable", async (t) => {
  const { starter } = await import("../../gui/web/design.mjs");
  const d = starter();
  d.modules[0].fields.push({
    name: "categoryId",
    type: "ref",
    array: false,
    required: false,
    arg: "category",
  });
  const { page, b, read } = await open(t, "schema", d);
  const head = page.locator('[data-endpoint="head"]');
  const card = page.locator('article[aria-label="supplier"]');
  await card.scrollIntoViewIfNeeded();
  const source = await head.boundingBox(),
    dest = await card.boundingBox();
  await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
  await page.mouse.down();
  await page.mouse.move(dest.x + 60, dest.y + 4, { steps: 8 });
  await page.mouse.up();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Reference name").fill("supplierId");
  assert.equal((await read()).modules[0].fields.at(-1).arg, "category");
  await b("Change endpoint").click();
  assert.equal((await read()).modules[0].fields.at(-1).arg, "supplier");
  await b("Undo").click();
  assert.equal((await read()).modules[0].fields.at(-1).arg, "category");
});

test("a touch drag on a field previews and cancels without opening the field", async (t) => {
  const { page, b, read } = await open(t);
  if (page.context().browser().browserType().name() !== "chromium") return t.skip("Chromium input protocol");
  await b("Edit product.price").waitFor();
  const original = await read();
  const touch = await page.context().newCDPSession(page);
  const send = (type, point) =>
    touch.send("Input.dispatchTouchEvent", { type, touchPoints: point ? [point] : [] });
  const source = await b("Edit product.price").boundingBox(),
    to = await page.locator('article[aria-label="category"]').boundingBox();
  const start = { x: source.x + 50, y: source.y + 10 },
    end = { x: to.x + 50, y: to.y + 6 };
  await send("touchStart", start);
  await send("touchMove", end);
  await page.locator(".snap-preview").waitFor();
  await send("touchCancel");
  assert.equal(await page.getByRole("dialog").count(), 0);
  await send("touchStart", start);
  await send("touchMove", end);
  await send("touchEnd");
  await page.getByRole("dialog", { name: "Add relationship" }).waitFor();
  await b("Cancel").click();
  assert.deepEqual(await read(), original);
});

test("keyboard authoring creates a proposal without a runtime integration", async (t) => {
  const { scenario } = await import("../../examples/designer/scenario.mjs");
  const { page, b, read } = await open(t, "architecture", scenario());
  await b("Select alpha").press("Enter");
  await b("Connect services").press("Enter");
  const dialog = page.locator("dialog[open]").last();
  await dialog.getByRole("button", { name: /Target · Choose provider/ }).press("Enter");
  await page.getByRole("option", { name: "member-13", exact: true }).press("Enter");
  await dialog.getByLabel("Contract or topic").fill("summary");
  await b("Save to draft").press("Enter");
  const a = (await read()).architecture;
  assert.equal(a.relations.length, 10);
  assert.equal(a.relations.at(-1).proposal, true);
  assert.equal(a.integrations.length, 0);
  await page.reload();
  await page.getByRole("heading", { name: "summary", exact: true }).waitFor();
});
test("renaming a mapped field and module preserves IDs without renaming another service", async (t) => {
  const { scenario } = await import("../../examples/designer/scenario.mjs");
  const { readDesign } = await import("../../gui/web/design.mjs");
  const design = scenario(),
    edge = design.architecture.relations[0];
  const { page, b, read } = await open(t, "architecture&edge=" + edge.id, design);
  await b("Schema · entry.rating").click();
  await b("Edit entry.rating").click();
  await page.getByLabel("Field name", { exact: true }).fill("score");
  await b("Done").click();
  const saved = await read();
  assert.equal(saved.architecture.resources.find((m) => m.id === edge.resource).fields.score, edge.field);
  await b("Edit module entry").click();
  await page.getByLabel("Module name", { exact: true }).fill("record");
  await b("Apply changes").click();
  await b("Edit record.score").waitFor();
  const updated = readDesign(JSON.stringify(await read()));
  assert.equal(updated.architecture.resources.find((m) => m.id === edge.resource).name, "record");
  assert.equal(updated.modules.filter((m) => m.name === "entry").length, 12);
  await page.reload();
  await b("Edit record.score").waitFor();
});

test("the checked-in collaboration design imports, downloads and reopens losslessly", async (t) => {
  const fs = require("node:fs"),
    path = require("node:path");
  const { page, b, read } = await open(t, "overview");
  await b("Architecture").waitFor();
  const file = path.resolve(__dirname, "../../examples/designer/collaboration.json");
  const data = JSON.parse(fs.readFileSync(file));
  await page.locator("#upload").setInputFiles(file);
  await page.locator("dialog[open]").getByRole("button", { name: "Open design", exact: true }).click();
  await b("Architecture").click();
  await b("Select beta").waitFor();
  assert.equal(await page.locator(".arch-node").count(), 14);
  const downloading = page.waitForEvent("download");
  await b("Save design").click();
  const saved = JSON.parse(fs.readFileSync(await (await downloading).path()));
  assert.deepEqual(saved, data);
  await page.reload();
  await b("Select beta").waitFor();
  assert.deepEqual((await read()).architecture, data.architecture);
});
test("contract impact follows provider mapping and lists alternate evidence with a return path", async (t) => {
  const { scenario } = await import("../../examples/designer/scenario.mjs");
  const design = scenario();
  const { page, b } = await open(t, "architecture", design);
  const side = page.getByRole("complementary", { name: "Architecture inspector" });
  const q = side.getByLabel("Filter relationships");
  await q.fill("place");
  await side
    .getByRole("button", { name: /HTTP · place/ })
    .first()
    .click();
  await side.getByRole("button", { name: "Contract impact" }).click();
  await side.getByRole("heading", { name: "beta / entry.rating" }).waitFor();
  const evidence = side.locator(".impact-evidence");
  assert.match(await evidence.innerText(), /alpha.*place/);
  assert.match(await evidence.innerText(), /reserve/);
  assert.match(await evidence.innerText(), /charlie/);
  await b("Trace entry.label").click();
  assert.match(await evidence.innerText(), /No evidenced consumers/);
  await page.goBack();
  await page.goBack();
  assert.equal(await q.inputValue(), "place");
  await b("Schema · entry.rating").waitFor();
});

test("Alt-dragging the title draws a relationship while a plain drag moves the module", async (t) => {
  const { page, b, read } = await open(t);
  const source = b("Open product fields");
  const box = await source.boundingBox(),
    target = await b("Open category fields").boundingBox();
  const before = await read();
  await page.mouse.move(box.x + 18, box.y + box.height / 2);
  await page.keyboard.down("Alt");
  await page.mouse.down();
  await page.mouse.move(target.x + 16, target.y + target.height / 2, { steps: 10 });
  assert.equal(await page.locator(".snap-preview").count(), 1);
  await page.mouse.up();
  await page.keyboard.up("Alt");
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Add relationship", exact: true }).waitFor();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  assert.deepEqual(await read(), before);
  assert.equal(await source.locator(".schema-grip").count(), 1);
});

test("Fields keeps the mapped field identity and refuses to orphan a contract", async (t) => {
  const { scenario } = await import("../../examples/designer/scenario.mjs");
  const design = scenario(),
    edge = design.architecture.relations[0];
  const { page, b, read } = await open(t, "architecture&edge=" + edge.id, design);
  await b("Schema · entry.rating").click();
  await b("Open entry fields").click();
  await page.getByLabel("Field name 2", { exact: true }).fill("score");
  await page.getByLabel("Field name 2", { exact: true }).blur();
  const saved = await read();
  assert.equal(saved.architecture.resources.find((m) => m.id === edge.resource).fields.score, edge.field);
  await b("Remove field 2").click();
  await page.locator(".rule-conflict").waitFor();
  assert.equal((await read()).modules.find((m) => m.service === "beta").fields[1].name, "score");
});

test("invalid map links identify the failed selection and recover without choosing a service", async (t) => {
  const { scenario } = await import("../../examples/designer/scenario.mjs");
  const design = scenario(),
    a = design.architecture,
    edge = a.relations[0];
  const { page, b, read } = await open(t, "architecture", design);
  // Establish that the initial link loads this project before replacing the
  // document. WebKit otherwise cancels the original editor's module imports.
  await b("Select alpha").waitFor();
  const initial = new URL(page.url());
  for (const params of [
    { edge: "" },
    { edge: "missing" },
    { edge: edge.id, node: a.services[3].id },
    { edge: edge.id, node: edge.to, resource: edge.resource, property: "f1" },
    { projectId: a.services[1].id },
  ]) {
    const url = new URL(initial);
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
    await page.goto(url.toString());
    await page.getByRole("heading", { name: "Selection unavailable" }).waitFor();
    await b("Open project map").press("Enter");
    await b("Select alpha").waitFor();
    assert.equal(await b("Edit dependency").count(), 0);
    assert.deepEqual((await read()).architecture, a);
  }
});

test("Escape during a service link drag clears the line and cancels creation", async (t) => {
  const { scenario } = await import("../../examples/designer/scenario.mjs");
  const design = scenario(),
    { page, b, read } = await open(t, "architecture", design);
  const box = await b("Connect from alpha").boundingBox();
  await page.mouse.move(box.x + 12, box.y + 12);
  await page.mouse.down();
  await page.mouse.move(box.x + 75, box.y + 50, { steps: 6 });
  assert.equal(await page.locator(".snap-preview").count(), 1);
  await page.keyboard.press("Escape");
  assert.equal(await page.locator(".snap-preview").count(), 0);
  await page.mouse.up();
  assert.equal(await page.getByRole("dialog").count(), 0);
  assert.deepEqual((await read()).architecture, design.architecture);
  await b("Select alpha").click();
  await b("Open service").waitFor();
});

test("inventory stores one category and a restricted list of suppliers in dependency order", async (t) => {
  const { page, b, read } = await open(t);
  const dialog = page.getByRole("dialog", { name: "Add relationship" });
  const connect = async (to, many) => {
    await b("Connect from product").press("Enter");
    if (many) await page.keyboard.press("ArrowRight");
    await b("Connect product to " + to).press("Enter");
    if (many) {
      await dialog.getByText("Array", { exact: true }).click();
      await b("On archive · Default (allow)").press("Enter");
      await page.getByRole("option", { name: "Restrict", exact: true }).press("Enter");
      assert.match(await dialog.innerText(), /a list of IDs for supplier .*Archive restrict/);
    }
    await b("Suggest field name").press("Enter");
    assert.equal(
      await dialog.getByLabel("Field name", { exact: true }).inputValue(),
      to + (many ? "Ids" : "Id"),
    );
    await dialog.getByRole("button", { name: "Add relationship", exact: true }).press("Enter");
  };
  await connect("category", false);
  await page.waitForFunction(
    () => document.activeElement?.getAttribute("aria-label") === "Configure product.categoryId",
  );
  await connect("supplier", true);
  await page.waitForFunction(
    () => document.activeElement?.getAttribute("aria-label") === "Configure product.supplierIds",
  );
  const { plan } = await import("../../gui/web/design.mjs");
  const saved = await read();
  const refs = saved.modules[0].fields.slice(-2);
  assert.deepEqual(
    refs.map((f) => [f.name, f.type, f.arg, f.array]),
    [
      ["categoryId", "ref", "category", false],
      ["supplierIds", "ref", "supplier", true],
    ],
  );
  assert.equal(refs[1].options.onArchive, "restrict");
  const cli = await page.locator("#preview").innerText();
  assert.ok(cli.includes("categoryId:ref(category)") && cli.includes("supplierIds:ref(supplier)"));
  const output = plan(saved);
  assert.deepEqual(output.modules.map((m) => m.name).sort(), ["category", "product", "supplier"]);
  const lines = cli.split("\n");
  const index = (key) => lines.findIndex((s) => s.includes(" " + key + " "));
  assert.ok(
    index("category") >= 0 &&
      index("supplier") >= 0 &&
      index("product") > index("category") &&
      index("product") > index("supplier"),
    cli,
  );
  await b("Undo").click();
  assert.equal((await read()).modules[0].fields.at(-1).name, "categoryId");
  await b("Redo").click();
  assert.deepEqual((await read()).modules[0].fields.slice(-2), refs);
  const product = output.modules.at(-1);
  assert.equal(product.name, "product");
  assert.equal(product.options.supplierIds.onArchive, "restrict");
  if (process.env.KIMEPOP_GO) {
    const response = await page.request.post(new URL("/generate", page.url()).href, {
      headers: { Origin: new URL(page.url()).origin },
      data: output,
    });
    assert.equal(response.status(), 200);
    const files = require("fflate").unzipSync(await response.body());
    const spec = JSON.parse(
      Buffer.from(files["inventory-api/internal/modules/product/product.spec.json"]).toString(),
    );
    assert.match(JSON.stringify(spec), /supplierIds/);
    assert.match(JSON.stringify(spec), /categoryId/);
    assert.match(JSON.stringify(spec), /"onArchive":"restrict"/);
  }
});

test("removal review follows local consumers, protects the draft and opens the exact repair", async t=>{
  const {starter,field}=await import("../../gui/web/design.mjs");
  const design=starter();
  design.modules[0].fields.push({...field("categoryId","ref"),arg:"category"});
  design.modules[2].fields.push({...field("featured","ref"),arg:"product"});
  const {page,b,read}=await open(t,"module&module=category",design);
  const before=await read();
  await b("Edit module").click();
  const form=page.getByRole("dialog",{name:"Edit module"});
  await form.getByLabel("Module name",{exact:true}).fill("proposedName");
  await form.getByRole("button",{name:"Remove",exact:true}).click();
  const review=page.getByRole("dialog",{name:"Module in use"});
  const text=await review.innerText();
  assert.match(text,/Direct references/);
  assert.match(text,/product.categoryId/);
  assert.match(text,/Indirect dependents/);
  assert.match(text,/supplier.featured/);
  await b("Review product.categoryId").click();
  await b("Keep editing").click();
  assert.equal(await form.getByLabel("Module name",{exact:true}).inputValue(),"proposedName");
  await form.getByRole("button",{name:"Remove",exact:true}).click();
  await b("Review product.categoryId").click();
  await b("Discard changes").click();
  assert.equal(new URL(page.url()).searchParams.get("module"),"product");
  assert.equal(await page.locator("#editor h1").innerText(),"product");
  assert.equal(await page.locator("#module tbody input:focus").inputValue(),"categoryId");
  assert.deepEqual(await read(),before);
});

test("inspecting an inbound reference uses the owner's storage and explains the arrow", async (t) => {
  const { starter, field } = await import("../../gui/web/design.mjs");
  const design = { ...starter(), runtime: "go", database: "postgres" };
  const [product] = design.modules;
  product.behavior = { storage: "relational" };
  product.fields = [field("sku", "string", true)];
  product.fields.push({ ...field("groupId", "ref", true), arg: "category" });
  const { page, b } = await open(t, "schema", design);
  const search = page.getByLabel("Search schema", { exact: true });
  await search.fill("category");
  await search.press("Enter");
  await b("Inspect selection").click();
  await b("References").click();
  const dialog = page.getByRole("dialog");
  assert.match(await dialog.innerText(), /product.groupId → category/);
  assert.match(await dialog.innerText(), /Go validation and PostgreSQL foreign key/);
  assert.match(await dialog.innerText(), /string ID/);
  await page.keyboard.press("Escape");
  assert.match(await page.locator(".schema-stats").innerText(), /Source → target/);
});

test("relational links explain single IDs and update enforcement when delete policy changes", async (t) => {
  const { starter, field } = await import("../../gui/web/design.mjs");
  const design = { ...starter(), runtime: "go", database: "sqlite" };
  const [product] = design.modules;
  product.behavior = { storage: "relational" };
  product.fields = [field("sku", "string", true)];
  const { page, b } = await open(t, "schema", design);
  await b("Add relationship").click();
  const dialog = page.getByRole("dialog");
  const name = dialog.getByLabel("Field name", { exact: true });
  await name.fill("categoryId");
  assert.equal(await dialog.getByLabel("Array", { exact: true }).isDisabled(), true);
  assert.match(await dialog.innerText(), /SQLite foreign key/);
  await b("On delete · Default (restrict)").click();
  await page.getByRole("option", { name: "Allow", exact: true }).click();
  assert.doesNotMatch(await dialog.innerText(), /SQLite foreign key/);
  assert.match(await dialog.innerText(), /Go validation/);
  assert.equal(await name.inputValue(), "categoryId");
});
