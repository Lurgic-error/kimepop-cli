// Shared gestures must change the personal diagram, never the service contract.
const test = require("node:test");
const { verifyMinimap } = require("./fixture-minimap.cjs");
const assert = require("node:assert/strict");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const gui = require("../../gui/server");

// Each page has its own context, storage and host. Keep a single browser
// process for this file so a large cross-engine run still exercises gestures.
let browser;
test.after(async () => {
  await browser?.close();
});
async function open(
  t,
  view,
  { width = 1680, height = 1100, count = 6, hasTouch = false, colorScheme = "light", design } = {},
) {
  const schema = view === "schema";
  const fixture =
    design ||
    (schema || view === "workflow"
      ? (await import("../../gui/web/design.mjs")).starter()
      : (await import("../../examples/designer/scenario.mjs")).scenario(count));
  if (!design && view === "workflow") fixture.modules[0].statuses = ["draft", "active", "archived"];
  const host = await gui({ port: 0, chooseFolder: null });
  t.after(() => host.close());
  browser ??= await browserType.launch();
  const page = await browser.newPage({
    viewport: { width, height },
    colorScheme,
    reducedMotion: "reduce",
    hasTouch,
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(5000);
  await page.addInitScript((d) => {
    if (!localStorage.getItem("kimepop.design.1"))
      localStorage.setItem("kimepop.design.1", JSON.stringify(d));
  }, fixture);
  const b = (name) => page.getByRole("button", { name, exact: true }).first();
  const viewPort = page.locator(".map-viewport");
  const cards = viewPort.locator("article");
  const title = (card) => card.locator(schema ? ".schema-handle" : ".arch-select").first();
  const grip = (card) => card.locator(".map-resize");
  const control = (card) => card.locator(schema ? ".schema-handle" : ".map-grab").first();
  const read = () => page.evaluate(() => localStorage.getItem("kimepop.design.1"));
  const camera = () =>
    page.evaluate(() =>
      JSON.parse(
        localStorage.getItem(Object.keys(localStorage).find((k) => k.startsWith("kimepop.camera.1."))),
      ),
    );
  const shot = async (key) => {
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, view + "-" + key + ".png") });
  };
  const settle = () =>
    page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    );
  const drag = async (target, dx, dy, { commit = true, steps = 5 } = {}) => {
    const r = await target.boundingBox();
    assert.ok(r, "the drag target is visible");
    await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2);
    await page.mouse.down();
    await page.mouse.move(r.x + r.width / 2 + dx, r.y + r.height / 2 + dy, { steps });
    if (commit) await page.mouse.up();
    await settle();
  };
  const moduleQuery = view === "workflow" ? "&module=product" : "";
  await page.goto("http://127.0.0.1:" + host.address().port + "/?view=" + view + moduleQuery, {
    timeout: 20000,
  });
  await cards.first().waitFor({ timeout: 20000 });
  await settle();
  const original = await read();
  const url = page.url();
  const unchanged = async (expectedURL = url) => {
    assert.equal(await read(), original, "personal placement must not dirty the design");
    assert.equal(page.url(), expectedURL);
    assert.equal(await page.locator("dialog[open], .snap-preview").count(), 0);
  };
  return { page, b, viewPort, cards, title, grip, control, read, camera, shot, settle, drag, unchanged };
}
const geometry = async (card) =>
  card.evaluate((n) => [n.offsetLeft, n.offsetTop, n.offsetWidth, n.offsetHeight]);
const closeTo = (actual, expected, hint = "") =>
  assert.ok(Math.abs(actual - expected) <= 2, hint + " expected " + expected + ", got " + actual);
async function same(card, expected) {
  const value = await geometry(card);
  expected.forEach((n, i) => closeTo(value[i], n, ["left", "top", "width", "height"][i]));
}
for (const view of ["architecture", "impact"]) {
  test(
    view +
      " · service title moves by the dragged distance, then keyboard undo, redo and reload keep the intended service",
    async (t) => {
      const { page, b, cards, title, shot, settle, drag, unchanged } = await open(t, view, {
        colorScheme: "dark",
      });
      const card = cards.first();
      const [x, y, w, h] = await geometry(card);
      const zoom = await page.locator(".map-scale").innerText();
      assert.equal(zoom, "100%");
      await drag(title(card), 68, 44, { commit: false });
      await shot("move-preview");
      assert.equal(
        await page.locator(".snap-preview").count(),
        0,
        "dragging a title should move the service",
      );
      await same(card, [x + 68, y + 44, w, h]);
      await page.mouse.up();
      await settle();
      await unchanged();
      await same(card, [x + 68, y + 44, w, h]);
      await b("Undo").press("Enter");
      await settle();
      await same(card, [x, y, w, h]);
      await b("Redo").press("Enter");
      await settle();
      await page.reload();
      await card.waitFor();
      await settle();
      await same(card, [x + 68, y + 44, w, h]);
      await unchanged();
      await title(card).click();
      await settle();
      assert.ok(
        new URL(page.url()).searchParams.has("node"),
        "ordinary title click still inspects the owner",
      );
    },
  );
}
for (const view of ["architecture", "schema"]) {
  test(
    view + " · resize both dimensions without moving any card, cancel, commit, undo and reopen",
    async (t) => {
      const { page, b, cards, grip, shot, settle, drag, unchanged } = await open(t, view);
      const card = cards.first();
      const start = await geometry(card),
        neighbour = await geometry(cards.nth(1));
      const [x, y, w, h] = start;
      const handle = grip(card);
      await shot("start");
      assert.equal(await handle.count(), 1, "a card has a resize grip");
      assert.match(await handle.getAttribute("aria-label"), /^Resize (alpha|product)$/);
      await drag(handle, 54, 36, { commit: false });
      await same(card, [x, y, w + 54, h + 36]);
      await shot("size-preview");
      await page.keyboard.press("Escape");
      await page.mouse.up();
      await settle();
      await same(card, start);
      await same(cards.nth(1), neighbour);
      await unchanged();
      await drag(handle, 54, 36);
      await same(card, [x, y, w + 54, h + 36]);
      await same(cards.nth(1), neighbour);
      await unchanged();
      await b("Layout tools").click();
      await b("Undo layout").click();
      await settle();
      await same(card, start);
      await b("Redo layout").click();
      await settle();
      await page.reload();
      await card.waitFor();
      await settle();
      await same(card, [x, y, w + 54, h + 36]);
      await unchanged();
      await shot("size-reopened");
      await handle.press("ArrowLeft");
      await handle.press("Alt+ArrowUp");
      await settle();
      await same(card, [x, y, w + 38, h + 35]);
      await unchanged();
    },
  );
}
test("architecture · a deliberate link drag or Alt + title connects two services and Escape cancels the line", async (t) => {
  const { page, b, cards, title, settle, shot, unchanged } = await open(t, "architecture");
  const card = cards.first();
  const start = await geometry(card);
  const link = b("Connect from alpha");
  assert.equal(await link.count(), 1);
  for (const useAlt of [true, false]) {
    const target = await title(cards.nth(1)).boundingBox();
    const handle = useAlt ? title(card) : link;
    const from = await handle.boundingBox();
    await page.mouse.move(from.x + 9, from.y + 9);
    if (useAlt) await page.keyboard.down("Alt");
    await page.mouse.down();
    await page.mouse.move(target.x + 10, target.y + 8, { steps: 6 });
    await page.locator(".snap-preview").waitFor();
    if (useAlt) await page.keyboard.press("Escape");
    await page.mouse.up();
    if (useAlt) await page.keyboard.up("Alt");
    if (!useAlt) {
      await page.locator("dialog[open]").waitFor();
      await shot("create-dependency");
      const text = await page.locator("dialog[open]").innerText();
      assert.match(text, /alpha/);
      assert.match(text, /beta/);
      await page.keyboard.press("Escape");
    }
    await settle();
    await unchanged();
    await same(card, start);
  }
});

test("architecture · personal positions can go past the old origin, undo with the shortcut and save a portable layout explicitly", async (t) => {
  const { page, cards, b, title, drag, read, shot, settle, unchanged } = await open(t, "architecture");
  const first = cards.first();
  const [x, y] = await geometry(first);
  const [bx, by] = await geometry(cards.nth(1));
  await drag(title(first), -78, 22);
  const [left, top] = await geometry(first);
  assert.ok(left < 0);
  await unchanged();
  await shot("negative");
  await title(first).focus();
  await page.keyboard.press("Control+z");
  await settle();
  await same(first, [x, y]);
  await page.keyboard.press("Control+Shift+z");
  await settle();
  await same(first, [left, top]);
  await unchanged();
  await b("Layout tools").click();
  await b("Save project layout").click();
  const dialog = page.getByRole("dialog", { name: "Save project layout" });
  await dialog.waitFor();
  await shot("save-shift");
  assert.match(await dialog.innerText(), /shift|offset/i);
  const before = JSON.parse(await read()).architecture.services;
  await page.keyboard.press("Escape");
  await unchanged();
  await b("Save project layout").click();
  await dialog.getByRole("button", { name: /^Save \d+ positions?$/ }).click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  const services = JSON.parse(await read()).architecture.services;
  assert.equal(services.length, before.length);
  const [a, other] = services;
  assert.ok(a.x >= 0 && a.y >= 0);
  closeTo(other.x - a.x, bx - left);
  closeTo(other.y - a.y, by - top);
  assert.deepEqual(
    services.map(({ x, y, ...s }) => s),
    before.map(({ x, y, ...s }) => s),
  );
});
test("architecture · deliberate panning over a service, fine movement, pin, and release preserve the group", async (t) => {
  const { page, b, cards, control, title, grip, drag, settle, camera, unchanged } = await open(
    t,
    "architecture",
  );
  const a = cards.first(),
    other = cards.nth(1);
  const [x, y] = await geometry(a),
    [bx, by] = await geometry(other);
  const baseline = await camera();
  await b("Pan canvas").click();
  await drag(title(a), 50, 38);
  assert.equal(await b("Pan canvas").getAttribute("aria-pressed"), "true");
  await same(a, [x, y]);
  closeTo((await camera()).left, baseline.left - 50, "pan");
  await page.keyboard.press("Escape");
  await control(a).press("Shift+Alt+ArrowRight");
  assert.equal((await geometry(a))[0], x + 1);
  await title(other).click({ modifiers: ["Shift"] });
  await drag(title(a), 26, 39);
  await same(a, [x + 27, y + 39]);
  await same(other, [bx + 26, by + 39]);
  await b("Layout tools").click();
  await b("Pin selection").click();
  assert.ok(await grip(a).isHidden());
  await drag(title(a), 15, 3);
  await same(a, [x + 27, y + 39]);
  await b("Pin selection").click();
  assert.ok(await grip(a).isVisible());
  await b("Layout tools").click();
  await title(a).focus();
  await page.keyboard.press("Escape");
  await settle();
  await drag(title(other), -26, -39);
  await same(a, [x + 27, y + 39]);
  await same(other, [bx, by]);
  await unchanged();
});
for (const view of ["architecture", "schema"]) {
  test(
    view +
      " · sizing a long card keeps its heading, last action and relationship reachable with a smaller body",
    async (t) => {
      const schema = view === "schema";
      const design = schema ? (await import("../../gui/web/design.mjs")).starter() : undefined;
      if (schema)
        design.modules[0].fields.push({
          name: "categoryId",
          type: "ref",
          arg: "category",
          array: false,
          required: true,
        });
      const { page, cards, b, grip, settle, shot, unchanged } = await open(t, view, {
        design,
        width: 1440,
        height: 990,
      });
      const first = cards.first(),
        handle = grip(first);
      const before = await geometry(first);
      await handle.click();
      const dialog = page.getByRole("dialog");
      await dialog.getByLabel("Width (px)").fill("60");
      await dialog.getByLabel("Height (px)").fill("146");
      await b("Apply size").click();
      assert.ok(await dialog.getByRole("alert").isVisible());
      await dialog.getByLabel("Width (px)").fill("294");
      assert.equal(await dialog.locator('[role="alert"]').textContent(), "");
      await shot("size-dialog");
      await b("Apply size").click();
      await settle();
      await same(first, [before[0], before[1], 294, 146]);
      assert.ok(await handle.evaluate((el) => el === document.activeElement));
      if (!schema) await b("Expand alpha").click();
      await settle();
      const content = first.locator(schema ? ".schema-fields" : ".arch-meta");
      const last = first.locator(schema ? ".schema-settings" : ".arch-row").last();
      const header = first.locator(schema ? ".entity-head" : "header");
      const initial = await header.boundingBox();
      await last.focus();
      await settle();
      await shot("size-content");
      assert.ok(await content.evaluate((el) => el.scrollTop > 0), "the smaller card scrolls independently");
      const end = await last.boundingBox(),
        after = await header.boundingBox();
      closeTo(initial.y, after.y);
      const r = await first.boundingBox();
      assert.ok(end.y >= after.y + after.height - 2 && end.y + end.height <= r.y + r.height + 1);
      const overlap = await last.evaluate((n) => {
        const r = n.getBoundingClientRect();
        const target = document.elementFromPoint(r.right - 5, r.bottom - 4);
        if (n.contains(target)) return null;
        const rect = (el) => {
          const { x, y, width, height } = el.getBoundingClientRect();
          return { x, y, width, height };
        };
        return {
          name: target?.className,
          hit: target && rect(target),
          end: rect(n),
          corner: rect(n.closest("article").querySelector(".map-resize")),
          container: rect(n.parentElement),
        };
      });
      assert.equal(
        overlap,
        null,
        "the resize corner cannot cover the last action " + JSON.stringify(overlap),
      );
      if (schema) {
        const at = await first.evaluate((n) => {
          const dot = document.querySelector(".connections [data-endpoint=tail]").getBoundingClientRect();
          const row = n.querySelector(".relation").getBoundingClientRect();
          return Math.abs(dot.top + dot.height / 2 - row.top - row.height / 2);
        });
        assert.ok(at < 2, "scrolling must keep the reference next to the visible field");
      }
      await unchanged();
      await handle.click();
      await b("Reset size").click();
      await b("Apply size").click();
      await settle();
      await same(first, [before[0], before[1], before[2]]);
      assert.equal(await first.evaluate((el) => el.style.height), "");
      await unchanged();
    },
  );
}
test("architecture · moving and resizing at overview zoom stays anchored to the pointer", async (t) => {
  const { page, viewPort, cards, b, title, grip, shot, settle, drag, unchanged } = await open(
    t,
    "architecture",
    { count: 37, width: 1440, height: 950 },
  );
  await b("Fit all").click();
  await settle();
  const first = cards.first();
  const initial = await first.boundingBox();
  const zoom = parseInt(await page.locator(".map-scale").innerText(), 10);
  assert.ok(zoom < 55, "use a miniature in this test");
  await drag(title(first), 42, 28);
  await settle();
  const moved = await first.boundingBox();
  closeTo(moved.x, initial.x + 42);
  closeTo(moved.y, initial.y + 28);
  await shot("overview-move");
  await unchanged();
  await title(first).click();
  await settle();
  await grip(first).waitFor();
  const r = await first.boundingBox(),
    v = await viewPort.boundingBox();
  assert.ok(r.x >= v.x - 2 && r.x + r.width <= v.x + v.width + 2);
  await b("Zoom out").click();
  await settle();
  const before = await first.boundingBox();
  await drag(grip(first), 36, 45);
  const sized = await first.boundingBox();
  closeTo(sized.width, before.width + 36);
  closeTo(sized.height, before.height + 45);
  closeTo(sized.x, before.x);
  closeTo(sized.y, before.y);
  await shot("overview-resize");
});

