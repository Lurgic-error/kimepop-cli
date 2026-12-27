const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const gui = require("../../gui/server");

async function fixture(t) {
  const host = await gui({ port: "0", chooseFolder: null });
  t.after(() => host.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 1440, height: 940 },
    reducedMotion: "reduce",
    hasTouch: true,
  });
  page.setDefaultTimeout(4500);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const url = "http://127.0.0.1:" + host.address().port + "/?view=schema";
  const button = (name) => page.getByRole("button", { name, exact: true });
  const title = (name) => button("Open " + name + " fields");
  const lanes = page.locator(".diagram > .lane");
  const order = () =>
    lanes.evaluateAll((nodes) =>
      nodes.map((node) => Array.from(node.children, (article) => article.getAttribute("aria-label"))),
    );
  const saved = () => page.evaluate(() => localStorage.getItem("kimepop.design.1"));
  const capture = (label) =>
    process.env.KP_EVIDENCE &&
    page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "schema-layout-" + label + ".png") });
  const move = async (name) => {
    const box = await title(name).locator(".schema-grip").boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 5 });
  };
  await page.goto(url);
  await lanes.nth(2).waitFor();
  return { page, url, button, title, lanes, order, saved, capture, move, errors };
}

async function reorderWithGrip(page, button) {
  await button("Layout tools").click();
  await page.getByRole("checkbox", {name: "Reorder with grip"}).check();
  await button("Layout tools").click();
}

test("opt-in column reordering previews, cancels and saves only a project-local visual layout", async (t) => {
  const { page, url, button, title, lanes, order, saved, capture, move, errors } = await fixture(t);
  await reorderWithGrip(page, button);
  const original = await order();
  const source = await saved();
  const preview = await page.locator("#preview").textContent();
  assert.deepEqual(original, [["product"], ["category"], ["supplier"]]);
  await capture("original");
  await move("product");
  await page.mouse.down();
  await move("category");
  const moved = [["category"], ["product"], ["supplier"]];
  assert.deepEqual(await order(), moved, "preview the insertion before releasing the pointer");
  await capture("preview");
  await page.keyboard.press("Escape");
  await page.mouse.up();
  assert.deepEqual(await order(), original);
  assert.equal(page.url(), url);
  await move("product");
  await page.mouse.down();
  await move("category");
  await page.mouse.up();
  assert.deepEqual(await order(), moved);
  assert.equal(await saved(), source);
  assert.equal(await page.locator("#preview").textContent(), preview);
  await page.reload();
  await lanes.nth(2).waitFor();
  assert.deepEqual(await order(), moved);
  const other = await page.evaluate(async () => {
    const id = crypto.randomUUID();
    const { starter } = await import("/design.mjs");
    localStorage.setItem("kimepop.service." + id, JSON.stringify(starter()));
    return id;
  });
  await page.goto(url + "&service=" + other);
  await lanes.nth(2).waitFor();
  assert.deepEqual(
    await order(),
    original,
    "same-named modules from another project stay in their own layout",
  );
  await page.goto(url);
  await lanes.nth(2).waitFor();
  assert.deepEqual(await order(), moved);
  await button("Reset layout").click();
  assert.deepEqual(await order(), original);
  assert.equal(await title("product").evaluate((el) => el === document.activeElement), true);
  await title("product").click();
  await button("Configure stock").waitFor();
  await button("Schema").click();
  await lanes.nth(2).waitFor();
  assert.deepEqual(await order(), original);
  assert.deepEqual(errors, []);
});

test("schema keyboard moves keep focus and visual order through reflow and ignore broken preferences", async (t) => {
  const { page, title, button, order, lanes, saved, capture, errors } = await fixture(t);
  const original = await order();
  const source = await saved();
  const handle = title("product");
  await button("Edit product.sku").click();
  const draft = page.locator(".schema-inline").getByLabel("Field name", { exact: true });
  await draft.fill("name");
  await handle.press("Alt+ArrowRight");
  assert.deepEqual(await order(), original, "an unresolved field edit must keep its module in place");
  assert.equal(await draft.inputValue(), "name");
  assert.equal(await saved(), source);
  await draft.fill("sku");
  await page.locator(".schema-inline").getByRole("button", { name: "Cancel" }).click();
  await lanes.nth(2).waitFor();
  await button("Connect from product").press("Enter");
  await button("Connect product to category").waitFor();
  await page.keyboard.press("Alt+ArrowRight");
  assert.deepEqual(await order(), original, "choosing a relationship must not reorder the modules");
  await page.keyboard.press("Escape");
  await handle.focus();
  await page.keyboard.press("Alt+ArrowRight");
  assert.deepEqual(await order(), [["category"], ["product"], ["supplier"]]);
  await page.keyboard.press("Alt+ArrowLeft");
  assert.deepEqual(await order(), original);
  await page.keyboard.press("Alt+ArrowRight");
  assert.equal(await handle.evaluate((el) => document.activeElement === el), true);
  await page.emulateMedia({ colorScheme: "dark" });
  for (const [width, scale] of [
    [768, 100],
    [320, 200],
    [1440, 100],
  ]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate((s) => (document.documentElement.style.fontSize = s + "%"), scale);
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))),
        ),
    );
    assert.deepEqual((await order()).flat(), ["category", "product", "supplier"]);
    assert.equal(await handle.evaluate((el) => document.activeElement === el), true);
    assert.ok(
      await page
        .locator(".diagram")
        .evaluate(
          (el) => el.scrollWidth <= el.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth,
        ),
    );
    await handle.scrollIntoViewIfNeeded();
    await capture("keyboard-" + width);
    if (width === 320) {
      assert.equal(await lanes.count(), 1);
      assert.doesNotMatch(await page.locator(".schema-hint").innerText(), /column 2/);
      await page.keyboard.press("Alt+ArrowUp");
      assert.deepEqual(await order(), [["product", "category", "supplier"]]);
      await page.keyboard.press("Alt+ArrowDown");
    }
  }
  assert.equal(await saved(), source);
  await button("Reset layout").click();
  assert.deepEqual(await order(), original);
  await handle.press("Alt+ArrowRight");
  await page.evaluate(() => {
    const key = Object.keys(localStorage).find((name) => name.startsWith("kimepop.schema-layout."));
    const stale = JSON.parse(localStorage.getItem(key));
    stale.order = [[1], [1], [0]];
    localStorage.setItem(key, JSON.stringify(stale));
  });
  await page.reload();
  await lanes.nth(2).waitFor();
  assert.deepEqual(await order(), original);
  assert.deepEqual(errors, []);
});

