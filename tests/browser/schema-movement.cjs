// Moving a card is a personal layout edit. It must not create a link, open
// the fields page, change a generated declaration or require arranging first.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { browserType, fullTab } = require("./fixture-engine.cjs");
const gui = require("../../gui/server");

async function open(
  t,
  { width = 1440, height = 990, many = 0, touch = false, linked = false, runtime = "go" } = {},
) {
  const design = (await import("../../gui/web/design.mjs")).starter();
  design.runtime = runtime;
  if (many) {
    const model = design.modules[0];
    design.modules = Array.from({ length: many }, (_, i) => ({
      ...structuredClone(model),
      name: "record" + i,
    }));
  }
  if (linked && many) {
    for (const owner of design.modules.slice(1))
      owner.fields.push({
        name: "parentId",
        type: "ref",
        arg: "record0",
        required: true,
        array: false,
      });
  } else if (linked)
    design.modules[0].fields.push({
      name: "categoryId",
      type: "ref",
      arg: "category",
      required: true,
      array: false,
    });
  const server = await gui({ port: 0, chooseFolder: null });
  t.after(() => server.close());
  const browser = await browserType.launch();
  let original, saved;
  const errors = [];
  t.after(async () => {
    try {
      assert.deepEqual(errors, []);
      if (original !== undefined) assert.equal(await saved(), original, "a layout never writes project data");
    } finally {
      await browser.close();
    }
  });
  const page = await browser.newPage({
    viewport: { width, height },
    hasTouch: touch,
    colorScheme: touch ? "dark" : "light",
    reducedMotion: "reduce",
  });
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(7000);
  await page.addInitScript((d) => {
    if (!localStorage.getItem("kimepop.design.1"))
      localStorage.setItem("kimepop.design.1", JSON.stringify(d));
  }, design);
  await page.goto("http://127.0.0.1:" + server.address().port + "/?view=schema");
  const view = page.locator(".schema-canvas .map-viewport");
  const cards = view.locator("article");
  const b = (name) => page.getByRole("button", { name, exact: true }).first();
  const settle = () =>
    page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    );
  const shot = async (name) => {
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, name + ".png") });
  };
  saved = () => page.evaluate(() => localStorage.getItem("kimepop.design.1"));
  const camera = () =>
    page.evaluate(() =>
      JSON.parse(
        localStorage.getItem(Object.keys(localStorage).find((k) => k.startsWith("kimepop.camera.1.schema."))),
      ),
    );
  const rect = async (n) => {
    const r = await n.boundingBox();
    assert.ok(r, "card has a visible position");
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  };
  await cards.first().waitFor({ timeout: 30000 });
  await settle();
  original = await saved();
  const start = async (locator) => {
    const r = await rect(locator),
      x = r.x + r.w / 2,
      y = r.y + r.h / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    return (dx, dy, steps = 4) => page.mouse.move(x + dx, y + dy, { steps });
  };
  return { page, view, b, cards, settle, shot, camera, rect, start };
}

const close = (actual, expected, label) =>
  assert.ok(Math.abs(actual - expected) < 2.1, label + " · " + actual + " vs " + expected);

test("a connected move follows the pointer and the visible undo and redo controls undo placement first", async (t) => {
  const { page, b, rect, start, view, camera, settle, shot } = await open(t, { linked: true });
  const wire = view.locator(".connections path[data-link]").first();
  const original = await wire.getAttribute("d");
  const name = b("Open product fields"),
    base = await rect(name);
  const move = await start(name.locator("span").first());
  await move(26, 78);
  await settle();
  const preview = await wire.getAttribute("d");
  assert.notEqual(preview, original, "the live wire follows its owner");
  await page.mouse.up();
  await settle();
  await shot("connected");
  assert.equal(await wire.getAttribute("d"), preview);
  assert.equal(await b("Undo").isEnabled(), true);
  assert.match(await b("Undo").getAttribute("title"), /layout/i);
  const after = await camera();
  await page.keyboard.press("ControlOrMeta+z");
  await settle();
  assert.equal(await wire.getAttribute("d"), original);
  close((await rect(name)).y, base.y, "keyboard undo restores origin");
  await b("Redo").click();
  await settle();
  assert.deepEqual((await camera()).boxes, after.boxes);
  assert.equal(await wire.getAttribute("d"), preview);
  await b("Undo").click();
  await settle();
  assert.equal(await wire.getAttribute("d"), original);
  assert.equal(await b("Undo").isDisabled(), true);
});

test("fine keyboard nudges preserve a negative position, then bring the header back into view", async (t) => {
  const { page, b, view, camera, settle, rect } = await open(t);
  const a = b("Open product fields");
  const base = await rect(a);
  await a.press("Alt+Shift+ArrowRight");
  await settle();
  const after = (await rect(a)).x;
  assert.ok(Math.abs(after - base.x - 1) < 0.6, "fine move is one pixel");
  for (let i = 0; i < 7; i++) await a.press("Shift+ArrowLeft");
  await settle();
  const point = await camera();
  assert.ok(Math.min(...Object.values(point.boxes).map((b) => b.x)) < -52);
  assert.ok((await rect(a)).x >= (await rect(view)).x);
  assert.equal(await a.evaluate((el) => el === document.activeElement), true);
  await page.reload();
  await a.waitFor();
  await settle();
  assert.deepEqual((await camera()).boxes, point.boxes);
});