test("a single-service design starts with room to move, keeps its size in both views and protects the same draft", async (t) => {
  const design = (await import("../../gui/web/design.mjs")).starter();
  const { page, b, cards, drag, title, grip, settle, unchanged, shot } = await open(t, "architecture", {
    design,
    width: 1900,
    height: 1050,
    colorScheme: "dark",
  });
  assert.equal(await cards.count(), 1);
  const a = cards.first();
  const [x, y, w, h] = await geometry(a);
  await shot("single-first");
  assert.ok(w >= 240 && w <= 352, "one service should leave room to drag, got " + w);
  await drag(title(a), 115, 78);
  await drag(grip(a), 118, 65);
  await same(a, [x + 115, y + 78, w + 118, h + 65]);
  await shot("single-placed");
  await unchanged();
  await page.reload();
  await a.waitFor();
  await settle();
  await same(a, [x + 115, y + 78, w + 118, h + 65]);
  await b("Impact").click();
  await a.waitFor();
  await settle();
  await same(a, [x + 115, y + 78, w + 118, h + 65]);
  await b("Architecture").click();
  await a.waitFor();
  await settle();
  await same(a, [x + 115, y + 78, w + 118, h + 65]);
  await unchanged();
});
test("saving positions keeps personal card sizes out of the portable file and restores them on this browser", async (t) => {
  const { page, b, cards, grip, read, title, drag, settle } = await open(t, "architecture");
  const a = cards.first();
  const [x, y, w, h] = await geometry(a);
  const initial = JSON.parse(await read()).architecture;
  await drag(grip(a), 38, 22);
  await drag(title(a), 31, 17);
  await b("Layout tools").click();
  await b("Save project layout").click();
  const dialog = page.getByRole("dialog", { name: "Save project layout" });
  await dialog.getByRole("button", { name: /^Save \d+ positions?$/ }).click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await a.waitFor();
  await settle();
  const saved = JSON.parse(await read()).architecture;
  const portable = (data) => data.services.map(({ x, y, ...rest }) => rest);
  assert.deepEqual(portable(saved), portable(initial));
  assert.equal(saved.services[0].x, x + 31);
  assert.equal(saved.services[0].y, y + 17);
  await same(a, [x + 31, y + 17, w + 38, h + 22]);
  await page.reload();
  await a.waitFor();
  await settle();
  await same(a, [x + 31, y + 17, w + 38, h + 22]);
});
test("a new service gets a free slot when a positioned project is reopened with another owner", async (t) => {
  const { page, cards, title, drag, settle, read } = await open(t, "architecture");
  const a = cards.first();
  await drag(title(a), 48, 25);
  const placed = await geometry(a);
  const extra = (await import("../../examples/designer/scenario.mjs")).scenario(7);
  const fresh = extra.architecture.services.at(-1);
  fresh.id = crypto.randomUUID();
  const design = JSON.parse(await read());
  design.architecture.services.push(fresh);
  design.architecture.resources.push(...extra.architecture.resources.filter((r) => r.service === fresh.name));
  design.modules.push(...extra.modules.filter((m) => m.service === fresh.name));
  await page.evaluate((d) => localStorage.setItem("kimepop.design.1", JSON.stringify(d)), design);
  await page.reload();
  await a.waitFor();
  await settle();
  assert.equal(await cards.count(), 8);
  await same(a, placed);
  const siblings = await cards.evaluateAll((ns) =>
    ns.map((n) => [n.offsetLeft, n.offsetTop, n.offsetWidth, n.offsetHeight]),
  );
  const [x, y, w, h] = siblings[6];
  for (const [i, [ox, oy, ow, oh]] of siblings.entries())
    if (i !== 6) {
      assert.ok(
        x + w <= ox || ox + ow <= x || y + h <= oy || oy + oh <= y,
        "new service must not cover a positioned neighbour",
      );
    }
});
test("architecture · dragging a linked service reuses unrelated SVG routes and pointer targets and keeps visible endpoints attached", async (t) => {
  const { page, cards, grip, title, drag, settle } = await open(t, "architecture");
  const first = cards.first();
  const layer = page.locator(".arch-links");
  await layer.evaluate((n) => {
    window.mapPreviousLines = [...n.querySelectorAll("path")];
    window.mapPreviousTargets = [...n.parentElement.querySelectorAll(".arch-chip")];
    window.pathBefore = window.mapPreviousLines.map((p) => p.getAttribute("d"));
  });
  await drag(title(first), 38, 23, { commit: false });
  const check = await layer.evaluate((n) => ({
    lines: window.mapPreviousLines.length,
    contracts: window.mapPreviousTargets.length,
    replaced: window.mapPreviousLines.filter((e) => !e.isConnected).length,
    removed: window.mapPreviousTargets.filter((e) => !e.isConnected).length,
    updated: window.mapPreviousLines.filter((e, i) => e.getAttribute("d") !== window.pathBefore[i]).length,
  }));
  await page.mouse.up();
  await settle();
  t.diagnostic(JSON.stringify(check));
  assert.ok(check.lines > 1 && check.contracts > 1);
  assert.equal(check.replaced, 0);
  assert.ok(check.updated > 0);
  assert.equal(check.removed, 0);
  await page.getByLabel("Filter relationships", { exact: true }).fill("reserve");
  await settle();
  await drag(grip(first), 48, 40);
  const from = await first.boundingBox(),
    to = await cards.nth(1).boundingBox();
  const ends = await page.locator(".arch-links .kind-http").evaluate((line) =>
    [0, line.getTotalLength()].map((s) => {
      const p = line.getPointAtLength(s).matrixTransform(line.getScreenCTM());
      return [p.x, p.y];
    }),
  );
  for (const [i, r] of [from, to].entries()) {
    closeTo(ends[i][0], i ? r.x : r.x + r.width);
    assert.ok(ends[i][1] >= r.y && ends[i][1] <= r.y + r.height);
  }
});

test("architecture · a resized service follows the relationship filters and keeps its size when shown again", async (t) => {
  const { page, cards, b, grip, drag, settle, shot, unchanged } = await open(t, "architecture");
  const first = cards.first();
  await drag(grip(first), 34, 50);
  const after = await geometry(first);
  const filter = page.getByLabel("Filter relationships", { exact: true });
  await filter.fill("delivery");
  await settle();
  await shot("filtered");
  assert.ok(await first.evaluate((n) => n.hidden));
  assert.equal(await first.isVisible(), false, "a filtered service cannot intercept drag events");
  assert.equal(await page.locator(".arch-node:visible").count(), 2);
  await b("Clear filters").click();
  await settle();
  await same(first, after);
  await unchanged();
});
for (const view of ["architecture", "impact"]) {
  test(
    view +
      " · reducing a positioned map to 320 px at double text keeps a complete draggable title in the first screen",
    async (t) => {
      const { page, b, cards, title, grip, drag, settle, shot, unchanged, viewPort } = await open(t, view, {
        width: 1440,
        height: 990,
        count: 13,
        colorScheme: "dark",
      });
      const first = cards.first();
      await title(first).waitFor();
      await drag(title(first), 40, 25);
      await shot("wide");
      const initial = await geometry(first);
      await page.evaluate(() => document.documentElement.style.setProperty("font-size", "200%", "important"));
      await page.setViewportSize({ width: 320, height: 700 });
      await settle();
      await settle();
      await shot("narrow");
      const read = () =>
        viewPort.evaluate((view) => {
          const rect = view.getBoundingClientRect();
          const stage = view.closest(".architecture-stage");
          const controls = stage.querySelector(".map-bar");
          const row = Array.from(
            controls.querySelectorAll(":scope > button:not(.picker), .map-scale"),
          ).filter((b) => b.offsetWidth);
          const heights = new Set(row.filter((n) => n.tagName === "BUTTON").map((n) => n.offsetHeight));
          const y = row.map((n) => {
            const r = n.getBoundingClientRect();
            return r.top + r.height / 2;
          });
          const titles = Array.from(view.querySelectorAll(".arch-select")).filter((n) => {
            const r = n.getBoundingClientRect();
            return (
              r.width &&
              r.top >= rect.top - 1 &&
              r.right <= rect.right + 1 &&
              r.left >= rect.left - 1 &&
              r.bottom <= Math.min(innerHeight, rect.bottom) + 1
            );
          });
          return {
            top: Math.round(rect.top),
            shown: titles.length,
            root: getComputedStyle(document.documentElement).fontSize,
            rows: Math.round(Math.max(...y) - Math.min(...y)),
            heights: [...heights],
            overflow: Math.max(
              document.documentElement.scrollWidth - innerWidth,
              stage.scrollWidth - stage.clientWidth,
            ),
          };
        });
      const result = await read();
      t.diagnostic(JSON.stringify(result));
      assert.equal(result.root, "32px");
      assert.ok(result.top <= 480, "first screen should have room to start moving a card");
      assert.ok(result.shown >= 1, "need a complete draggable title");
      assert.ok(result.rows <= 1, "keep the pan and size controls on one row");
      assert.equal(result.heights.length, 1);
      assert.ok(result.overflow <= 1);
      await same(first, initial.slice(0, 2));
      await b("Fit all").click();
      await settle();
      await shot("fit-narrow");
      await page.setViewportSize({ width: 768, height: 950 });
      await page.evaluate(() => document.documentElement.style.removeProperty("font-size"));
      await settle();
      await b("Fit all").click();
      await settle();
      await shot("tablet");
      await unchanged();
    },
  );
}
test("architecture · resizing from a phone protects an unfinished size and returns focus on discard", async (t) => {
  const design = (await import("../../gui/web/design.mjs")).starter();
  const { page, cards, b, grip, settle, shot, unchanged } = await open(t, "architecture", {
    design,
    width: 320,
    height: 700,
    colorScheme: "light",
  });
  const card = cards.first();
  await page.evaluate(() => document.documentElement.style.setProperty("font-size", "200%", "important"));
  await settle();
  await shot("one-narrow");
  const before = await geometry(card);
  const handle = grip(card);
  await handle.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Resize inventory-api" });
  const field = dialog.getByLabel("Width (px)");
  await field.fill("355");
  await shot("exact-narrow");
  await field.press("Escape");
  const guard = page.getByRole("dialog", { name: /Discard changes/ });
  await guard.waitFor();
  await shot("unsaved-narrow");
  await page.keyboard.press("Escape");
  assert.equal(await field.inputValue(), "355");
  assert.equal(await dialog.evaluate((n) => n.scrollWidth - n.clientWidth), 0);
  await b("Cancel").click();
  await guard.getByRole("button", { name: "Discard changes" }).click();
  await settle();
  await same(card, before);
  await unchanged();
  assert.ok(await handle.evaluate((n) => document.activeElement === n));
});
test("architecture · keyboard help covers the active gestures and preserves the camera", async (t) => {
  const { page, b, cards, camera, unchanged, settle } = await open(t, "architecture");
  const before = await camera();
  await b("Move alpha").focus();
  await page.keyboard.press("Control+/");
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  const text = await dialog.innerText();
  assert.match(text, /Pan over a card/);
  assert.match(text, /Resize/i);
  assert.match(text, /connect/i);
  await page.keyboard.press("Escape");
  await settle();
  assert.deepEqual((await camera()).boxes, before.boxes);
  await unchanged();
});