if (browserType.name() === "chromium")
  test("schema touch drag inserts across unequal lanes and cancels without a stray click", async (t) => {
    const { page, title, order, saved, button, capture, errors } = await fixture(t);
    await reorderWithGrip(page, button);
    await page.setViewportSize({ width: 768, height: 990 });
    await page.emulateMedia({ forcedColors: "active" });
    await page.waitForFunction(() => document.querySelectorAll(".diagram > .lane").length === 2);
    const source = await saved();
    const start = await order();
    assert.deepEqual(start, [["product"], ["category", "supplier"]]);
    const touch = await page.context().newCDPSession(page);
    const send = (type, point) =>
      touch.send("Input.dispatchTouchEvent", { type, touchPoints: point ? [point] : [] });
    const center = async (name) => {
      const box = await title(name).locator(".schema-grip").boundingBox();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    };
    const from = await center("category");
    const to = await center("product");
    await send("touchStart", from);
    await send("touchMove", to);
    await page.locator(".schema-moving").waitFor();
    assert.notEqual(
      await title("category").locator(".schema-grip").evaluate((el) => getComputedStyle(el).backgroundImage),
      "none",
    );
    assert.deepEqual(await order(), [["category", "product"], ["supplier"]]);
    await capture("touch");
    await send("touchCancel");
    assert.deepEqual(await order(), start);
    await send("touchStart", from);
    await send("touchMove", to);
    await send("touchEnd");
    assert.deepEqual(await order(), [["category", "product"], ["supplier"]]);
    assert.equal(await saved(), source);
    await title("category").tap();
    await button("Configure code").waitFor();
    assert.deepEqual(errors, []);
  });

test("linked schema moves keep the active trace, its destinations and source declaration", async (t) => {
  const { page, title, button, order, saved, capture, errors } = await fixture(t);
  await button("Add relationship").click();
  await page.getByLabel("Field name", { exact: true }).fill("category");
  await page.getByRole("dialog").getByRole("button", { name: "Add relationship" }).click();
  await button("Trace relationship · All relationships").click();
  await page.getByRole("option", { name: /product\.category/ }).click();
  const board = page.locator(".diagram");
  await board.locator("g.selected path[data-link]").waitFor({ state: "attached" });
  const source = await saved();
  // Compare actual on-screen endpoints. Firefox can report subpixel
  // differences after the two jump buttons scroll the diagram.
  const anchors = (direction) =>
    board.evaluate((board, sign) => {
      const line = board.querySelector("g.selected path[data-link]");
      const from = board.querySelector(".trace-source").getBoundingClientRect();
      const to = board.querySelector(".trace-target").getBoundingClientRect();
      const a = line.getPointAtLength(0).matrixTransform(line.getScreenCTM());
      const z = line.getPointAtLength(line.getTotalLength()).matrixTransform(line.getScreenCTM());
      return (
        Math.sign(z.x - a.x) === sign &&
        Math.abs(a.y - from.top - from.height / 2) <= 1 &&
        Math.abs(z.y - to.top - to.height / 2) <= 1 &&
        Math.abs(z.x - (sign > 0 ? to.left : to.right)) <= 2
      );
    }, direction);
  assert.ok(await anchors(1));
  const initial = await order();
  await title("product").press("Alt+ArrowRight");
  assert.notDeepEqual(await order(), initial);
  assert.ok(await anchors(-1));
  await button("Target module").click();
  assert.equal(await title("category").evaluate((el) => el === document.activeElement), true);
  await button("Source field").click();
  assert.equal(
    await button("Configure product.category").evaluate((el) => el === document.activeElement),
    true,
  );
  await capture("trace");
  assert.equal(await saved(), source);
  await button("Reset layout").click();
  assert.deepEqual(await order(), initial);
  assert.ok(await anchors(1));
  assert.deepEqual(errors, []);
});