test("a new module gets a clear space beside a personal layout and project undo still removes it", async (t) => {
  const { page, b, cards, settle, camera, rect, start, shot } = await open(t);
  const move = await start(b("Open product fields").locator("span").first());
  await move(14, 70);
  await page.mouse.up();
  await settle();
  const before = await camera();
  await page.locator(".diagram-tools").getByRole("button", { name: "Add module", exact: true }).click();
  await page.getByRole("dialog").getByLabel("Module name", { exact: true }).fill("warehouse");
  await b("Create module").click();
  await b("Add field to warehouse").waitFor();
  await settle();
  const added = await rect(page.getByRole("article", { name: "warehouse", exact: true }));
  const after = await camera();
  const others = await Promise.all(
    (await page.locator('.diagram article:not([aria-label="warehouse"])').all()).map((n) => rect(n)),
  );
  await shot("new-module");
  await b("Undo").click();
  await b("Open product fields").waitFor();
  await settle();
  assert.equal(await cards.count(), 3);
  assert.equal(Object.keys(after.boxes).length, 4, "layout should include the newly created card");
  assert.deepEqual(
    Object.entries(after.boxes).filter(([key]) => key in before.boxes),
    Object.entries(before.boxes),
  );
  assert.ok(
    others.every(
      (n) =>
        added.x + added.w <= n.x || n.x + n.w <= added.x || added.y + added.h <= n.y || n.y + n.h <= added.y,
    ),
    "new card obscures an older card",
  );
});

test("Fit all stays stable across repeated clicks and moving at overview scale", async (t) => {
  const { b, view, cards, settle, rect } = await open(t, { many: 37, width: 1610 });
  const from = await rect(cards.first()),
    size = await rect(view);
  for (let i = 0; i < 4; i++) {
    await b("Fit all").click();
    await settle();
  }
  const after = await rect(cards.first());
  close((await rect(view)).h, size.h, "repeated fitting does not collapse the canvas");
  close(after.w, from.w, "same card width");
  close(after.h, from.h, "same card height");
});

test("moving a linked collapsed module routes its wire from the visible header", async (t) => {
  const { page, b, view, start, settle, shot } = await open(t, { linked: true });
  await b("Layout tools").click();
  await b("Collapse or expand").click();
  await b("Layout tools").click();
  const move = await start(b("Open product fields"));
  await move(26, 72);
  await settle();
  const point = await view.evaluate((n) => {
    const r = n.querySelector(".map-collapsed .entity-head").getBoundingClientRect();
    const path = n.querySelector(".connections path[data-link]");
    const p = path.getPointAtLength(0).matrixTransform(path.getScreenCTM());
    return [p.x - r.right, p.y - (r.top + r.height / 2)];
  });
  await page.mouse.up();
  await shot("collapsed-connection");
  close(point[0], 0, "wire starts at right edge");
  close(point[1], 0, "wire starts at center of the collapsed header");
});

test("dragging one of 37 cards only redraws the affected relationship in each frame", async (t) => {
  const { page, b, view, start, settle, shot } = await open(t, { many: 37, width: 1610, linked: true });
  const header = b("Open record1 fields");
  if (!(await header.isVisible())) {
    await view.locator('article[aria-label="record1"] .map-caption').click();
    await header.waitFor();
  }
  await settle();
  const edges = view.locator(".connections path[data-link]");
  assert.equal(await edges.count(), 36);
  const move = await start(header);
  await move(13, 24);
  await settle();
  const initial = await edges.evaluateAll((nodes) => {
    window.oldEdges = nodes;
    return nodes.map((n) => n.getAttribute("d"));
  });
  await move(25, 68);
  await settle();
  const stats = await edges.evaluateAll(
    (nodes, paths) => ({
      changed: nodes.filter((n, i) => n.getAttribute("d") !== paths[i]).length,
      replaced: window.oldEdges.filter((n) => !n.isConnected).length,
    }),
    initial,
  );
  t.diagnostic("37 modules, 36 links, one moving module · " + JSON.stringify(stats));
  await shot("busy-board");
  await page.mouse.up();
  assert.equal(stats.changed, 1);
  assert.ok(stats.replaced <= 1, "unchanged relationships must not be rebuilt during a drag");
});

test("moving a shared target updates all 36 paths, clickable lines and endpoints in place", async (t) => {
  const { page, view, start, settle, shot } = await open(t, { many: 37, linked: true });
  const target = view.locator('article[aria-label="record0"] .map-caption');
  const move = await start(target);
  await move(14, 22, 1);
  await settle();
  const wires = view.locator(".connections g");
  const initial = await wires.evaluateAll((groups) => {
    window.wireParts = groups.flatMap((group) => [group, ...group.children]);
    return groups.map((g) => g.querySelector("[data-link]").getAttribute("d"));
  });
  assert.equal(initial.length, 36);
  await move(38, 60, 1);
  await settle();
  const result = await wires.evaluateAll((groups, initial) => {
    let changed = 0,
      stale = 0;
    for (const [i, g] of groups.entries()) {
      const path = g.querySelector("path[data-link]");
      const d = path.getAttribute("d");
      if (d !== initial[i]) changed++;
      if (g.querySelector(".schema-line-hit").getAttribute("d") !== d) stale++;
      for (const end of ["tail", "head"]) {
        const ref = path.getPointAtLength(end === "tail" ? 0 : path.getTotalLength());
        const dot = g.querySelector('[data-endpoint="' + end + '"]');
        if (Math.hypot(dot.cx.baseVal.value - ref.x, dot.cy.baseVal.value - ref.y) > 0.5) stale++;
      }
    }
    return { changed, stale, removed: window.wireParts.filter((n) => !n.isConnected).length };
  }, initial);
  t.diagnostic(JSON.stringify(result));
  await shot("shared-target");
  await page.mouse.up();
  assert.deepEqual(result, { changed: 36, stale: 0, removed: 0 });
});