test("a nearly horizontal resize shows the measured size and keeps the height automatic", async (t) => {
  const { page, b, cards, grip, drag, settle, shot, unchanged } = await open(t, "architecture");
  const a = cards.first();
  const [x, y, w, h] = await geometry(a);
  const handle = grip(a);
  await drag(handle, 64, 2, { commit: false });
  await shot("drag-readout");
  await same(a, [x, y, w + 64, h]);
  const feedback = page.locator(".map-dimensions-preview");
  assert.equal(await feedback.count(), 1);
  assert.equal(await feedback.textContent(), w + 64 + " × " + h + " px");
  await page.mouse.up();
  await settle();
  assert.ok(await feedback.isHidden());
  assert.equal(await a.evaluate((n) => n.style.height), "");
  await b("Expand alpha").click();
  await settle();
  assert.ok((await geometry(a))[3] > h + 30, "the card still grows with content");
  await unchanged();
});
test("a long card leaves room to scroll content at 200% text after shrinking to the minimum", async (t) => {
  const design = (await import("../../gui/web/design.mjs")).starter();
  const { page, b, cards, grip, settle, shot, unchanged } = await open(t, "architecture", {
    design,
    width: 768,
    height: 840,
  });
  const a = cards.first();
  await page.evaluate(() => document.documentElement.style.setProperty("font-size", "200%", "important"));
  await settle();
  await grip(a).press("Enter");
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Width (px)").fill("232");
  await dialog.getByLabel("Height (px)").fill("96");
  await b("Apply size").press("Enter");
  await settle();
  await b("Expand inventory-api").press("Enter");
  await settle();
  const last = a.locator(".arch-meta .arch-row").last();
  await last.focus();
  await settle();
  await shot("short-200");
  const body = a.locator(".arch-meta");
  const content = await body.evaluate((n) => ({
    height: n.clientHeight,
    scrolled: n.scrollTop,
    title: n.closest("article").querySelector("header").getBoundingClientRect().height,
  }));
  t.diagnostic(JSON.stringify(content));
  assert.ok(
    content.height >= 40 && content.scrolled > 0,
    "the last action must be reachable when header text grows",
  );
  assert.ok(
    await last.evaluate((el) => {
      const r = el.getBoundingClientRect(),
        a = el.parentElement.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.left + 12, Math.min(a.bottom, r.bottom) - 6));
    }),
  );
  await unchanged();
});
test("releasing a filter after the first move makes room for each service without moving the chosen card", async (t) => {
  const { page, b, cards, grip, title, drag, settle, shot, unchanged } = await open(t, "architecture");
  await page.getByLabel("Filter relationships", { exact: true }).fill("delivery");
  await settle();
  const active = cards.nth(3);
  assert.ok(await active.isVisible());
  await drag(title(active), 46, 18);
  await drag(grip(active), 36, 30);
  await settle();
  const placed = await geometry(active);
  await b("Clear filters").click();
  await settle();
  await shot("filter-return");
  await same(active, placed);
  const all = await cards.evaluateAll((ns) =>
    ns.map((n) => [n.offsetLeft, n.offsetTop, n.offsetWidth, n.offsetHeight]),
  );
  const [x, y, w, h] = placed;
  for (const [i, [left, top, width, height]] of all.entries()) {
    if (i === 3) continue;
    assert.ok(
      x + w <= left || left + width <= x || y + h <= top || top + height <= y,
      "a returning service covered the moved card " + i,
    );
  }
  await unchanged();
});
test("distribution respects the live height of resized cards and Undo preserves the size", async (t) => {
  const { page, b, cards, title, drag, grip, settle, shot, unchanged } = await open(t, "architecture");
  const a = cards.first(),
    c = cards.nth(1);
  await drag(grip(a), 19, 92);
  const resized = await geometry(a);
  await title(c).click({ modifiers: ["Shift"] });
  await settle();
  assert.equal(await page.locator(".arch-node.map-selected").count(), 2);
  await b("Layout tools").click();
  await b("Align left").click();
  await b("Distribute").click();
  await settle();
  await shot("distribute");
  const first = await geometry(a),
    second = await geometry(c);
  assert.equal(first[0], second[0]);
  assert.equal(first[1] + first[3] + 36, second[1]);
  await b("Undo layout").click();
  await settle();
  await same(a, resized);
  await unchanged();
});
for (const view of ["architecture", "impact"]) {
  test(
    view + " · on a tablet all zoom, pan and layout actions share one row at ordinary density",
    async (t) => {
      const { page, settle, shot } = await open(t, view, { width: 1440, height: 920 });
      for (const width of [1440, 1366, 1240, 1120, 1040, 981, 868, 812, 768, 720, 620, 540, 432, 375, 320]) {
        await page.setViewportSize({ width, height: 920 });
        await settle();
        if ([768, 1120, 1366, 1440, 320].includes(width)) await shot("row-" + width);
        const positions = await page.locator(".map-bar").evaluate((bar) =>
          [...bar.querySelectorAll(":scope > button:not(.picker),.map-scale")]
            .filter((n) => n.offsetWidth)
            .map((el) => {
              const r = el.getBoundingClientRect();
              return r.y + r.height / 2;
            }),
        );
        const diff = Math.max(...positions) - Math.min(...positions);
        t.diagnostic(width + " px control offset " + diff);
        assert.ok(diff <= 1, "layout tools wrapped on their own at " + width);
      }
    },
  );
}
test("a selected card can be placed or resized without dragging, with exact values and a single reversible step", async (t) => {
  const { page, b, cards, grip, settle, shot, unchanged } = await open(t, "architecture");
  const a = cards.first();
  const start = await geometry(a);
  await b("Move alpha").click();
  await b("Layout tools").click();
  const control = b("Position and size");
  assert.ok(await control.isEnabled({ timeout: 1500 }));
  await control.press("Enter");
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("X (px)").fill("-50");
  await dialog.getByLabel("Y (px)").fill("197");
  await dialog.getByLabel("Width (px)").fill("356");
  await dialog.getByLabel("Height (px)").fill("242");
  await shot("place-precise");
  await b("Apply changes").click();
  await settle();
  await same(a, [-50, 197, 356, 242]);
  await unchanged();
  assert.ok(await control.evaluate((n) => document.activeElement === n));
  await b("Undo layout").click();
  await settle();
  await same(a, start);
  await b("Pin selection").click();
  await settle();
  assert.ok(await control.isDisabled());
});

test("a selected service stays reachable after narrowing a large desktop layout, including on Impact", async (t) => {
  const { page, b, cards, grip, title, viewPort, drag, settle, shot, read } = await open(t, "impact", {
    width: 1440,
    height: 920,
    count: 6,
  });
  const beta = cards.nth(1);
  await drag(grip(cards.first()), 68, 27);
  await title(beta).click();
  await page.locator(".arch-node.current").waitFor();
  await settle();
  const url = page.url(),
    before = await read();
  const restore = async () => {
    await page.reload();
    await page.locator(".arch-node.current").waitFor();
    await settle();
  };
  const original = await geometry(beta);
  await restore();
  await page.setViewportSize({ width: 768, height: 900 });
  await settle();
  await page.setViewportSize({ width: 320, height: 700 });
  await page.evaluate(() => document.documentElement.style.setProperty("font-size", "200%", "important"));
  await settle();
  await settle();
  const check = async () => {
    const r = await title(beta).boundingBox(),
      rect = await viewPort.boundingBox();
    t.diagnostic(JSON.stringify({ r, rect }));
    assert.ok(
      r.x >= rect.x - 1 && r.x + r.width <= rect.x + rect.width + 1,
      "selected title cannot be off to the side",
    );
    assert.ok(
      r.y >= rect.y - 1 && r.y + r.height <= Math.min(700, rect.y + rect.height) + 1,
      "selected title is in view",
    );
    assert.equal(await read(), before);
    assert.equal(page.url(), url);
    await same(beta, original.slice(0, 3));
  };
  await shot("focus-after-shrink");
  await check();
  await restore();
  await check();
});
test(
  "a service can be moved and resized by touch, with native vertical scrolling inside a short card",
  { skip: browserType.name() !== "chromium" },
  async (t) => {
    const design = (await import("../../gui/web/design.mjs")).starter();
    const { page, cards, title, grip, b, settle, shot, unchanged } = await open(t, "architecture", {
      design,
      width: 420,
      height: 890,
      hasTouch: true,
    });
    const a = cards.first();
    const session = await page.context().newCDPSession(page);
    const send = (type, point) =>
      session.send("Input.dispatchTouchEvent", { type, touchPoints: point ? [point] : [] });
    const swipe = async (el, dx, dy, commit = true) => {
      const r = await el.boundingBox(),
        x = Math.round(r.x + r.width / 2),
        y = Math.round(r.y + r.height / 2);
      assert.ok(x > 0 && x < 420 && y > 0 && y < 890);
      await send("touchStart", { x, y });
      for (let i = 1; i <= 4; i++)
        await send("touchMove", { x: Math.round(x + (dx * i) / 4), y: Math.round(y + (dy * i) / 4) });
      await send(commit ? "touchEnd" : "touchCancel");
      await settle();
    };
    const start = await geometry(a);
    await swipe(title(a), -16, 48, false);
    await same(a, start);
    await swipe(title(a), -16, 48);
    const moved = [start[0] - 16, start[1] + 48, start[2], start[3]];
    await same(a, moved);
    await swipe(grip(a), 32, 25, false);
    await same(a, moved);
    await swipe(grip(a), 32, 25);
    const placed = [moved[0], moved[1], start[2] + 32, start[3] + 25];
    await same(a, placed);
    await b("Expand inventory-api").tap();
    const body = a.locator(".arch-meta");
    await swipe(body, 0, -45);
    await shot("touch-scrolled");
    await same(a, placed);
    assert.ok(await body.evaluate((n) => n.scrollTop > 0));
    await unchanged();
  },
);

test("Fit all keeps every service heading on the canvas and reachable with 37, 100 and 122 services", async (t) => {
  for (const count of [37, 100, 122]) {
    const { page, b, cards, viewPort, title, drag, shot, settle, unchanged } = await open(t, "architecture", {
      count,
      width: 1440,
      height: 990,
      colorScheme: count === 100 ? "dark" : "light",
    });
    const check = async () => {
      await b("Fit all").click();
      await settle();
      const data = await viewPort.evaluate((v) => {
        const vr = v.getBoundingClientRect(),
          headers = [...v.querySelectorAll(".arch-select")];
        const stats = { count: headers.length, shown: 0, hit: 0, singleRow: 0, full: 0 };
        for (const h of headers) {
          const r = h.getBoundingClientRect(),
            s = h.querySelector("span");
          if (r.y >= vr.y - 1 && r.x >= vr.x - 1 && r.right <= vr.right + 1 && r.bottom <= vr.bottom + 1)
            stats.shown++;
          if (h.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))) stats.hit++;
          if (s.offsetHeight <= parseFloat(getComputedStyle(h).lineHeight) + 1) stats.singleRow++;
          if (s.scrollWidth <= s.clientWidth + 1) stats.full++;
        }
        return { ...stats, zoom: v.closest(".arch-main").querySelector(".map-scale").textContent };
      });
      t.diagnostic(JSON.stringify(data));
      await shot("all-" + count);
      assert.ok(data.count >= count);
      assert.equal(data.shown, data.count, "show the first and last services together");
      assert.equal(data.hit, data.count, "commands and wires cannot intercept title drags");
      assert.equal(data.singleRow, data.count, "overview labels must never stack vertically");
      assert.equal(data.full, data.count, "the service number at the end of a short label should be visible");
      return data.zoom;
    };
    const zoom = await check();
    assert.equal(await check(), zoom);
    const before = await cards.first().boundingBox();
    await drag(title(cards.first()), 38, 29);
    const moved = await cards.first().boundingBox();
    closeTo(moved.x, before.x + 38);
    closeTo(moved.y, before.y + 29);
    await unchanged();
  }
});
test("compact cards reduces service details, preserves expansion and restores the previous height", async (t) => {
  const { page, b, cards, settle, unchanged } = await open(t, "architecture");
  const a = cards.first();
  const before = await geometry(a);
  await b("Layout tools").click();
  await b("Compact cards").click();
  await settle();
  assert.ok((await geometry(a))[3] < before[3]);
  await b("Expand alpha").click();
  assert.ok(await a.locator(".arch-row").first().isVisible());
  await b("Expand alpha").click();
  await b("Compact cards").click();
  await settle();
  await same(a, before);
  await unchanged();
});

for (const view of ["architecture", "impact", "schema"]) {
  test(
    view + " · full screen gives the canvas the remaining space and returns to its controls",
    async (t) => {
      const { page, b, viewPort, shot, settle, unchanged } = await open(t, view, {
        width: 1440,
        height: 960,
        count: 6,
      });
      const tools = b("Layout tools");
      const menu = page.locator("#top").getByRole("button").first();
      assert.ok(await menu.isVisible());
      await tools.click();
      await b("Full screen").press("Enter");
      assert.equal(await tools.getAttribute("aria-expanded"), "false");
      await settle();
      assert.equal(await menu.count(), 0, "screen reader users must not be offered covered shell actions");
      if (view === "schema") assert.equal(await page.getByRole("region", { name: "CLI preview" }).count(), 0);
      const result = await viewPort.evaluate((v) => {
        const { x, y, width, height, bottom } = v.getBoundingClientRect();
        const root = v.closest(".map-full");
        return {
          x,
          y,
          width,
          height,
          bottom,
          rootHeight: root.offsetHeight,
          ownsPoint: v.contains(
            document.elementFromPoint(innerWidth / 2, Math.max(y + 10, innerHeight - 150)),
          ),
        };
      });
      t.diagnostic(JSON.stringify(result));
      await shot("focus-mode");
      assert.ok(
        result.height > 720 && result.bottom >= 840 && result.width >= 1436 && result.ownsPoint,
        "full screen must fill the available space with the diagram",
      );
      await viewPort.focus();
      await page.keyboard.press("Escape");
      assert.equal(await page.locator(".map-full").count(), 0);
      assert.ok(await menu.isVisible());
      if (view === "schema") assert.equal(await page.getByRole("region", { name: "CLI preview" }).count(), 1);
      assert.ok(
        await tools.evaluate((el) => el === document.activeElement),
        "focus must return to the visible launcher",
      );
      await tools.press("Enter");
      await b("Full screen").click();
      assert.equal(await tools.getAttribute("aria-expanded"), "false");
      await b("Exit full screen").click();
      assert.equal(await page.locator(".map-full").count(), 0);
      assert.ok(await tools.evaluate((el) => el === document.activeElement));
      await unchanged();
    },
  );
}

test("architecture · full screen keeps Tab inside the visible tools and cards until exit", async (t) => {
  const { page, b, settle } = await open(t, "architecture");
  await b("Layout tools").click();
  await b("Full screen").click();
  assert.equal(await b("Layout tools").getAttribute("aria-expanded"), "false");
  const stage = page.locator(".map-full");
  const end = async (last) =>
    stage.evaluate((root, last) => {
      const controls = [...root.querySelectorAll("input,button,[tabindex],a[href]")].filter(
        (el) => el.tabIndex >= 0 && !el.disabled && el.getClientRects().length,
      );
      controls.at(last ? -1 : 0).focus();
    }, last);
  for (const last of [false, true]) {
    await end(last);
    await page.keyboard.press(last ? "Tab" : "Shift+Tab");
    await settle();
    assert.ok(
      await stage.evaluate((el) => el.contains(document.activeElement)),
      "Tab reached an obscured control",
    );
  }
  await page.keyboard.press("Escape");
  assert.equal(await stage.count(), 0);
});

test("architecture · full screen fits dense cards and has a reachable exit on a 320px screen", async (t) => {
  const { page, b, viewPort, settle, shot, unchanged } = await open(t, "architecture", {
    width: 1440,
    height: 960,
    count: 100,
    colorScheme: "dark",
  });
  await b("Layout tools").click();
  await b("Full screen").click();
  assert.equal(await b("Layout tools").getAttribute("aria-expanded"), "false");
  const read = () =>
    viewPort.evaluate((v) => {
      const r = v.getBoundingClientRect(),
        s = v.closest(".map-full");
      const exit = s.querySelector('[aria-label="Exit full screen"]');
      const e = exit.getBoundingClientRect();
      const titles = [...v.querySelectorAll(".arch-select")].map((n) => n.getBoundingClientRect());
      return {
        leftover: Math.round(innerHeight - r.bottom),
        excess: s.scrollWidth - s.clientWidth,
        exit: exit.contains(document.elementFromPoint(e.x + e.width / 2, e.y + e.height / 2)),
        total: titles.length,
        visible: titles.filter(
          (t) => t.x >= r.x - 1 && t.y >= r.y - 1 && t.bottom <= r.bottom + 1 && t.right <= r.right + 1,
        ).length,
      };
    });
  await b("Fit all").click();
  await settle();
  await shot("focus-dense");
  const wide = await read();
  await page.evaluate(() => document.documentElement.style.setProperty("font-size", "200%", "important"));
  await page.setViewportSize({ width: 320, height: 700 });
  await settle();
  await settle();
  await shot("focus-narrow");
  const narrow = await read();
  t.diagnostic(JSON.stringify({ wide, narrow }));
  for (const row of [wide, narrow]) {
    assert.ok(Math.abs(row.leftover) <= 1 && row.excess <= 1);
    assert.ok(row.exit);
  }
  assert.equal(wide.total, wide.visible);
  assert.ok(narrow.visible > 0, "shrinking a desktop overview should never present a blank diagram");
  await b("Exit full screen").click();
  await unchanged();
});

test("architecture · a centered overview at desktop width stays in reach when narrowing without a selection", async (t) => {
  const { page, b, viewPort, cards, settle, shot, unchanged } = await open(t, "architecture", {
    width: 2560,
    height: 1200,
    count: 100,
  });
  await b("Fit all").click();
  await settle();
  const before = await geometry(cards.first());
  const zoom = await page.locator(".map-scale").textContent();
  await page.setViewportSize({ width: 320, height: 700 });
  await settle();
  await settle();
  await shot("overview-after-shrink");
  const visible = await viewPort.evaluate((v) => {
    const area = v.getBoundingClientRect();
    return [...v.querySelectorAll(".arch-select")].filter((el) => {
      const r = el.getBoundingClientRect();
      return (
        r.top >= area.top - 1 &&
        r.right <= area.right + 1 &&
        r.left >= area.left - 1 &&
        r.bottom <= Math.min(innerHeight, area.bottom) + 1
      );
    }).length;
  });
  t.diagnostic(JSON.stringify({ zoom, visible }));
  assert.ok(visible > 0, "narrowing the window hid every service");
  const inset = (await cards.first().boundingBox()).x - (await viewPort.boundingBox()).x;
  assert.ok(inset >= 0 && inset <= 24, "the original desktop margin must give way to adjacent services");
  assert.equal(await page.locator(".map-scale").textContent(), zoom);
  await same(cards.first(), before);
  await unchanged();
});

test("size dialog keeps the field error associated until that dimension changes, with reachable actions", async (t) => {
  const design = (await import("../../gui/web/design.mjs")).starter();
  const { b, page, grip, cards, settle, shot, unchanged } = await open(t, "architecture", {
    width: 1440,
    height: 900,
    colorScheme: "dark",
    design,
  });
  const input = page.getByLabel("Width (px)", { exact: true });
  const height = page.getByLabel("Height (px)", { exact: true });
  const dialog = page.getByRole("dialog");
  const handle = grip(cards.first());
  await handle.click();
  await settle();
  await shot("dialog-wide");
  const inspect = () =>
    dialog.evaluate((d) => {
      const controls = [...d.querySelectorAll("input,footer button")],
        sizes = controls.map((el) => el.getBoundingClientRect());
      const { borderRadius, paddingInlineStart, borderStyle } = getComputedStyle(controls[0]);
      return {
        borderRadius,
        paddingInlineStart,
        borderStyle,
        widths: sizes.map((r) => r.width),
        heights: sizes.map((r) => r.height),
        ys: sizes.map((r) => r.y),
        excess: d.scrollWidth - d.clientWidth,
        overflow: d.scrollHeight - d.clientHeight,
      };
    });
  const wide = await inspect();
  await page.setViewportSize({ width: 320, height: 700 });
  await page.evaluate(() => document.documentElement.style.setProperty("font-size", "200%", "important"));
  await settle();
  await shot("dialog-phone");
  const phone = await inspect();
  await input.fill("0");
  await b("Apply size").press("Enter");
  await settle();
  await shot("dialog-error");
  const alert = dialog.locator('[role="alert"]');
  t.diagnostic(JSON.stringify({ wide, phone }));
  assert.ok(await input.evaluate((el) => el === document.activeElement));
  assert.ok(
    await input.evaluate(
      (el) =>
        !!el.getAttribute("aria-describedby") &&
        document.getElementById(el.getAttribute("aria-describedby"))?.textContent.includes("Width"),
    ),
  );
  assert.ok(
    await alert.evaluate((el) => {
      const r = el.getBoundingClientRect(),
        d = el.closest("dialog").getBoundingClientRect();
      return r.top >= d.top && r.bottom <= d.bottom;
    }),
  );
  await height.fill("222");
  assert.ok(await alert.isVisible());
  await input.fill("336");
  assert.equal(await alert.textContent(), "");
  await b("Apply size").press("Enter");
  await settle();
  await unchanged();
  assert.equal(new Set(wide.ys.slice(2)).size, 1);
  assert.equal(new Set(wide.heights).size, 1);
  assert.ok(Math.max(...wide.widths.slice(2)) - Math.min(...wide.widths.slice(2)) < 1);
  for (const s of [wide, phone]) {
    assert.ok(Math.max(...s.heights) - Math.min(...s.heights) < 0.1);
    assert.equal(s.borderStyle, "solid");
    assert.ok(parseFloat(s.borderRadius) >= 4);
    assert.ok(parseFloat(s.paddingInlineStart) >= 8);
    assert.ok(s.excess < 2 && s.overflow < 2);
  }
});