test("a placed endpoint keeps its percentage and direction while a target moves and after reopening", async (t) => {
  const { page, b, view, start, settle, rect, shot } = await open(t, { linked: true });
  await page.locator("#schema-trace-select").click();
  await page.getByRole("option", { name: /product\.categoryId/ }).click();
  const slider = page.getByRole("slider", { name: "Arrowhead position" });
  await slider.press("End");
  const target = b("Open category fields");
  const tip = view.locator('g.selected [data-endpoint="head"]');
  const tail = view.locator('g.selected [data-endpoint="tail"]');
  await b("Zoom out").click();
  await target.scrollIntoViewIfNeeded();
  await settle();
  const origin = await rect(tip),
    source = await rect(tail);
  const move = await start(target);
  await move(27, 52);
  await settle();
  const position = await rect(tip);
  close(position.x, origin.x + 27, "custom head follows the title on x");
  close(position.y, origin.y + 52, "custom head follows the title on y");
  close((await rect(tail)).x, source.x, "tail stays on its source");
  close((await rect(tail)).y, source.y, "tail keeps its position");
  const aligned = async () => {
    const data = await tip.evaluate((dot) => {
      const group = dot.parentElement,
        tip = group.children[2],
        line = group.firstElementChild;
      // At fractional CSS zoom, getScreenCTM can omit the enclosing zoom
      // for an untransformed path. Use this diagram's 1:1 viewBox and the
      // actual rendered rectangle, including the scroll offset.
      const svg = line.ownerSVGElement;
      const area = svg.getBoundingClientRect(),
        box = svg.viewBox.baseVal;
      const point = line.getPointAtLength(line.getTotalLength());
      const visible = new DOMPoint(
        area.left + (point.x * area.width) / box.width,
        area.top + (point.y * area.height) / box.height,
      );
      const arrow = new DOMPoint(0, 0).matrixTransform(tip.getScreenCTM());
      const hit = group.querySelector(".schema-line-hit");
      const hot = dot.getBoundingClientRect();
      const target = document
        .querySelector('.diagram article[aria-label="category"]')
        .getBoundingClientRect();
      const lineArea = line.getBoundingClientRect();
      return {
        visible: [visible.x, visible.y],
        arrow: [arrow.x, arrow.y],
        dot: [hot.x + hot.width / 2, hot.y + hot.height / 2],
        line: [lineArea.left, lineArea.top, lineArea.right, lineArea.bottom],
        target: [target.x, target.y, target.width, target.height],
        hit: hit.getAttribute("d") === line.getAttribute("d"),
      };
    });
    t.diagnostic(JSON.stringify(data));
    const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
    const [x, y, w, h] = data.target;
    const dx = Math.min(Math.abs(data.dot[0] - x), Math.abs(data.dot[0] - x - w));
    const [l, top, r, bottom] = data.line;
    return (
      dist(data.visible, data.arrow) < 1 &&
      dist(data.visible, data.dot) < 1 &&
      data.hit &&
      data.dot[0] >= l - 1 &&
      data.dot[0] <= r + 1 &&
      data.dot[1] >= top - 1 &&
      data.dot[1] <= bottom + 1 &&
      dx < 1 &&
      Math.abs(data.dot[1] - y - (h * Number(await slider.inputValue())) / 100) < 1
    );
  };
  await shot("endpoint-in-motion");
  assert.ok(await aligned());
  await page.mouse.up();
  await settle();
  assert.equal(await slider.inputValue(), "95");
  await shot("custom-port");
  await page.reload();
  await slider.waitFor();
  await settle();
  assert.equal(await slider.inputValue(), "95");
  assert.ok(await aligned());
  await slider.press("ArrowLeft");
  await settle();
  assert.equal(await slider.inputValue(), "90");
  assert.ok(await aligned(), "the same edge remains editable after moving a card");
});

test("a burst of pointer samples redraws the linked layout at most once per frame", async (t) => {
  const { page, b, settle, rect, start } = await open(t, { linked: true });
  const header = b("Open product fields");
  await page.evaluate(() => {
    window.addEventListener(
      "pointerdown",
      (e) => {
        window.dragPointer = e.pointerId;
      },
      { once: true, capture: true },
    );
  });
  const move = await start(header.locator("span").first());
  await move(10, 9);
  await settle();
  const base = await rect(header);
  // A real active drag receives a synchronous burst. A fast trackpad can
  // deliver several movements between two paints. Only the newest one matters.
  const writes = await page.evaluate(() => {
    const item = document.querySelector(".schema-moving");
    const viewport = document.querySelector(".map-viewport");
    const id = window.dragPointer;
    if (!viewport.hasPointerCapture(id)) throw new Error("Test requires a live captured pointer");
    const hit = item.querySelector(".schema-handle span").getBoundingClientRect();
    const changes = new MutationObserver(() => {});
    changes.observe(item, { attributes: true, attributeFilter: ["style"] });
    for (let i = 1; i <= 32; i++)
      viewport.dispatchEvent(
        new PointerEvent("pointermove", {
          pointerId: id,
          isPrimary: true,
          bubbles: true,
          clientX: hit.x + hit.width / 2 + i,
          clientY: hit.y + hit.height / 2 + 2 * i,
        }),
      );
    const n = changes.takeRecords().length;
    changes.disconnect();
    return n;
  });
  t.diagnostic("Synchronous card style mutations for 32 simulated samples · " + writes);
  await settle();
  close((await rect(header)).y, base.y + 64, "last sample wins");
  await page.keyboard.press("Escape");
  await page.mouse.up();
  assert.ok(writes <= 2, "one pair of position writes at most per frame");
});