test("architecture · dragging through a dense overview only redraws routes incident to moved services", async (t) => {
  const { scenario } = await import("../../examples/designer/scenario.mjs");
  const design = scenario(40),
    a = design.architecture,
    basis = a.relations[0];
  const linked = a.services.slice(1);
  a.relations = linked.flatMap(({ id: from }, i) =>
    Array.from({ length: 15 }, (_, j) => ({
      ...basis,
      id: "00000000-0000-4000-8000-" + String(50000 + i * 15 + j).padStart(12, "0"),
      from,
      to: linked[(i + j + 1) % linked.length].id,
      contract: "policy-" + i + "-" + j,
      resource: "",
      field: "",
    })),
  );
  const { page, b, settle, drag, unchanged } = await open(t, "architecture", {
    width: 1440,
    height: 990,
    design,
  });
  const paths = page.locator(".arch-links path");
  await b("Fit all").click();
  await settle();
  // Complete the conversion from automatic grid positions to free placement.
  await drag(b("Select alpha"), 11, 11);
  assert.ok((await paths.count()) >= 8);
  const before = await paths.evaluateAll((all) => {
    const state = (window.drawing = { reads: 0, writes: 0 });
    return all.map((p) => {
      const get = p.getAttribute.bind(p),
        set = p.setAttribute.bind(p);
      p.getAttribute = (key) => {
        if (key === "d") state.reads++;
        return get(key);
      };
      p.setAttribute = (key, value) => {
        if (key === "d") state.writes++;
        return set(key, value);
      };
      return get("d");
    });
  });
  await drag(b("Select alpha"), 34, 32);
  const isolated = await page.evaluate(() => window.drawing);
  t.diagnostic(JSON.stringify({ segments: before.length, isolated }));
  assert.equal(isolated.writes, 0);
  assert.equal(
    isolated.reads,
    0,
    "holding an isolated card should not reread SVG data for hundreds of routes",
  );
  const get = () => paths.evaluateAll((all) => all.map((p) => p.getAttribute("d")));
  assert.deepEqual(await get(), before);
  await drag(b("Select beta"), 25, 19);
  const changed = await get();
  assert.equal(changed.length, before.length);
  assert.ok(
    changed.some((v, i) => before[i] !== v),
    "linked service movement must change the live path",
  );
  await b("Undo").click();
  await settle();
  assert.deepEqual(await get(), before);
  await b("Redo").click();
  await settle();
  assert.deepEqual(await get(), changed);
  await page.reload();
  await b("Select beta").waitFor();
  await settle();
  assert.deepEqual(await get(), changed, "full redraw after reload must exactly match the live drag");
  await page.getByLabel("Filter relationships", { exact: true }).fill("policy-0-0");
  await settle();
  assert.equal(await paths.count(), 2);
  await b("Clear filters").click();
  await settle();
  assert.deepEqual(await get(), changed);
  await unchanged();
});
// The personal canvas can contain overlaps. Keep shortcuts on the exposed
// portions of the route and unedited neighbours usable as text reflows.
for (const view of ["architecture", "impact"]) {
  test(
    view +
      " · a resized service leaves contract targets outside cards and neighbouring corners reachable at 200% text",
    async (t) => {
      const design = (await import("../../examples/designer/scenario.mjs")).scenario(6);
      design.runtime = "node";
      const { page, cards, grip, control, settle, unchanged, shot, b } = await open(t, view, {
        design,
        width: 1440,
        height: 960,
      });
      const first = cards.first();
      await control(first).press("Shift+ArrowRight");
      await grip(first).press("ArrowRight");
      await grip(first).press("Enter");
      await page.getByLabel("Width (px)", { exact: true }).fill("316");
      await page.getByLabel("Height (px)", { exact: true }).fill("215");
      await b("Apply size").click();
      await settle();
      const check = async (name) => {
        await shot(name);
        const results = await page.locator(".arch-board").evaluate((board) => {
          const rect = (n) => n.getBoundingClientRect();
          const boxes = Array.from(board.querySelectorAll("article:not([hidden])"));
          const chips = Array.from(board.querySelectorAll(".arch-chip")).filter((n) => n.offsetWidth);
          const overlaps = (a, b) =>
            a.right > b.left + 0.25 &&
            a.left < b.right - 0.25 &&
            a.bottom > b.top + 0.25 &&
            a.top < b.bottom - 0.25;
          const collision = [];
          for (const [i, n] of chips.entries()) {
            const r = rect(n);
            for (const m of boxes.concat(chips.slice(0, i)))
              if (overlaps(r, rect(m)))
                collision.push([n.getAttribute("aria-label"), m.getAttribute("aria-label")]);
          }
          const a = boxes[3],
            corner = a.querySelector(".map-resize");
          const covered = boxes
            .slice(4)
            .filter((other) => overlaps(rect(other), rect(corner)))
            .map((m) => m.getAttribute("aria-label"));
          return { chips: chips.length, collision, covered };
        });
        t.diagnostic(JSON.stringify({ name, ...results }));
        return results;
      };
      const regular = await check("contract-targets");
      const positions = await cards.evaluateAll((ns) => ns.map((n) => [n.offsetLeft, n.offsetTop]));
      await page.setViewportSize({ width: 320, height: 740 });
      await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
      await settle();
      await settle();
      const zoomed = await check("contract-targets-zoomed");
      assert.ok(regular.chips >= 2, "keep shortcuts on routes with room");
      assert.equal(
        regular.collision.length + zoomed.collision.length,
        0,
        "a shortcut cannot sit behind a card",
      );
      assert.deepEqual(zoomed.covered, [], "reflow alone cannot cover the next resize handle");
      const meta = cards.nth(3).locator(".arch-meta");
      assert.equal(
        await meta.evaluate((el) => el.scrollHeight > el.clientHeight),
        true,
        "the enlarged summary scrolls",
      );
      assert.equal(
        await meta.getAttribute("tabindex"),
        "0",
        "scroll the service information with a keyboard",
      );
      await meta.focus();
      await meta.press("End");
      await page.waitForFunction(
        () => document.activeElement?.matches(".arch-meta") && document.activeElement.scrollTop > 0,
      );
      await shot("contract-accessible");
      assert.deepEqual(
        await cards.evaluateAll((ns) => ns.map((n) => [n.offsetLeft, n.offsetTop])),
        positions,
      );
      await unchanged();
    },
  );
}
for (const view of ["architecture", "impact", "schema"]) {
  test(
    view + " · separate only overlapping cards, preview exact positions, cancel or apply and undo",
    async (t) => {
      const { page, cards, b, grip, control, settle, unchanged, shot } = await open(t, view, {
        width: 1920,
        height: 1200,
      });
      const read = () =>
        cards.evaluateAll((ns) => ns.map((n) => [n.offsetLeft, n.offsetTop, n.offsetWidth, n.offsetHeight]));
      const collisions = (rows) =>
        rows.flatMap(([x, y, w, h], i) =>
          rows
            .slice(i + 1)
            .flatMap(([a, c, d, e], j) =>
              x + w > a && a + d > x && y + h > c && c + e > y ? [[i, i + j + 1]] : [],
            ),
        );
      const first = cards.first();
      await control(first).press("Shift+ArrowRight");
      await settle();
      const original = await read();
      assert.deepEqual(collisions(original), []);
      const [x, y, w, h] = original[0];
      const neighbour = original.findIndex(([a, c]) => a > x && Math.abs(y - c) < h);
      assert.ok(neighbour > 0);
      await grip(first).press("Enter");
      await page.getByLabel("Width (px)", { exact: true }).fill(String(original[neighbour][0] - x + 24));
      await b("Apply size").click();
      await settle();
      const grown = await read();
      assert.ok(grown[0][2] > w);
      assert.deepEqual(collisions(grown), [[0, neighbour]]);
      await b("Layout tools").click();
      // Keep other cards stable when resolving a collision in a custom layout.
      const separate = b("Separate overlaps");
      assert.equal(await separate.count(), 1, "expose a local alternative to auto-arranging every card");
      const modal = page.getByRole("dialog", { name: "Preview layout", exact: true });
      const preview = () =>
        modal
          .locator("rect[data-card]")
          .evaluateAll((rects) =>
            rects.map((n) => ["x", "y", "width", "height"].map((k) => Math.round(Number(n.getAttribute(k))))),
          );
      await separate.click();
      const positions = await preview();
      assert.deepEqual(collisions(positions), []);
      assert.deepEqual(await read(), grown);
      assert.notDeepEqual(positions[neighbour], grown[neighbour]);
      assert.deepEqual(
        positions.filter((_, i) => i !== neighbour),
        grown.filter((_, i) => i !== neighbour),
      );
      assert.match(await modal.getByRole("status").innerText(), /1 of .*cards will move/);
      await shot("separate-preview");
      await b("Current").click();
      assert.deepEqual(await preview(), grown);
      await page.keyboard.press("Escape");
      await settle();
      assert.equal(await separate.evaluate((n) => document.activeElement === n), true);
      assert.deepEqual(await read(), grown);
      await separate.press("Enter");
      await b("Apply layout").click();
      await settle();
      assert.deepEqual(await read(), positions);
      await shot("separated");
      await b("Undo layout").click();
      await settle();
      assert.deepEqual(await read(), grown);
      await b("Redo layout").click();
      await settle();
      assert.deepEqual(await read(), positions);
      await unchanged();
      await page.reload();
      await cards.first().waitFor();
      await settle();
      assert.deepEqual(await read(), positions);
      await unchanged();
    },
  );
}
test("architecture · two overlapping pins remain in place with a named recovery suggestion", async (t) => {
  const { cards, b, title, grip, control, settle, page, shot, unchanged } = await open(t, "architecture", {
    width: 1840,
    height: 1200,
  });
  const a = cards.first(),
    other = cards.nth(1);
  await control(a).press("Shift+ArrowRight");
  await grip(a).press("Enter");
  await page.getByLabel("Width (px)", { exact: true }).fill("430");
  await b("Apply size").click();
  await title(other).press("Shift+Space");
  await b("Layout tools").click();
  await b("Pin selection").click();
  await settle();
  const before = await Promise.all([geometry(a), geometry(other)]);
  assert.ok(before[0][0] + before[0][2] > before[1][0]);
  assert.equal(await b("Separate overlaps").count(), 1);
  await b("Separate overlaps").click();
  const modal = page.locator(".map-plan-dialog");
  assert.match(await modal.innerText(), /alpha.*beta/i);
  assert.match(await modal.innerText(), /unpin/i);
  assert.equal(await b("Apply layout").isDisabled(), true);
  await shot("pinned-overlap");
  await page.keyboard.press("Escape");
  assert.deepEqual(await Promise.all([geometry(a), geometry(other)]), before);
  await unchanged();
});
test("architecture · names the displaced service, marks it on the preview and keeps actions reachable at 320px", async (t) => {
  const { cards, b, title, settle, page, shot, unchanged } = await open(t, "architecture", {
    width: 1440,
    height: 960,
  });
  await title(cards.first()).press("Shift+ArrowRight");
  const a = cards.first();
  await a.locator(".map-resize").press("Enter");
  await page.getByLabel("Width (px)", { exact: true }).fill("380");
  await b("Apply size").click();
  await settle();
  await b("Layout tools").click();
  await b("Separate overlaps").click();
  const d = page.locator(".map-plan-dialog");
  const name = await cards.nth(1).getAttribute("aria-label");
  await page.setViewportSize({ width: 320, height: 640 });
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await settle();
  await shot("separate-narrow");
  const audit = async () =>
    d.evaluate((el) => {
      const inner = el.querySelector(".body"),
        buttons = (s) => Array.from(el.querySelectorAll(s));
      return {
        overflow: Math.max(
          el.scrollWidth - el.clientWidth,
          inner.scrollWidth - inner.clientWidth,
          ...buttons("button").map((n) => n.scrollWidth - n.clientWidth),
        ),
        heights: [...new Set(buttons("footer button").map((n) => n.offsetHeight))],
        paired: [...new Set(buttons(".views button").map((n) => n.offsetHeight))],
        focused: document.activeElement?.textContent,
        status: el.querySelector("[role=status]").innerText,
        moved: buttons("rect.displaced").map((n) => n.textContent),
      };
    });
  const reading = await audit();
  t.diagnostic(JSON.stringify(reading));
  assert.ok(reading.overflow <= 1);
  assert.equal(reading.heights.length, 1);
  assert.equal(reading.paired.length, 1);
  assert.ok(reading.status.includes(name), "identify the service in the proposal");
  assert.deepEqual(reading.moved, [name]);
  await d.locator("summary").click();
  await settle();
  assert.ok((await audit()).overflow <= 1);
  await d.locator("footer .primary").focus();
  await settle();
  await shot("separate-narrow-apply");
  await page.keyboard.press("Enter");
  await settle();
  await unchanged();
});
test("architecture · the canvas fills the usable area alongside the contract list", async (t) => {
  const { page, viewPort, shot, settle, b } = await open(t, "architecture", { width: 1440, height: 960 });
  const gap = () =>
    viewPort.evaluate((v) =>
      Math.round(v.closest(".arch-main").getBoundingClientRect().bottom - v.getBoundingClientRect().bottom),
    );
  await settle();
  await shot("fill");
  t.diagnostic("unused height " + (await gap()) + " px");
  assert.ok(Math.abs(await gap()) <= 1);
  await b("Fit all").click();
  await settle();
  assert.ok(Math.abs(await gap()) <= 1);
  await b("Layout tools").click();
  await settle();
  assert.ok(Math.abs(await gap()) <= 1);
  await page.setViewportSize({ width: 768, height: 900 });
  await settle();
  assert.ok(Math.abs(await gap()) <= 1);
});

for (const view of ["architecture", "impact", "schema"]) {
  test(view + " · resize selection together, preserve a pin and undo in one step", async (t) => {
    const { page, cards, b, control, shot, settle, unchanged } = await open(t, view);
    await b("Layout tools").click();
    if (await b("Clear selection").isEnabled()) await b("Clear selection").click();
    const first = cards.nth(0),
      second = cards.nth(1),
      fixed = cards.nth(2);
    await control(fixed).press("Shift+Space");
    await b("Pin selection").click();
    await control(first).press("Shift+Space");
    await control(second).press("Shift+Space");
    await settle();
    const get = () => Promise.all([first, second, fixed].map(geometry));
    const before = await get();
    const button = b("Resize selection");
    assert.equal(await button.count(), 1, "keep a single size command for the selected group");
    await button.press("Enter");
    const d = page.getByRole("dialog", { name: "Resize selection" });
    const apply = b("Resize 2 cards");
    assert.ok(await apply.isDisabled(), "no edit yet");
    assert.match(await d.innerText(), /1 pinned/);
    await d.locator("summary").press("Enter");
    for (const item of [first, second, fixed])
      assert.ok((await d.innerText()).includes(await item.getAttribute("aria-label")));
    const width = d.getByLabel("Width (px)"),
      height = d.getByLabel("Height (px)");
    assert.equal(await width.inputValue(), "");
    assert.equal(await height.inputValue(), "");
    await width.fill("336");
    await height.fill("-8");
    await apply.click();
    assert.equal(await height.getAttribute("aria-invalid"), "true");
    await height.fill("202");
    assert.equal(await height.getAttribute("aria-invalid"), null);
    await shot("group-size");
    await apply.click();
    await settle();
    assert.ok(await button.evaluate((n) => document.activeElement === n));
    const expected = before.map(([x, y, w, h], i) => (i === 2 ? [x, y, w, h] : [x, y, 336, 202]));
    assert.deepEqual(await get(), expected);
    await unchanged();
    await b("Undo layout").click();
    await settle();
    assert.deepEqual(await get(), before);
    await b("Redo layout").click();
    await settle();
    assert.deepEqual(await get(), expected);
    await button.click();
    await height.fill("212");
    await apply.click();
    await settle();
    assert.deepEqual(
      await get(),
      expected.map(([x, y, w, h], i) => [x, y, w, i === 2 ? h : 212]),
    );
    await b("Undo layout").click();
    await settle();
    assert.deepEqual(await get(), expected);
    await unchanged();
    await page.reload();
    await first.waitFor();
    await settle();
    assert.deepEqual(await get(), expected);
  });
}
test("architecture · resize selection excludes filtered owners and keeps a narrow form in reach", async (t) => {
  const { page, cards, b, control, settle, shot, unchanged } = await open(t, "architecture");
  const alpha = cards.first();
  // A positioned service must retain its exact coordinates. Automatic
  // positions, by contrast, must make space for newly placed cards.
  await control(alpha).press("Shift+ArrowRight");
  await settle();
  const original = await geometry(alpha);
  assert.ok(await alpha.evaluate((n) => n.classList.contains("map-selected")));
  const filter = page.getByLabel("Filter relationships", { exact: true });
  await filter.fill("delivery");
  await settle();
  const shown = page.locator(".arch-node:visible");
  assert.equal(await shown.count(), 2);
  for (let i = 0; i < 2; i++) await control(shown.nth(i)).press("Shift+Space");
  await b("Layout tools").click();
  assert.equal(await b("Resize selection").count(), 1);
  await b("Resize selection").click();
  const d = page.getByRole("dialog", { name: "Resize selection" });
  assert.match(await d.innerText(), /1 hidden/);
  await page.setViewportSize({ width: 320, height: 480 });
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await d.locator("summary").press("Enter");
  const width = d.getByLabel("Width (px)");
  await width.fill("297");
  await page.keyboard.press("Escape");
  await b("Keep editing").click();
  assert.equal(await width.inputValue(), "297");
  await settle();
  await shot("group-narrow");
  const visibleControls = () =>
    d.evaluate((el) => {
      const bounds = el.getBoundingClientRect(),
        footer = el.querySelector("footer").getBoundingClientRect();
      const field = document.activeElement.getBoundingClientRect();
      return {
        action: footer.top >= bounds.top && footer.bottom <= bounds.bottom + 1,
        input:
          field.top >= Math.max(bounds.top, el.querySelector(".body").getBoundingClientRect().top) - 1 &&
          field.bottom <= Math.min(bounds.bottom, footer.top) + 1,
      };
    });
  assert.deepEqual(await visibleControls(), { action: true, input: true });
  await page.keyboard.press("Tab");
  assert.equal(await d.getByLabel("Height (px)").evaluate((n) => n === document.activeElement), true);
  assert.deepEqual(await visibleControls(), { action: true, input: true });
  const height = d.getByLabel("Height (px)");
  for (const [input, value, other, retained, name] of [
    [width, "1", height, "193", "width"],
    [height, "20", width, "297", "height"],
  ]) {
    await other.fill(retained);
    await input.fill(value);
    await b("Resize 2 cards").click();
    await settle();
    await shot("group-narrow-error-" + name);
    assert.ok(await input.evaluate((n) => n === document.activeElement));
    assert.deepEqual(await visibleControls(), { action: true, input: true });
    assert.equal(await other.inputValue(), retained);
    assert.ok(
      await input.evaluate((n) => {
        const message = document.getElementById(n.getAttribute("aria-describedby"));
        const body = n.closest(".body").getBoundingClientRect();
        const error = message.getBoundingClientRect(),
          field = n.getBoundingClientRect();
        return (
          message.textContent &&
          n.closest("label").getBoundingClientRect().top >= body.top - 1 &&
          error.top >= body.top - 1 &&
          error.bottom <= body.bottom + 1 &&
          document.elementFromPoint(field.left + field.width / 2, field.top + field.height / 2) === n
        );
      }),
    );
    await input.fill(name === "width" ? "297" : "");
    assert.equal(await d.getByRole("alert").count(), 0);
  }
  const audit = await d.evaluate((el) => ({
    width: Math.max(
      ...[el, ...el.querySelectorAll(".body, footer, details, summary, button")].map(
        (n) => n.scrollWidth - n.clientWidth,
      ),
    ),
    height: new Set([...el.querySelectorAll("footer button")].map((n) => n.offsetHeight)).size,
  }));
  assert.deepEqual(audit, { width: 0, height: 1 });
  await b("Resize 2 cards").click();
  await page.evaluate(() => document.documentElement.style.removeProperty("font-size"));
  await page.setViewportSize({ width: 1680, height: 1100 });
  await settle();
  for (let i = 0; i < 2; i++) assert.equal((await geometry(shown.nth(i)))[2], 297);
  await b("Clear filters").click();
  await settle();
  await same(alpha, original);
  await unchanged();
});

for (const reset of ["clear search", "reset filters"]) {
  test(
    "architecture · " +
      reset +
      " after a first filtered resize restores automatic widths and avoids collisions",
    async (t) => {
      const { page, b, cards, control, settle, shot, unchanged } = await open(t, "architecture");
      const filter = page.getByLabel("Filter relationships", { exact: true });
      const first = cards.first();
      const natural = (await geometry(first))[2];
      await filter.fill("delivery");
      await settle();
      const shown = page.locator(".arch-node:visible");
      assert.equal(await shown.count(), 2);
      for (let i = 0; i < 2; i++) await control(shown.nth(i)).press("Shift+Space");
      await b("Layout tools").click();
      await b("Resize selection").click();
      const wide = natural + 54;
      await page.getByLabel("Width (px)", { exact: true }).fill(String(wide));
      await b("Resize 2 cards").click();
      await b("Layout tools").click();
      await settle();
      const selected = await shown.evaluateAll((ns) => ns.map((n) => n.getAttribute("aria-label")));
      if (reset === "clear search") await filter.fill("");
      else await b("Clear filters").click();
      await settle();
      await shot("return-" + reset.replace(" ", "-"));
      await b("Layout tools").click();
      await settle();
      const actual = await cards.evaluateAll((ns) =>
        ns.map((n) => [
          n.getAttribute("aria-label"),
          n.offsetLeft,
          n.offsetTop,
          n.offsetWidth,
          n.offsetHeight,
        ]),
      );
      assert.ok(await b("Undo layout").isEnabled(), "resetting filters keeps the resize reversible");
      for (const [name, x, y, w, h] of actual) {
        assert.equal(
          w,
          selected.includes(name) ? wide : natural,
          name + " size must be independent of the last edited service",
        );
        for (const [other, left, top, width, height] of actual)
          if (name !== other)
            assert.ok(
              x + w <= left || left + width <= x || y + h <= top || top + height <= y,
              name + " covered by " + other,
            );
      }
      await b("Undo layout").click();
      await settle();
      assert.equal(await page.locator(".arch-node:visible").count(), actual.length);
      assert.ok(await cards.evaluateAll((ns, w) => ns.every((n) => n.offsetWidth === w), natural));
      await b("Redo layout").click();
      await settle();
      assert.deepEqual(
        await cards.evaluateAll((ns) =>
          ns.map((n) => [
            n.getAttribute("aria-label"),
            n.offsetLeft,
            n.offsetTop,
            n.offsetWidth,
            n.offsetHeight,
          ]),
        ),
        actual,
      );
      await unchanged();
    },
  );
}

test("schema · a move and resize on arrival use the same lanes as a settled diagram", async (t) => {
  const { page, b, cards, settle, unchanged } = await open(t, "schema", { width: 1440, height: 900 });
  const resizeCategory = page.getByRole("button", { name: "Resize category", exact: true });
  const category = cards.filter({ has: resizeCategory });
  const neighbors = cards.filter({ hasNot: resizeCategory });
  const readNeighbors = () =>
    neighbors.evaluateAll((items) =>
      items.map((n) => [n.offsetLeft, n.offsetTop, n.offsetWidth, n.offsetHeight]),
    );
  const [x, y, w, h] = await geometry(category);
  const rest = await readNeighbors();
  assert.ok(x > rest[0][0], "the second card starts in its own column");
  const returnTo = new URL(page.url());
  returnTo.searchParams.set("module", "product");

  // A keyboard shortcut can land between inserting the Schema view and
  // its first frame. Issue it on attachment, before a deferred layout runs.
  await b("Fields").click();
  await page.evaluate(() => {
    const observer = new MutationObserver(() => {
      const resize = document.querySelector('.diagram button[aria-label="Resize category"]');
      if (!resize) return;
      observer.disconnect();
      const title = resize.closest("article").querySelector(".schema-handle");
      for (const control of [title, resize]) {
        control.focus({ preventScroll: true });
        control.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "ArrowRight",
            shiftKey: control === title,
            bubbles: true,
            cancelable: true,
          }),
        );
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
  });
  await b("Schema").click();
  await category.waitFor();
  await settle();
  await same(category, [x + 16, y, w + 16, h]);
  assert.deepEqual(await readNeighbors(), rest);
  await b("Undo").press("Enter");
  await b("Undo").press("Enter");
  await settle();
  await same(category, [x, y, w, h]);
  await unchanged(returnTo.href);
});