test("a fresh schema moves one header or grip to an exact point, with undo, reload and a normal title click", async (t) => {
  const { page, view, b, cards, settle, shot, camera, rect, start } = await open(t);
  const product = b("Open product fields"),
    other = b("Open category fields");
  const base = await rect(product),
    stationary = await rect(other);
  const saved = await camera();
  const move = await start(product.locator("span").first());
  await move(64, 52);
  await settle();
  await shot("header-drag");
  assert.equal(
    await page.locator(".snap-preview,.schema-linking").count(),
    0,
    "a title drag never starts a relationship",
  );
  close((await rect(product)).x, base.x + 64, "follows the pointer on x");
  close((await rect(product)).y, base.y + 52, "follows the pointer on y");
  close((await rect(other)).x, stationary.x, "other cards do not swap");
  assert.deepEqual(await camera(), saved, "drag previews stay out of storage");
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await settle();
  close((await rect(product)).x, base.x, "Escape restores position");
  assert.deepEqual(await camera(), saved);
  const grip = await start(product.locator(".schema-grip"));
  await grip(21, 93);
  await page.mouse.up();
  await settle();
  await shot("grip-drop");
  close((await rect(product)).x, base.x + 21, "free grip x");
  close((await rect(product)).y, base.y + 93, "free grip y");
  assert.equal(await page.locator("dialog[open]").count(), 0);
  assert.equal(await view.locator("article.map-placed").count(), 3);
  const final = await camera();
  await b("Layout tools").click();
  await b("Undo layout").click();
  await settle();
  assert.deepEqual((await camera()).boxes, saved.boxes);
  await b("Redo layout").click();
  await settle();
  assert.deepEqual((await camera()).boxes, final.boxes);
  await page.reload();
  await cards.first().waitFor();
  await settle();
  close((await rect(product)).y, base.y + 93, "saved placement survives reload");
  await product.click();
  await b("Configure stock").waitFor();
});

test("dragging a pinned title inside its own button never opens Fields and keeps click and unpin available", async (t) => {
  const { page, b, cards, camera, rect, settle, shot, start } = await open(t);
  const title = b("Open product fields");
  const tools = b("Layout tools");
  const prior = await title.getAttribute("title");
  const initialURL = page.url();
  await tools.click();
  await b("Clear selection").click();
  await title.press("Shift+Space");
  await b("Pin selection").click();
  await tools.click();
  await settle();
  const saved = await camera();
  const before = await rect(title);
  const move = await start(title);
  await move(35, 0);
  await page.mouse.up();
  await settle();
  await shot("pinned-release");
  assert.equal(page.url(), initialURL, "a blocked move is not a title click");
  assert.deepEqual(await rect(title), before);
  assert.deepEqual(await camera(), saved);
  assert.match(await title.getAttribute("title"), /Pinned.*Layout tools/i);
  assert.doesNotMatch(await title.getAttribute("title"), /Drag to move/);
  assert.match(await title.getAttribute("aria-description"), /productId.*Pinned/);
  assert.equal(await title.getAttribute("aria-keyshortcuts"), null);
  assert.match(await cards.first().locator(".map-caption").getAttribute("title"), /Pinned/);
  await page.reload();
  await title.waitFor();
  await settle();
  assert.match(await title.getAttribute("title"), /Pinned/);
  await tools.click();
  await b("Pin selection").click();
  assert.equal(await title.getAttribute("title"), prior);
  assert.match(await title.getAttribute("aria-keyshortcuts"), /Shift\+ArrowUp/);
  await b("Pin selection").click();
  await tools.click();
  await title.click();
  await b("Configure stock").waitFor();
});

test("keyboard focus raises an overlapped card above a saved selection after reload", async (t) => {
  const { page, b, cards, view, camera, rect, settle, start, shot } = await open(t, { runtime: "node" });
  const under = b("Open product fields");
  const over = b("Open category fields");
  const [p, c] = await Promise.all([rect(under), rect(over)]);
  const move = await start(over);
  await move(p.x + p.w / 2 - c.x - c.w / 2, p.y - c.y);
  await page.mouse.up();
  await settle();
  const saved = await camera();
  assert.ok(saved.selection[0].endsWith("/category"));
  await page.reload();
  await cards.first().waitFor();
  await settle();
  const hit = () =>
    under.evaluate((n) => {
      const r = n.getBoundingClientRect();
      return document
        .elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
        ?.closest("article")
        ?.getAttribute("aria-label");
    });
  assert.equal(await hit(), "category", "the fixture covers the original card");
  await view.focus();
  await page.keyboard.press(fullTab);
  await settle();
  assert.ok(await under.evaluate((n) => n === document.activeElement));
  await shot("overlap-focus");
  assert.equal(await hit(), "product", "the focused control must be visible and reachable");
  assert.deepEqual(await camera(), saved, "tabbing doesn't move cards or change the selection");
  await page.keyboard.press("Shift+ArrowDown");
  await settle();
  close((await rect(under)).y, p.y + 16, "nudge the focused card");
  close((await rect(over)).y, p.y, "other card stays put");
});

test("schema drags keep a group together at non-default zoom and pan the board when the pointer stays at an edge", async (t) => {
  const { page, view, b, settle, rect, start, shot, camera } = await open(t, { many: 18, width: 1276 });
  await b("Layout tools").click();
  await b("Reset zoom").click();
  await b("Layout tools").click();
  const a = b("Open record0 fields"),
    c = b("Open record1 fields");
  await a.evaluate((n) => n.scrollIntoView({ block: "nearest" }));
  await b("Zoom out").click();
  await settle();
  const current = view.locator(".map-selected");
  if (!(await current.count())) await a.press("Shift+Space");
  await c.press("Shift+Space");
  await settle();
  const group = await current.count();
  assert.equal(group, 2);
  const r0 = await rect(a),
    r1 = await rect(c);
  const drag = await start(a.locator(".schema-grip"));
  await drag(47, 34);
  await settle();
  close((await rect(a)).x, r0.x + 47, "zoom does not distort drag x");
  close((await rect(a)).y, r0.y + 34, "zoom does not distort drag y");
  close((await rect(c)).x, r1.x + 47, "the entire group moves equally");
  await page.mouse.up();
  await settle();
  const before = await camera();
  const p = await rect(view),
    r = await rect(a);
  const outer = await page.locator("#editor").evaluate((el) => el.scrollTop);
  await start(a.locator("span").first());
  const bottom = Math.min(p.y + p.h, page.viewportSize().height) - 6;
  await page.mouse.move(r.x + 55, bottom, { steps: 5 });
  await page.waitForFunction(
    (top) => document.querySelector(".map-viewport").scrollTop > top + 70,
    before.top,
    { timeout: 3000 },
  );
  await shot("edge");
  assert.equal(await page.locator("#editor").evaluate((el) => el.scrollTop), outer);
  assert.deepEqual(await camera(), before);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await settle();
  assert.deepEqual(await camera(), before);
  close((await rect(a)).x, r.x, "cancel after pan x");
  close((await rect(a)).y, r.y, "cancel after pan y");
});