test("architecture · the first zoom on arrival survives the initial frame and Back to selection", async (t) => {
  const { page, b, settle, shot, viewPort } = await open(t, "architecture", {
    count: 13,
    width: 1120,
    height: 780,
  });
  // A keyboard activation may arrive after the inspector is connected
  // but before its first animation frame. Exercise that ordering directly.
  await page.evaluate(() => {
    const watch = new MutationObserver(() => {
      if (!document.querySelector('button[aria-label="Fit both"]')) return;
      watch.disconnect();
      const vp = document.querySelector(".map-viewport");
      document.querySelector('button[aria-label="Zoom in"]').click();
      window.firstCamera = [vp.scrollLeft, vp.scrollTop, document.querySelector(".map-scale").textContent];
    });
    watch.observe(document.body, { childList: true, subtree: true });
  });
  const side = page.getByRole("complementary", { name: "Architecture inspector" });
  await side
    .getByRole("button", { name: /HTTP · place/ })
    .first()
    .press("Enter");
  await b("Fit both").waitFor();
  await settle();
  const desired = await page.evaluate(() => window.firstCamera);
  const read = () =>
    viewPort.evaluate((v) => [v.scrollLeft, v.scrollTop, document.querySelector(".map-scale").textContent]);
  await shot("first-zoom");
  assert.ok(desired?.[2]);
  assert.deepEqual(await read(), desired, "opening must not overwrite the first zoom");
  await b("Fit both").press("Enter");
  await b("Back to selection").press("Enter");
  await settle();
  assert.deepEqual(await read(), desired);
});

for (const view of ["architecture", "schema"]) {
  test(view + " · Shift on the resize corner adjusts each selected size by the same distance", async (t) => {
    const { page, cards, b, control, grip, settle, drag, shot, unchanged } = await open(t, view);
    const a = cards.first(),
      c = cards.nth(1),
      fixed = cards.nth(2);
    // Start with two different sizes and a third pinned card.
    await grip(c).press("ArrowRight");
    await b("Layout tools").click();
    if (await b("Clear selection").isEnabled()) await b("Clear selection").click();
    await control(fixed).press("Shift+Space");
    await b("Pin selection").click();
    await control(a).press("Shift+Space");
    await control(c).press("Shift+Space");
    await b("Layout tools").click();
    await settle();
    const start = await Promise.all([a, c, fixed].map(geometry));
    const verify = async (dx = 0, dy = 0) => {
      for (const [i, item] of [a, c, fixed].entries()) {
        const [x, y, w, h] = start[i];
        await same(item, [x, y, i === 2 ? w : w + dx, i === 2 ? h : h + dy]);
      }
    };
    await page.keyboard.down("Shift");
    await drag(grip(a), 21, 23, { commit: false });
    await shot("resize-set");
    await verify(21, 23);
    assert.match(await page.locator(".map-dimensions-preview").innerText(), /2 cards/);
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await page.keyboard.up("Shift");
    await settle();
    await verify();
    await page.keyboard.down("Shift");
    await drag(grip(a), 25, 32);
    await page.keyboard.up("Shift");
    await verify(25, 32);
    await grip(a).press("Shift+Alt+ArrowRight");
    await settle();
    await verify(26, 32);
    await b("Layout tools").click();
    await b("Undo layout").click();
    await settle();
    await verify(25, 32);
    await b("Undo layout").click();
    await settle();
    await verify();
    await b("Layout tools").click();
    // With no modifier only the touched card changes, even for a group.
    await drag(grip(a), 15, 0);
    await same(c, start[1]);
    await same(fixed, start[2]);
    await unchanged();
  });
}

for (const view of ["architecture", "impact", "schema"]) {
  test(view + " · resize commands remain reachable after a tablet form is narrowed", async (t) => {
    const { page, b, cards, control, settle, shot, unchanged } = await open(t, view, {
      width: 768,
      height: 860,
    });
    await b("Layout tools").click();
    const chooser = page.locator(".map-control-chooser");
    const section = async (name) => {
      if (!(await chooser.isVisible())) return;
      await chooser.locator("button").first().click();
      await page.getByRole("option", { name, exact: true }).click();
    };
    if (await cards.evaluateAll((ns) => ns.some((n) => n.classList.contains("map-selected")))) {
      await section("Selection");
      await b("Clear selection").click();
    }
    for (let i = 0; i < 2; i++) await control(cards.nth(i)).press("Shift+Space");
    await section("Cards");
    const resize = b("Resize selection");
    await resize.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Resize selection" });
    await dialog.getByLabel("Width (px)").fill("246");
    await page.setViewportSize({ width: 320, height: 480 });
    await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
    await settle();
    await b("Resize 2 cards").click();
    await settle();
    await shot("return-from-tablet");
    const target = await resize.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const editor = document.querySelector("#editor").getBoundingClientRect();
      return {
        focus: el === document.activeElement,
        top: r.top,
        bottom: r.bottom,
        availableTop: Math.max(0, editor.top),
        availableBottom: Math.min(innerHeight, editor.bottom),
      };
    });
    assert.ok(
      target.focus && target.top >= target.availableTop - 1 && target.bottom <= target.availableBottom + 1,
      JSON.stringify(target),
    );
    await unchanged();
  });
}

test("schema · the narrow screen cap never replaces a larger saved width", async (t) => {
  const { page, b, cards, control, grip, shot, settle, unchanged } = await open(t, "schema");
  const product = cards.first(),
    category = cards.nth(1);
  await b("Layout tools").click();
  if (await b("Clear selection").isEnabled()) await b("Clear selection").click();
  await control(product).press("Shift+Space");
  await control(category).press("Shift+Space");
  await b("Resize selection").click();
  await page.getByLabel("Width (px)").fill("376");
  await b("Resize 2 cards").click();
  await b("Layout tools").click();
  await page.setViewportSize({ width: 320, height: 780 });
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await settle();
  const widths = () =>
    cards.evaluateAll((ns) => ns.slice(0, 2).map((n) => [parseFloat(n.style.width), n.offsetWidth]));
  const capped = await widths();
  assert.ok(capped.every(([w, visible]) => w === 376 && visible < w));
  await grip(product).press("Shift+ArrowRight");
  await settle();
  assert.deepEqual(
    (await widths()).map((v) => v[0]),
    [392, 392],
  );
  await grip(product).press("ArrowLeft");
  await settle();
  assert.deepEqual(
    (await widths()).map((v) => v[0]),
    [376, 392],
  );
  const corner = grip(product);
  await corner.evaluate((n) => n.scrollIntoView({ block: "center", inline: "center" }));
  await settle();
  const box = await corner.boundingBox();
  const x = box.x + box.width / 2,
    y = box.y + box.height / 2;
  assert.ok(x > 0 && x < 320 && y > 0 && y < 780, JSON.stringify(box));
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 26, y, { steps: 3 });
  await settle();
  await shot("capped-resize");
  const feedback = page.locator(".map-dimensions-preview");
  assert.match(await feedback.innerText(), /350/);
  assert.ok(
    await feedback.evaluate((n) => {
      const r = n.getBoundingClientRect();
      return r.left >= 0 && r.right <= innerWidth;
    }),
  );
  await page.mouse.up();
  await settle();
  assert.deepEqual(
    (await widths()).map((v) => v[0]),
    [350, 392],
  );
  await page.evaluate(() => document.documentElement.style.removeProperty("font-size"));
  await page.setViewportSize({ width: 1680, height: 1100 });
  await page.reload();
  await product.waitFor();
  await settle();
  assert.deepEqual(await widths(), [
    [350, 350],
    [392, 392],
  ]);
  await unchanged();
});

for (const view of ["architecture", "impact", "schema"]) {
  test(
    view + " · drag the minimap viewport, cancel and pan without moving cards or losing undo",
    async (t) => {
      const { page, b, cards, settle, shot, control, unchanged, camera } = await open(t, view, {
        colorScheme: "dark",
      });
      const first = cards.first();
      await control(first).press("Shift+ArrowRight");
      await settle();
      await b("Layout tools").click();
      await verifyMinimap({ page, settle, shot, position: () => geometry(first), camera });
      await unchanged();
    },
  );
}

test(
  "a touch drag on a narrow minimap pans inside the canvas and survives a reload",
  { skip: browserType.name() !== "chromium" },
  async (t) => {
    const { page, b, viewPort, cards, camera, settle, shot, unchanged } = await open(t, "architecture", {
      width: 320,
      height: 788,
      hasTouch: true,
      count: 37,
    });
    await b("Layout tools").click();
    await b("Minimap").tap();
    await b("Layout tools").tap();
    const mini = page.locator(".map-mini");
    await mini.scrollIntoViewIfNeeded();
    const first = await geometry(cards.first());
    const read = () => viewPort.evaluate((v) => [v.scrollLeft, v.scrollTop, v.closest("#editor").scrollTop]);
    const mid = await viewPort.evaluate((v) => {
      v.scrollTo((v.scrollWidth - v.clientWidth) / 2, (v.scrollHeight - v.clientHeight) / 2);
      return [v.scrollWidth, v.scrollHeight];
    });
    await settle();
    const state = await camera(),
      saved = await read();
    const r = await mini.boundingBox();
    assert.ok(r.width < 174 && r.x >= 0 && r.x + r.width <= 320);
    const x = Math.round(r.x + r.width / 2),
      y = Math.round(r.y + r.height / 2);
    const session = await page.context().newCDPSession(page);
    const send = (type, point) =>
      session.send("Input.dispatchTouchEvent", { type, touchPoints: point ? [point] : [] });
    for (const end of ["touchCancel", "touchEnd"]) {
      await send("touchStart", { x, y });
      for (let d = 2; d <= 14; d += 2) await send("touchMove", { x: x + d, y: y + d / 2 });
      await settle();
      const [left, top, scroll] = await read();
      assert.equal(scroll, saved[2], "the editor should not scroll");
      const z = Math.min(168 / mid[0], 100 / mid[1]);
      closeTo(
        left - saved[0],
        Math.min(
          (14 * 174) / (r.width - 2) / z,
          mid[0] - (await viewPort.evaluate((v) => v.clientWidth)) - saved[0],
        ),
        "touch X",
      );
      closeTo(
        top - saved[1],
        Math.min(
          (7 * 106) / (r.height - 2) / z,
          mid[1] - (await viewPort.evaluate((v) => v.clientHeight)) - saved[1],
        ),
        "touch Y",
      );
      await shot("minimap-" + end);
      await send(end);
      await settle();
      if (end === "touchCancel") {
        assert.deepEqual(await read(), saved);
        assert.deepEqual(await camera(), state);
      } else assert.deepEqual(await read(), [left, top, scroll]);
    }
    const moved = await camera();
    await same(cards.first(), first);
    await unchanged();
    await page.reload();
    await mini.waitFor();
    await settle();
    const recovered = await camera();
    closeTo(recovered.left, moved.left);
    closeTo(recovered.top, moved.top);
    await same(cards.first(), first);
    await unchanged();
  },
);

for (const view of ["architecture", "impact", "schema"]) {
  test(view + " · keyboard focus and resizing stay clear of an open minimap", async (t) => {
    const { page, b, cards, control, grip, settle, shot, unchanged } = await open(t, view);
    const card = cards.first(),
      corner = grip(card);
    await control(card).press("Shift+ArrowRight");
    await b("Layout tools").click();
    await b("Position and size").press("Enter");
    const form = page.locator(".map-size-dialog");
    await form.getByLabel("X (px)").fill("1636");
    await form.getByLabel("Y (px)").fill("1200");
    await form.getByLabel("Width (px)").fill("266");
    await form.getByLabel("Height (px)").fill("180");
    await b("Apply changes").click();
    await b("Minimap").click();
    await b("Layout tools").click();
    const mini = page.locator(".map-mini");
    await mini.scrollIntoViewIfNeeded();
    await settle();
    await corner.evaluate((n) => {
      const m = document.querySelector(".map-mini").getBoundingClientRect(),
        r = n.getBoundingClientRect();
      n.closest(".map-viewport").scrollBy(
        r.left + r.width / 2 - m.left - m.width / 2,
        r.top + r.height / 2 - m.top - m.height / 2,
      );
    });
    await settle();
    const visible = () =>
      corner.evaluate((n) => {
        const r = n.getBoundingClientRect();
        return !!n.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
      });
    await mini.focus();
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowRight");
    await corner.focus();
    await settle();
    await shot("minimap-focus");
    assert.ok(await visible(), "the focused handle must not sit under the minimap");
    await corner.press("ArrowDown");
    await settle();
    assert.ok(await visible(), "keyboard resizing should keep the corner reachable");
    assert.ok(await mini.isVisible());
    await same(card, [1636, 1200, 266, 196]);
    await unchanged();
  });
}