test("the first free drag keeps the board under the pointer when toolbar space is tight", async (t) => {
  const { page, b, view, start, settle, rect } = await open(t, { linked: true });
  const title = b("Open product fields");
  const jumps = [];
  for (const width of [458, 512, 569, 636, 701, 768, 856, 990, 1050, 1140, 1220, 1260, 1290, 1380, 1440]) {
    await page.setViewportSize({ width, height: 1030 });
    await settle();
    const top = (await rect(view)).y;
    const before = await rect(title);
    const move = await start(title);
    await move(8, 23);
    await settle();
    const preview = (await rect(title)).y - before.y;
    await page.mouse.up();
    await settle();
    const shift = (await rect(view)).y - top;
    if (Math.abs(shift) > 1 || Math.abs(preview - 23) > 2) jumps.push({ width, shift, preview });
    await b("Undo").press("Enter");
    await settle();
  }
  assert.deepEqual(jumps, [], "toolbar reflow must not shift a card under the pointer");
});

test("Reset layout returns a freely moved card to its column and Undo restores the personal position", async (t) => {
  const { page, b, rect, settle, camera, shot } = await open(t);
  const title = b("Open product fields");
  assert.ok(await b("Reset layout").isDisabled(), "automatic positions do not need resetting");
  const before = await rect(title);
  await title.press("Shift+ArrowDown");
  await settle();
  const moved = await camera();
  close((await rect(title)).y, before.y + 16, "card is in free layout");
  assert.ok(await b("Reset layout").isEnabled(), "a free layout needs a reset");
  await page.reload();
  await title.waitFor();
  await settle();
  await b("Reset layout").press("Enter");
  await settle();
  close((await rect(title)).y, before.y, "return to lane");
  assert.deepEqual((await camera()).boxes, {});
  assert.ok(await b("Undo").evaluate((n) => n.matches(":focus")));
  await b("Undo").press("Enter");
  await settle();
  assert.deepEqual((await camera()).boxes, moved.boxes);
  await shot("restored");
});

test("collapsed cards keep a name and a drag handle in a 37-module overview", async (t) => {
  const { page, b, cards, rect, start, settle, shot } = await open(t, { many: 37, width: 1610 });
  const mini = cards.first().locator(".map-caption");
  await mini.waitFor();
  await b("Layout tools").click();
  await b("Collapse or expand").click();
  await b("Layout tools").click();
  await settle();
  const item = page.locator(".diagram .map-collapsed .map-caption").first();
  await shot("collapsed");
  assert.ok(await item.isVisible(), "collapsed overview still has a target");
  const base = await rect(item);
  assert.ok(base.h >= 24, "zoomed-out cards keep a usable pointer target");
  const drag = await start(item);
  await drag(12, 38);
  await page.mouse.up();
  await settle();
  close((await rect(item)).y, base.y + 38, "drag the miniature");
});

for (const [width, height, many, linked] of [
  [768, 1024, 37, false],
  [1024, 990, 37, false],
  [320, 936, 37, false],
  [320, 936, 37, true],
  [768, 1024, 37, true],
  [1440, 990, 122, true],
]) {
  test(`dense Fit all uses the view at ${width}px for ${many} ${linked ? "linked" : "unlinked"} cards`, async (t) => {
    const { page, b, view, cards, camera, settle, shot, rect, start } = await open(t, {
      many,
      width,
      height,
      linked,
      runtime: width === 1024 ? "go" : "node",
    });
    await b("Fit all").click();
    await settle();
    const sample = () =>
      view.evaluate((v) => {
        const area = v.getBoundingClientRect();
        const items = [...v.querySelectorAll(".map-caption")];
        const bounds = items.map((n) => n.getBoundingClientRect());
        const inside = bounds.filter(
          (r) =>
            r.width &&
            r.left >= area.left - 1 &&
            r.right <= area.right + 1 &&
            r.top >= area.top - 1 &&
            r.bottom <= area.bottom + 1,
        );
        const clipped = items.filter((n) => {
          const s = n.querySelector("span");
          return s.scrollWidth > s.clientWidth + 1 || s.scrollHeight > s.clientHeight + 1;
        });
        const front = items.filter((n, i) => {
          const r = bounds[i];
          return n.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
        });
        return {
          shown: inside.length,
          clipped: clipped.length,
          front: front.length,
          shortest: Math.min(...bounds.map((r) => r.height)),
          narrowest: Math.min(...bounds.map((r) => r.width)),
        };
      });
    const stats = await sample();
    t.diagnostic(JSON.stringify(stats));
    await shot("dense-" + width + (linked ? "-linked" : ""));
    assert.equal(stats.shown, many, "every card fits inside the viewport");
    assert.equal(stats.clipped, 0, "each short name is readable");
    assert.equal(stats.front, many, "connections never cover a drag target");
    assert.ok(stats.shortest >= 24 && stats.narrowest >= 24, "every item is a usable target");
    const item = cards.first().locator(".map-caption");
    const initial = await rect(item);
    await b("Fit all").click();
    await settle();
    const before = await rect(item);
    close(before.w, initial.w, "repeating Fit all keeps the scale");
    close(before.x, initial.x, "repeating Fit all keeps the horizontal position");
    close(before.y, initial.y, "repeating Fit all keeps the vertical position");
    if (linked) assert.equal(await view.locator(".connections path[data-link]").count(), many - 1);
    assert.deepEqual((await camera()).boxes, {}, "fitting leaves personal placement alone");
    const move = await start(item);
    await move(21, 25);
    await page.mouse.up();
    await settle();
    close((await rect(item)).x, before.x + 21, "drag at fitted zoom");
    close((await rect(item)).y, before.y + 25, "drag at fitted zoom");
    const moved = await camera();
    await page.keyboard.press("ControlOrMeta+z");
    await settle();
    assert.deepEqual((await camera()).boxes, {});
    await b("Redo").click();
    await settle();
    assert.deepEqual((await camera()).boxes, moved.boxes);
    const name = await cards.first().getAttribute("aria-label");
    await item.click();
    await b("Open " + name + " fields").waitFor();
    await settle();
    await shot("focused-" + width + (linked ? "-linked" : ""));
    const header = await rect(cards.first().locator(".entity-head"));
    const viewport = await rect(view);
    assert.ok(
      header.x >= viewport.x - 1 && header.x + header.w <= viewport.x + viewport.w + 1,
      "focusing a moved miniature reveals the full title and actions",
    );
    assert.deepEqual((await camera()).boxes, moved.boxes);
  });
}

test("each miniature in a large overview is a drag target and keeps its focus action", async (t) => {
  const { page, b, cards, settle, rect, start, shot } = await open(t, { many: 37, width: 1610 });
  const first = cards.first().locator(".map-caption");
  await first.waitFor();
  const caption = await rect(first.locator("span"));
  assert.ok(
    caption.w > 35 && caption.h >= 13,
    "opening fit is based on real columns and leaves readable module titles",
  );
  assert.equal(await cards.locator(".map-caption:visible").count(), 37);
  assert.deepEqual(
    await cards
      .locator(".map-caption span")
      .evaluateAll((elements) =>
        elements
          .filter((e) => e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1)
          .map((e) => e.textContent),
      ),
    [],
    "all 37 short names should be distinct",
  );
  await shot("opening-overview");
  const from = await rect(first);
  const drag = await start(first);
  await drag(34, 46);
  await page.mouse.up();
  await settle();
  await shot("overview");
  close((await rect(first)).x, from.x + 34, "miniature caption moves");
  close((await rect(first)).y, from.y + 46, "caption keeps current zoom");
  await first.click();
  await b("Open record0 fields").waitFor();
});

test("cards can move past the old left edge, keep their position and return to view", async (t) => {
  const { page, b, view, rect, start, settle, shot, camera } = await open(t);
  const a = b("Open product fields"),
    c = b("Open category fields");
  const base = await rect(a),
    stationary = await rect(c);
  const drag = await start(a.locator("span").first());
  await drag(-65, 53);
  await page.mouse.up();
  await settle();
  close((await rect(a)).x, base.x - 65, "the original canvas origin is not a wall");
  close((await rect(c)).x, stationary.x, "the rest of the diagram stays put");
  const point = await camera();
  await page.reload();
  await a.waitFor();
  await settle();
  close((await rect(a)).x, base.x - 65, "same view after reload");
  await b("Fit all").click();
  await settle();
  await shot("fit-after-move");
  const screen = await rect(view);
  for (const card of await view.locator("article").all()) {
    const item = await rect(card);
    assert.ok(item.x >= screen.x - 1 && item.x + item.w <= screen.x + screen.w + 1);
  }
  assert.deepEqual((await camera()).boxes, point.boxes);
});

for (const mode of ["placed", "automatic", "linked"])
  test("Alt and wheel zoom around the pointer in both directions · " + mode, async (t) => {
    const { page, b, camera, rect, settle } = await open(t, { linked: mode === "linked" });
    const title = b("Open category fields");
    if (mode === "placed") await title.press("Shift+ArrowRight");
    await settle();
    const saved = await camera();
    const center = async () => {
      const r = await rect(title);
      return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
    };
    const from = await center();
    await page.mouse.move(from.x, from.y);
    await page.keyboard.down("Alt");
    for (const delta of [120, -120]) {
      await page.mouse.wheel(0, delta);
      await page.waitForFunction(
        (scale) => document.querySelector(".map-scale")?.textContent === scale,
        delta > 0 ? "83%" : "100%",
      );
      await settle();
      const p = await center();
      close(p.x, from.x, "pointer remains over the title on x");
      close(p.y, from.y, "pointer remains over the title on y");
      assert.deepEqual((await camera()).boxes, saved.boxes, "zoom never rewrites placements");
    }
    await page.keyboard.up("Alt");
  });