test("architecture · search, open a module on the full-screen card and return to it and the original search", async (t) => {
  const { page, b, settle, shot } = await open(t, "architecture");
  await b("Layout tools").click();
  await b("Full screen").click();
  assert.equal(await b("Layout tools").getAttribute("aria-expanded"), "false");
  const search = page.getByLabel("Search services and modules", { exact: true });
  await search.fill("beta / entry");
  await search.press("Enter");
  await settle();
  await shot("full-module");
  const openModule = page
    .locator(".arch-node.current")
    .getByRole("button", { name: "Open module entry", exact: true });
  assert.ok(new URL(page.url()).searchParams.get("resource"), "the resource selection must be preserved");
  assert.ok(await openModule.isVisible(), "the requested module is hidden behind the full-screen map");
  assert.ok(
    await openModule.evaluate((n) => {
      const r = n.getBoundingClientRect();
      return n.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    }),
  );
  await openModule.click();
  await page.waitForURL(/view=module/);
  assert.equal(new URL(page.url()).searchParams.get("module"), "entry");
  await page.goBack();
  await openModule.waitFor();
  await settle();
  assert.ok(await openModule.evaluate((n) => n === document.activeElement));
  assert.ok(
    await b("Exit full screen").isVisible(),
    "Back from the module should restore the full-screen map",
  );
  await page.goBack();
  await search.waitFor();
  await settle();
  assert.equal(await search.inputValue(), "beta / entry");
  assert.ok(await search.evaluate((n) => n === document.activeElement));
  assert.ok(
    await b("Exit full screen").isVisible(),
    "Back from the result should restore full-screen search",
  );
});
test("schema · full screen keeps a field editor and type picker in reach", async (t) => {
  const { page, b, settle, shot, unchanged } = await open(t, "schema");
  await b("Layout tools").click();
  await b("Full screen").click();
  assert.equal(await b("Layout tools").getAttribute("aria-expanded"), "false");
  await b("Edit product.name").click();
  await settle();
  const field = page.locator(".schema-inline").getByLabel("Field name", { exact: true });
  await shot("full-edit-field");
  assert.ok(await field.isVisible(), "the field editor must be reachable after the click");
  await b("Type for product · string").press("Enter");
  assert.equal(await page.getByRole("option").count(), 42);
  await page.keyboard.press("Escape");
  await b("Cancel").click();
  await settle();
  await unchanged();
});

for (const view of ["architecture", "impact", "schema"]) {
  test(
    view + " · entering full screen frees the canvas immediately at 320px with doubled text",
    async (t) => {
      const { page, b, viewPort, settle, shot, unchanged } = await open(t, view, {
        width: 320,
        height: 580,
        colorScheme: "dark",
      });
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "200%";
      });
      const tools = b("Layout tools");
      await tools.press("Enter");
      const selectionTools = b("Layout controls · Selection");
      if (await selectionTools.isVisible()) {
        await selectionTools.press("Enter");
        await page.getByRole("option", { name: "View", exact: true }).press("Enter");
      }
      await b("Full screen").press("Enter");
      await settle();
      await shot("full-entry-320");
      const facts = await viewPort.evaluate((v) => {
        const stage = v.closest(".map-full");
        const rect = v.getBoundingClientRect();
        const exit = stage.querySelector('[aria-label="Exit full screen"]');
        const bounds = exit.getBoundingClientRect();
        return {
          visible: Math.round(Math.min(innerHeight, rect.bottom) - Math.max(0, rect.top)),
          spill: stage.scrollWidth - stage.clientWidth,
          exit: exit.contains(
            document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2),
          ),
          focus: document.activeElement === exit,
        };
      });
      t.diagnostic(JSON.stringify(facts));
      assert.ok(facts.visible >= 195, "full screen must expose a usable area without a second click");
      assert.equal(await tools.getAttribute("aria-expanded"), "false");
      assert.deepEqual([facts.spill, facts.exit, facts.focus], [0, true, true]);
      await page.keyboard.press("Escape");
      assert.ok(await tools.evaluate((n) => n === document.activeElement));
      assert.equal(await page.locator(".map-full").count(), 0);
      await unchanged();
    },
  );
}

for (const view of ["architecture", "impact", "schema"]) {
  test(view + " · full screen is one action from the canvas and returns to that same action", async (t) => {
    const { page, b, settle, shot, unchanged } = await open(t, view, { width: 1440, height: 960 });
    const enter = b("Enter full screen"),
      exit = b("Exit full screen");
    for (const width of [1440, 1050, 768, 320]) {
      await page.setViewportSize({ width, height: 850 });
      await page.evaluate((w) => (document.documentElement.style.fontSize = w === 320 ? "200%" : ""), width);
      await settle();
      assert.ok(await enter.isVisible(), "a toolbar shortcut must work without opening Layout tools");
      assert.equal(await b("Layout tools").getAttribute("aria-expanded"), "false");
      const before = await enter.boundingBox();
      assert.ok(before.x >= 0 && before.x + before.width <= width + 1);
      assert.equal(before.height, (await b("Layout tools").boundingBox()).height);
      if (width === 1440 && view !== "schema") {
        assert.ok(await b("Layout tools").locator("span").isVisible(), "show the layout label on a laptop");
      }
      const outline = (el) => {
        const style = getComputedStyle(el);
        return [style.borderWidth, style.borderStyle, style.borderColor];
      };
      assert.deepEqual(await enter.evaluate(outline), await b("Pan canvas").evaluate(outline));
      if (width === 320 || width === 1440) await shot("full-shortcut-" + width);
      if (width === 768) await enter.click();
      else await enter.press("Enter");
      await settle();
      assert.ok(await exit.evaluate((el) => el === document.activeElement));
      assert.equal(await enter.count(), 0);
      if (width === 768) await exit.click();
      else await page.keyboard.press("Escape");
      await settle();
      assert.ok(await enter.evaluate((el) => el === document.activeElement));
      assert.equal(await exit.count(), 0);
    }
    await unchanged();
  });
}

for (const view of ["architecture", "impact", "schema", "workflow"]) {
  test(view + " · enlarging a card returns focus to a reachable corner on a short phone", async (t) => {
    const { page, b, cards, grip, settle, shot, unchanged } = await open(t, view, {
      width: 320,
      height: 480,
      count: 13,
      hasTouch: browserType.name() === "chromium",
    });
    await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
    await b("Enter full screen").click();
    const initialZoom = await page.locator(".map-scale").innerText();
    const corner = grip(cards.first());
    if (browserType.name() === "chromium") await corner.tap();
    else await corner.press("Enter");
    const dialog = page.locator(".map-size-dialog");
    await dialog.getByLabel("Width (px)", { exact: true }).fill("540");
    await dialog.getByLabel("Height (px)", { exact: true }).fill("445");
    await b("Apply size").click();
    await settle();
    await shot("focus-enlarged");
    const state = await corner.evaluate((el) => {
      const r = el.getBoundingClientRect(),
        v = el.closest(".map-viewport").getBoundingClientRect();
      return {
        x: r.x,
        y: r.y,
        focused: document.activeElement === el,
        reachable: el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)),
        inside:
          r.top >= v.top - 1 && r.bottom <= v.bottom + 1 && r.left >= v.left - 1 && r.right <= v.right + 1,
      };
    });
    t.diagnostic(JSON.stringify(state));
    assert.ok(state.focused && state.inside && state.reachable, "a focused corner must remain on screen");
    const frame = await cards.first().evaluate((el) => {
      const r = el.getBoundingClientRect(),
        v = el.closest(".map-viewport").getBoundingClientRect();
      const tools = document.querySelector(".schema-camera,.workflow-diagram .map-bar");
      const rows = new Set(
        [...(tools?.querySelectorAll(":scope > button,.schema-history button") || [])]
          .filter((b) => b.offsetWidth)
          .map((b) => Math.round(b.getBoundingClientRect().top)),
      );
      return {
        x: r.x,
        y: r.y,
        w: r.width,
        h: r.height,
        viewport: [v.width, v.height],
        rows: rows.size,
        inside:
          r.left >= v.left - 1 && r.top >= v.top - 1 && r.right <= v.right + 1 && r.bottom <= v.bottom + 1,
      };
    });
    t.diagnostic(JSON.stringify(frame));
    assert.ok(frame.rows <= 2, "do not strand one action in a third row");
    assert.ok(frame.inside, "keep the title and the corner together if the card fits at an editable zoom");
    await corner.press("ControlOrMeta+z");
    await settle();
    assert.equal(await page.locator(".map-scale").innerText(), initialZoom);
    await page.keyboard.press("Escape");
    await settle();
    await unchanged();
  });

  test(view + " · Escape on the layout trigger dismisses tools before leaving full screen", async (t) => {
    const { page, b, shot, unchanged } = await open(t, view, { width: 768, height: 900 });
    const tools = b("Layout tools");
    await b("Enter full screen").press("Enter");
    await tools.press("Enter");
    assert.equal(await tools.getAttribute("aria-expanded"), "true");
    await tools.press("Escape");
    await shot("escape-tools");
    assert.equal(await tools.getAttribute("aria-expanded"), "false", "close the local disclosure first");
    assert.ok(await tools.evaluate((n) => n === document.activeElement));
    assert.ok(await b("Exit full screen").isVisible());
    await page.keyboard.press("Escape");
    assert.ok(await b("Enter full screen").evaluate((n) => document.activeElement === n));
    await unchanged();
  });

  test(view + " · empty search hints are legible in both themes", async (t) => {
    const { page, settle, shot } = await open(t, view, { width: 1440, height: 960 });
    const failures = [];
    for (const colorScheme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme });
      await settle();
      const checks = await page.locator("input[placeholder]:visible").evaluateAll((inputs) => {
        function luminance(color) {
          const [r, g, b] = color
            .match(/\d+/g)
            .slice(0, 3)
            .map(Number)
            .map((v) => v / 255)
            .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
          return r * 0.2126 + g * 0.7152 + b * 0.0722;
        }
        return inputs
          .filter((el) => el.placeholder && !el.value)
          .map((el) => {
            const hint = getComputedStyle(el, "::placeholder");
            let bg = el;
            while (bg.parentElement && getComputedStyle(bg).backgroundColor === "rgba(0, 0, 0, 0)")
              bg = bg.parentElement;
            const a = luminance(hint.color),
              b = luminance(getComputedStyle(bg).backgroundColor);
            return {
              field: el.placeholder,
              ratio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05),
              color: hint.color,
              opacity: Number(hint.opacity),
            };
          });
      });
      if (colorScheme === "dark") await shot("search-hints");
      assert.ok(checks.length > 0);
      t.diagnostic(colorScheme + " " + JSON.stringify(checks));
      failures.push(...checks.filter((v) => v.ratio < 4.5 || v.opacity !== 1));
    }
    assert.deepEqual(failures, []);
  });
}

for (const view of ["architecture", "impact", "schema"]) {
  test(view + " · Escape closes results, then clears the search, then leaves full screen", async (t) => {
    const { page, b, unchanged } = await open(t, view, { width: 1440, height: 960 });
    const query = view === "schema" ? "prod" : "alp";
    const search = page.locator(".map-find input");
    await b("Enter full screen").press("Enter");
    await search.fill(query);
    await page.locator(".map-results button").first().waitFor();
    await search.press("Escape");
    assert.equal(await search.inputValue(), query, "dismissing results should preserve the search");
    assert.ok(await page.locator(".map-results").isHidden());
    await search.press("ArrowDown");
    assert.ok(await page.locator(".map-results button:focus").isVisible(), "resume an unchanged search");
    await page.keyboard.press("Escape");
    assert.ok(await search.evaluate((el) => document.activeElement === el));
    await page.keyboard.press("Escape");
    assert.equal(await search.inputValue(), "");
    assert.ok(await b("Exit full screen").isVisible());
    await page.keyboard.press("Escape");
    assert.ok(await b("Enter full screen").isVisible(), "the empty search must not trap Escape");
    await unchanged();
  });
}