test("a blank click or Escape releases a group without moving a second card on the next drag", async (t) => {
  const { page, view, b, cards, camera, rect, start, settle } = await open(t);
  const product = b("Open product fields");
  const category = b("Open category fields");
  const group = view.locator("article.map-selected");
  const empty = await rect(view);
  const blank = [empty.x + 8, empty.y + 12];
  assert.equal(await group.count(), 1);
  await category.press("Shift+Space");
  assert.equal(await group.count(), 2);
  await page.mouse.move(...blank);
  await page.mouse.down();
  await page.mouse.move(blank[0] + 44, blank[1] + 12, { steps: 4 });
  await page.mouse.up();
  await settle();
  assert.equal(await group.count(), 2, "dragging empty space is a pan and keeps the group");
  await page.mouse.click(...blank);
  assert.equal(await group.count(), 0, "clicking empty space clears the group");
  const other = await rect(category);
  const drag = await start(product);
  await drag(0, 52);
  await page.mouse.up();
  await settle();
  assert.equal(await group.count(), 1);
  assert.deepEqual(await rect(category), other, "moving the former group member leaves siblings still");
  await category.press("Shift+Space");
  assert.equal(await group.count(), 2);
  const before = await camera();
  await page.keyboard.press("Escape");
  await settle();
  assert.equal(await group.count(), 0);
  assert.equal(await cards.count(), 3);
  assert.deepEqual((await camera()).boxes, before.boxes);
  assert.deepEqual((await camera()).selection, []);
});

test("pan tool, Space and middle drag cross field controls without side effects", async (t) => {
  const { page, b, view, rect, settle, shot, camera } = await open(t, { many: 8, width: 1000, height: 860 });
  const pan = b("Pan canvas");
  const tool = page.locator(".schema-camera");
  await tool.evaluate((e) => e.scrollIntoView({ block: "start" }));
  const scroll = () => view.evaluate((el) => el.scrollTop);
  const initial = await camera();
  for (const mode of ["Space", "middle", "tool"]) {
    if (mode === "tool") {
      await pan.click();
      assert.equal(await pan.getAttribute("aria-pressed"), "true");
    }
    await view.evaluate((el) => {
      el.scrollTop = 0;
      el.focus({ preventScroll: true });
    });
    await settle();
    const field = view.locator("article .schema-row").nth(2);
    const r = await rect(field),
      x = r.x + r.w / 2,
      y = r.y + r.h / 2;
    await page.mouse.move(x, y);
    if (mode === "Space") await page.keyboard.down("Space");
    const button = mode === "middle" ? "middle" : "left";
    await page.mouse.down({ button });
    await page.mouse.move(x, y - 73, { steps: 5 });
    await settle();
    assert.equal(await page.locator(".snap-preview,.schema-linking,.schema-arranging").count(), 0, mode);
    close(await scroll(), 73, "vertical pan over field via " + mode);
    await page.mouse.up({ button });
    if (mode === "Space") await page.keyboard.up("Space");
    await settle();
    assert.deepEqual((await camera()).boxes, initial.boxes);
    assert.deepEqual((await camera()).selection, initial.selection);
    assert.equal(await page.locator(".schema-editing,dialog[open]").count(), 0);
  }
  await shot("pan-tool");
  await page.keyboard.press("Escape");
  assert.equal(await pan.getAttribute("aria-pressed"), "false");
});

test("Node.js works at 320px with doubled text, a forced-colors toolbar and saved movement after resize", async (t) => {
  const { page, b, view, settle, rect, start, shot, camera } = await open(t, {
    width: 320,
    height: 936,
    runtime: "node",
    touch: true,
  });
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await page.emulateMedia({ forcedColors: "active" });
  await view.evaluate((n) => n.scrollIntoView({ block: "center" }));
  await settle();
  const header = b("Open product fields");
  const original = await rect(header);
  const move = await start(header);
  await move(11, 64);
  await page.mouse.up();
  await settle();
  close((await rect(header)).y, original.y + 64, "movement at 320 with large type");
  assert.equal(
    await page
      .locator("#preview")
      .innerText()
      .then((s) => s.includes("kimepop-go")),
    false,
  );
  const saved = await camera();
  await shot("forced-320-200");
  for (const w of [320, 768, 1440]) {
    if (w !== 320) await page.setViewportSize({ width: w, height: 936 });
    await settle();
    const state = await page.evaluate(() => {
      const main = document.querySelector("#editor"),
        controls = document.querySelector(".schema-camera");
      const sizes = [...controls.querySelectorAll("button")]
        .filter((n) => n.offsetWidth)
        .map((n) => n.offsetHeight);
      const history = controls.querySelector(".schema-history").getBoundingClientRect();
      const unfilled =
        history.top > controls.getBoundingClientRect().top + 10 &&
        history.width < controls.clientWidth / 2 &&
        ![...controls.children].some(
          (n) =>
            n !== controls.querySelector(".schema-history") &&
            Math.abs(n.getBoundingClientRect().top - history.top) < 3,
        );
      return {
        unfilled,
        overflow: Math.max(
          document.documentElement.scrollWidth - innerWidth,
          main.scrollWidth - main.clientWidth,
          controls.scrollWidth - controls.clientWidth,
        ),
        heights: [...new Set(sizes)],
      };
    });
    t.diagnostic(w + "px at 200% · " + JSON.stringify(state));
    assert.ok(state.overflow <= 1);
    assert.equal(state.unfilled, false, "history must fill its row when it wraps");
    assert.equal(state.heights.length, 1);
    assert.deepEqual((await camera()).boxes, saved.boxes);
  }
});

test("optional snap keeps the group shape, respects pins and leaves links available", async (t) => {
  const { page, b, view, settle, rect, start, camera } = await open(t, { runtime: "node" });
  const a = b("Open product fields"),
    c = b("Open category fields"),
    s = b("Open supplier fields");
  await b("Layout tools").click();
  await b("Clear selection").click();
  await s.press("Shift+Space");
  await b("Pin selection").click();
  await a.press("Shift+Space");
  await c.press("Shift+Space");
  await page.getByRole("checkbox", { name: "Snap", exact: true }).check();
  await b("Layout tools").click();
  await settle();
  const before = await Promise.all([a, c, s].map(rect));
  const move = await start(c.locator(".schema-grip"));
  await move(23, 36);
  await page.mouse.up();
  await settle();
  const after = await Promise.all([a, c, s].map(rect));
  close(after[0].x - after[1].x, before[0].x - before[1].x, "snap keeps spacing");
  close(after[2].x, before[2].x, "pinned card stays put");
  close(after[2].y, before[2].y, "pinned card does not follow the other two");
  const anchor = Object.entries((await camera()).boxes).find(([id]) => id.endsWith("/category"))[1];
  assert.equal(anchor.x % 16, 0);
  assert.equal(anchor.y % 16, 0);
  await b("Connect from product").click();
  await view.locator('article[aria-label="supplier"] .entity-head').click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await a.waitFor();
});

// These checks need a real touch *sequence*, including a finger held down,
// a drag and a cancelled pointer. Playwright's portable touch API only taps.
if (browserType.name() === "chromium") {
  for (const many of [3, 37])
    test(
      "touch and hold selects a group of " + (many === 3 ? "titles" : "miniatures") + " without opening it",
      async (t) => {
        const { page, b, cards, camera, shot, settle, rect } = await open(t, {
          width: 1024,
          height: 980,
          runtime: "node",
          many,
          touch: true,
        });
        if (many > 3) await b("Fit all").tap();
        await settle();
        const touch = await page.context().newCDPSession(page);
        const send = (type, point) =>
          touch.send("Input.dispatchTouchEvent", { type, touchPoints: point ? [point] : [] });
        const handle = (i) => cards.nth(i).locator(many === 3 ? ".schema-handle" : ".map-caption");
        const point = async (i) => {
          const r = await rect(handle(i));
          return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
        };
        const selected = () =>
          page
            .locator(".diagram article.map-selected")
            .evaluateAll((ns) => ns.map((n) => n.getAttribute("aria-label")));
        const initial = await selected();
        assert.equal(initial.length, 1);
        const first = await cards.first().getAttribute("aria-label");
        const second = await cards.nth(1).getAttribute("aria-label");
        assert.equal(initial[0], first);
        const prior = await camera();
        const hold = async (i, n) => {
          await send("touchStart", await point(i));
          await page.waitForFunction(
            (n) => document.querySelectorAll(".diagram article.map-selected").length === n,
            n,
            { timeout: 1800 },
          );
        };
        await hold(1, 2);
        await send("touchCancel");
        await settle();
        assert.deepEqual(await camera(), prior);
        assert.deepEqual(await selected(), initial);
        await hold(1, 2);
        await send("touchEnd");
        await settle();
        assert.deepEqual(await selected(), [first, second]);
        assert.equal(new URL(page.url()).searchParams.get("view"), "schema");
        assert.deepEqual((await camera()).boxes, prior.boxes);
        assert.equal(await b("Undo").isEnabled(), false, "selection is not a layout edit");
        await shot("touch-selected-" + many);
        const a = await rect(handle(0)),
          b0 = await rect(handle(1)),
          c = await rect(handle(2));
        const p = await point(1);
        if (many === 3)
          await hold(1, 1); // A pause before a drag keeps the rest of the group.
        else await send("touchStart", p);
        await send("touchMove", { x: p.x + 28, y: p.y + 24 });
        await send("touchEnd");
        await settle();
        assert.deepEqual(await selected(), [first, second]);
        close((await rect(handle(0))).x, a.x + 28, "first follows second");
        close((await rect(handle(1))).y, b0.y + 24, "second moves");
        close((await rect(handle(2))).x, c.x, "unselected card stays");
        await b("Undo").tap();
        await settle();
        assert.deepEqual((await camera()).boxes, prior.boxes);
        assert.deepEqual(await selected(), [first, second]);
        await hold(1, 1);
        await send("touchEnd");
        await settle();
        assert.deepEqual(await selected(), [first]);
        await handle(1).tap();
        if (many === 3) await b("Configure stock").waitFor();
        else await b("Open " + second + " fields").waitFor();
        assert.equal(await page.locator(".schema-linking,.schema-editing,dialog[open]").count(), 0);
      },
    );
  test("one module moves by touch or keyboard, and a pin protects it", async (t) => {
    const { page, b, cards, settle, rect, camera, shot } = await open(t, {
      many: 1,
      width: 768,
      touch: true,
    });
    const a = b("Open record0 fields");
    const touch = await page.context().newCDPSession(page);
    const send = (type, point) =>
      touch.send("Input.dispatchTouchEvent", { type, touchPoints: point ? [point] : [] });
    const start = await rect(a);
    const pt = { x: start.x + 66, y: start.y + 18 };
    const to = { x: pt.x + 11, y: pt.y + 65 };
    const saved = await camera();
    await send("touchStart", pt);
    await send("touchMove", to);
    await settle();
    await shot("single-touch");
    close((await rect(a)).y, start.y + 65, "touch movement");
    await send("touchCancel");
    await settle();
    assert.deepEqual(await camera(), saved, "touch cancellation restores the camera");
    await send("touchStart", pt);
    await send("touchMove", to);
    await send("touchEnd");
    await settle();
    close((await rect(a)).y, start.y + 65, "touch release");
    await a.press("Shift+ArrowUp");
    await settle();
    close((await rect(a)).y, start.y + 49, "keyboard follows touch");
    await b("Layout tools").click();
    await b("Pin selection").click();
    await b("Layout tools").click();
    assert.equal(await cards.first().evaluate((n) => n.classList.contains("map-pin")), true);
    const from = await rect(a),
      prior = await camera();
    const pin = { x: from.x + 40, y: from.y + 18 };
    await send("touchStart", pin);
    await send("touchMove", { x: pin.x + 6, y: pin.y + 48 });
    await send("touchEnd");
    await settle();
    await a.waitFor();
    assert.deepEqual((await camera()).boxes, prior.boxes, "the pin blocks movement");
    assert.equal(await page.locator(".schema-linking,.schema-editing,dialog[open]").count(), 0);
  });
}
