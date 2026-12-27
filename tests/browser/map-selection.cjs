// Exercise the same personal layout controls through both working editors.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const gui = require("../../gui/server");

async function open(t, view) {
  const schema = view === "schema";
  const design = schema
    ? (await import("../../gui/web/design.mjs")).starter()
    : (await import("../../examples/designer/scenario.mjs")).scenario(6);
  const host = await gui({ port: 0, chooseFolder: null });
  t.after(() => host.close());
  const browser = await browserType.launch();
  let original;
  t.after(async () => {
    try {
      if (original) assert.equal(await saved(), original, "layout changes never rewrite the project");
    } finally {
      await browser.close();
    }
  });
  const context = await browser.newContext({
    viewport: { width: 1760, height: 1120 },
    reducedMotion: "reduce",
    colorScheme: schema ? "light" : "dark",
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, []));
  await page.addInitScript((value) => {
    if (!localStorage.getItem("kimepop.design.1"))
      localStorage.setItem("kimepop.design.1", JSON.stringify(value));
  }, design);
  page.setDefaultTimeout(7000);
  const b = (name) => page.getByRole("button", { name, exact: true }).first();
  const vp = page.locator(".map-viewport");
  const cards = vp.locator("article");
  const selected = () =>
    vp.locator("article.map-selected").evaluateAll((ns) => ns.map((n) => n.getAttribute("aria-label")));
  const grab = (i) => cards.nth(i).locator(schema ? ".schema-grip" : ".map-grab");
  const target = (i) => cards.nth(i).locator(schema ? ".schema-handle" : ".map-grab");
  const positions = () =>
    cards.evaluateAll((ns) => ns.map((n) => [n.offsetLeft, n.offsetTop, n.offsetWidth, n.offsetHeight]));
  const camera = () =>
    page.evaluate(() => {
      const key = Object.keys(localStorage).find((k) => k.startsWith("kimepop.camera.1."));
      const { boxes, pins, selection } = JSON.parse(localStorage.getItem(key));
      return { boxes, pins, selection };
    });
  const settle = () =>
    page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    );
  const cap = async (name) => {
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, view + "-" + name + ".png") });
  };
  await page.goto("http://127.0.0.1:" + host.address().port + "/?view=" + view);
  await grab(0).waitFor({ state: "attached", timeout: 20000 });
  await settle();
  await b("Fit all").click();
  await settle();
  const saved = () => page.evaluate(() => localStorage.getItem("kimepop.design.1"));
  original = await saved();
  const openPeer = async (peerView = view) => {
    const peer = await context.newPage();
    peer.setDefaultTimeout(7000);
    peer.on("pageerror", (error) => errors.push(error.message));
    const url = new URL(page.url());
    url.searchParams.set("view", peerView);
    await peer.goto(url.href);
    await peer.getByRole("button", { name: "Fit all", exact: true }).first().click();
    return peer;
  };
  return { page, b, grab, target, positions, cards, selected, camera, cap, vp, settle, openPeer };
}

for (const view of ["architecture", "schema"]) {
  test(view + " · browsing in a second tab cannot undo a newer card move or resize", async (t) => {
    const { page, target, cards, camera, positions, settle, openPeer, b } = await open(t, view);
    const second = await openPeer(view === "architecture" ? "impact" : view);
    const peerCard = second.locator(".map-viewport article").first();
    const before = await peerCard.evaluate((n) => [n.offsetTop, n.offsetWidth]);
    await page.bringToFront();
    await b("Zoom in").click();
    const ownZoom = Number.parseInt(await page.locator(".map-scale").textContent(), 10);
    const otherZoom = await second.locator(".map-scale").textContent();
    assert.notEqual(ownZoom, Number.parseInt(otherZoom, 10));
    await target(0).press("Shift+ArrowDown");
    await cards.first().locator(".map-resize").press("ArrowRight");
    await settle();
    const moved = await camera();
    assert.ok(Object.keys(moved.boxes).length);
    await second.bringToFront();
    await second.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    );
    const retainedZoom = await second.evaluate(() => {
      const key = Object.keys(localStorage).find((k) => k.startsWith("kimepop.camera.1."));
      return JSON.parse(localStorage.getItem(key)).zoom;
    });
    assert.equal(Math.round(retainedZoom * 100), ownZoom, "an idle tab never writes its camera back");
    assert.equal(await second.locator(".map-scale").textContent(), otherZoom);
    await second.getByRole("button", { name: "Zoom in", exact: true }).first().click();
    await second.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    );
    assert.deepEqual(
      (await camera()).boxes,
      moved.boxes,
      "moving the camera must leave newer card positions intact",
    );
    const after = await peerCard.evaluate((n) => [n.offsetTop, n.offsetWidth]);
    assert.ok(after[0] > before[0] && after[1] > before[1], "an idle tab adopts both changes");
    assert.equal(await second.locator(".map-storage-error").count(), 0);
    assert.equal((await positions())[0][2], after[1]);
  });

  test(view + " · conflicting sizes wait for review and recheck the other tab before saving", async (t) => {
    const { page, b, cards, camera, cap, vp, openPeer } = await open(t, view);
    const peer = await openPeer();
    const remote = peer.locator(".map-viewport article").first().locator(".map-resize");
    await page.bringToFront();
    const local = cards.first().locator(".map-resize");
    await local.click();
    const form = page.locator(".map-size-dialog");
    const width = form.getByLabel("Width (px)", { exact: true });
    await width.fill("389");
    await remote.press("ArrowRight");
    const saved = await camera();
    assert.equal(await width.inputValue(), "389");
    await form.getByRole("button", { name: "Apply size" }).click();
    assert.deepEqual((await camera()).boxes, saved.boxes, "an older edit cannot replace the saved size");
    assert.equal(await cards.first().evaluate((n) => n.offsetWidth), 389);
    const compare = b("Compare layouts");
    await compare.click();
    const review = page.getByRole("dialog", { name: "Compare layouts" });
    await review.waitFor();
    assert.ok((await review.innerText()).includes(await cards.first().getAttribute("aria-label")));
    assert.match(await review.innerText(), /389/);
    await page.keyboard.press("Escape");
    assert.ok(await compare.evaluate((n) => n === document.activeElement));
    await compare.press("Enter");
    await remote.press("ArrowRight");
    const updated = await camera();
    assert.notDeepEqual(updated.boxes, saved.boxes);
    await b("Replace saved layout").click();
    assert.deepEqual((await camera()).boxes, updated.boxes);
    assert.match(await review.getByRole("alert").innerText(), /changed again/i);
    await cap("tab-conflict");
    await page.setViewportSize({ width: 320, height: 480 });
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "200%";
    });
    const atAction = b(view === "architecture" ? "Use saved layout" : "Replace saved layout");
    await atAction.focus();
    const bounds = await review.evaluate((d) => {
      const actions = [...d.querySelectorAll("footer button")];
      const focused = document.activeElement;
      const { top, height, left, width } = focused.getBoundingClientRect();
      return {
        spill: d.scrollWidth - d.clientWidth,
        heights: actions.map((button) => button.offsetHeight),
        visible: focused.contains(document.elementFromPoint(left + width / 2, top + height / 2)),
      };
    });
    await cap("tab-conflict-320");
    assert.equal(bounds.spill, 0);
    assert.ok(bounds.visible, "the focused choice must be reachable on a short phone");
    assert.equal(bounds.heights[0], bounds.heights[1]);
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "";
    });
    await page.setViewportSize({ width: 1760, height: 1120 });
    if (view === "architecture") {
      await b("Use saved layout").click();
      assert.deepEqual((await camera()).boxes, updated.boxes);
      assert.equal(
        await cards.first().evaluate((n) => n.offsetWidth),
        await remote.evaluate((n) => n.parentElement.offsetWidth),
      );
    } else {
      await b("Replace saved layout").click();
      assert.equal(Object.values((await camera()).boxes)[0].w, 389);
    }
    await review.waitFor({ state: "hidden" });
    assert.equal(await compare.count(), 0);
    assert.ok(await vp.evaluate((n) => n === document.activeElement));
  });

  test(view + " · blocked browser storage shows a retry and preserves the latest local layout", async (t) => {
    const { page, b, target, positions, camera, cap, vp, settle } = await open(t, view);
    const initial = await camera();
    const before = await positions();
    await page.evaluate(() => {
      const write = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key.startsWith("kimepop.camera.1.")) throw new DOMException("Full", "QuotaExceededError");
        return write.call(this, key, value);
      };
      window.restoreLayoutWrites = () => {
        Storage.prototype.setItem = write;
      };
    });
    await target(0).press("Shift+ArrowDown");
    await settle();
    assert.notDeepEqual(await positions(), before);
    assert.deepEqual(await camera(), initial, "failed save preserves the last confirmed layout");
    const retry = b("Retry layout save");
    await cap("storage-blocked");
    assert.ok(
      await retry.isVisible(),
      "the layout needs a persistent retry, separate from the project badge",
    );
    assert.match(await page.locator(".map-storage-error [role=alert]").innerText(), /before leaving/i);
    await retry.click();
    await target(0).press("Shift+ArrowRight");
    await settle();
    const expected = await positions();
    assert.deepEqual(await camera(), initial, "the second change stays in memory");
    assert.equal(await retry.count(), 1);
    await page.evaluate(() => window.restoreLayoutWrites());
    await retry.press("Enter");
    await settle();
    assert.equal(await retry.count(), 0);
    assert.ok(await vp.evaluate((n) => n === document.activeElement));
    assert.notDeepEqual((await camera()).boxes, initial.boxes);
    await cap("storage-recovered");
    await page.reload();
    await target(0).waitFor({ state: "attached" });
    await settle();
    assert.deepEqual(await positions(), expected, "the most recent placement survives reload");
  });

  test(
    view + " · a smaller marquee releases crossed cards, retains the old selection and can be cancelled",
    async (t) => {
      const { page, selected, cards, cap, vp, camera, settle } = await open(t, view);
      await vp.evaluate((n) => n.scrollIntoView({ block: "center" }));
      await settle();
      const original = await selected(),
        prior = await camera();
      const rect = await vp.boundingBox();
      const first = await cards.first().getAttribute("aria-label");
      const start = await cards.first().boundingBox();
      const x = Math.max(rect.x + 3, start.x - 9),
        y = Math.max(rect.y + 3, start.y - 9);
      const wide = async () => {
        await page.keyboard.down("Shift");
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(rect.x + rect.width - 14, rect.y + rect.height - 12, { steps: 4 });
        await page.locator(".map-marquee").waitFor();
        assert.ok((await selected()).length > original.length + 1);
      };
      await wide();
      await cap("select-many");
      await page.mouse.move(start.x + 13, start.y + 10, { steps: 4 });
      await cap("shrink");
      assert.deepEqual(
        await selected(),
        [...new Set([first, ...original])],
        "only the final box and prior selection count",
      );
      await page.keyboard.press("Escape");
      await page.mouse.up();
      await page.keyboard.up("Shift");
      assert.deepEqual(await selected(), original);
      assert.deepEqual(await camera(), prior);
      assert.equal(await page.locator(".map-marquee").count(), 0);
      await wide();
      const chosen = await selected();
      await page.mouse.up();
      await page.keyboard.up("Shift");
      assert.equal((await camera()).selection.length, chosen.length);
      await page.reload();
      await cards.first().waitFor();
      await settle();
      assert.deepEqual(await selected(), chosen);
    },
  );

  test(
    view + " · abandoned drags leave no saved position, preserve redo and never hijack the next move",
    async (t) => {
      const { page, b, target, grab, camera, positions, settle, cap } = await open(t, view);
      await target(0).press("Shift+ArrowRight");
      await target(0).press("Shift+ArrowDown");
      await b("Layout tools").click();
      await b("Undo layout").click();
      const original = await positions(),
        initial = await camera();
      assert.equal(await b("Redo layout").isEnabled(), true);
      for (const method of ["escape", "pointercancel", "lostpointercapture", "blur", "release"]) {
        await grab(1).evaluate((n) => n.scrollIntoView({ block: "center", inline: "nearest" }));
        await settle();
        const box = await grab(1).boundingBox();
        const x = box.x + box.width / 2,
          y = box.y + box.height / 2;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + 51, y + 39, { steps: 3 });
        assert.notDeepEqual(await positions(), original, "there should be a live drag preview");
        if (method === "escape") await cap("drag-preview");
        assert.deepEqual(await camera(), initial, "only a completed gesture is saved");
        if (method === "escape") await page.keyboard.press("Escape");
        else if (method === "blur") await page.evaluate(() => window.dispatchEvent(new Event("blur")));
        else if (method !== "release")
          await page.evaluate((name) => {
            const v = document.querySelector(".map-viewport");
            const id = Array.from({ length: 16 }, (_, i) => i).find((n) => v.hasPointerCapture(n));
            v.dispatchEvent(new PointerEvent(name, { bubbles: true, pointerId: id, isPrimary: true }));
          }, method);
        await page.mouse.up();
        await settle();
        if (method === "release") break;
        await page.mouse.move(x - 30, y - 30);
        assert.deepEqual(await positions(), original, method);
        assert.deepEqual(await camera(), initial);
        assert.equal(await b("Redo layout").isEnabled(), true);
      }
      assert.notDeepEqual(await positions(), original);
      assert.equal(await b("Redo layout").isEnabled(), false);
      await b("Undo layout").click();
      assert.deepEqual(await positions(), original);
    },
  );

  test(
    view + " · pinning reports mixed selection and prevents accidental moves or empty undo steps",
    async (t) => {
      const { page, b, target, selected, positions, cap } = await open(t, view);
      await b("Layout tools").click();
      await cap("selection-toolbar");
      if ((await selected()).length) await target(0).press("Shift+Space");
      assert.equal((await selected()).length, 0);
      for (const control of [
        "Fit selection",
        "Center selection",
        "Pin selection",
        "Wider",
        "Collapse or expand",
        "Align left",
        "Distribute",
      ]) {
        assert.ok(await b(control).isDisabled(), control);
      }
      await target(0).press("Shift+Space");
      assert.equal((await selected()).length, 1);
      assert.equal(await b("Pin selection").getAttribute("aria-pressed"), "false");
      const initial = await positions();
      await b("Pin selection").click();
      assert.equal(await b("Pin selection").getAttribute("aria-pressed"), "true");
      assert.deepEqual(await positions(), initial, "a pin must not push content down");
      assert.ok(await b("Wider").isDisabled());
      await target(0).press("Shift+ArrowRight");
      if (view === "schema") await target(0).press("Alt+ArrowRight");
      assert.deepEqual(await positions(), initial);
      assert.ok(await b("Undo layout").isDisabled());
      await target(1).press("Shift+Space");
      assert.equal(await b("Pin selection").getAttribute("aria-pressed"), "mixed");
      await cap("mixed-pin");
      await b("Wider").click();
      const after = await positions();
      assert.equal(after[0][2], initial[0][2]);
      assert.ok(after[1][2] > initial[1][2]);
      await b("Pin selection").click();
      assert.equal(await page.locator(".map-pin").count(), 2);
      assert.equal(await b("Pin selection").getAttribute("aria-pressed"), "true");
      await b("Pin selection").click();
      await b("Clear selection").click();
      assert.deepEqual(await selected(), []);
      await page.getByText("0 selected", { exact: true }).waitFor();
      await cap("cleared");
    },
  );
}

for (const view of ["architecture", "schema"]) {
  test(view + " · resetting positions keeps pinned geometry, including after reloading", async (t) => {
    const { page, b, target, positions, cards, cap, settle, selected } = await open(t, view);
    const initial = await positions();
    await b("Layout tools").click();
    if ((await selected()).length) await b("Clear selection").click();
    await target(0).press("Shift+ArrowRight");
    await target(0).press("Shift+ArrowDown");
    await b("Wider").click();
    await b("Pin selection").click();
    const fixed = await positions();
    assert.ok(fixed[0][0] > initial[0][0]);
    await target(1).press("Shift+ArrowDown");
    await target(1).press("Shift+ArrowDown");
    const moved = await positions();
    assert.ok(moved[1][1] > fixed[1][1]);
    await b("Default positions").click();
    const reset = await positions();
    assert.deepEqual(reset[0], fixed[0], "pinned cards stay in place");
    assert.notDeepEqual(reset[1], moved[1], "the free cards reset");
    for (const [i, [x, y, w, h]] of reset.entries())
      for (const [a, v, c, e] of reset.slice(i + 1))
        assert.ok(
          x + w <= a || a + c <= x || y + h <= v || v + e <= y,
          "no restored card overlaps a pinned card",
        );
    await b("Undo layout").click();
    assert.deepEqual(await positions(), moved);
    await b("Redo layout").click();
    assert.deepEqual(await positions(), reset);
    if (view === "architecture") {
      await b("Use project layout").click();
      assert.deepEqual((await positions())[0], fixed[0]);
    }
    await page.reload();
    await cards.first().waitFor();
    await settle();
    assert.deepEqual((await positions())[0], fixed[0]);
    await cap("pinned-reset");
  });

  test(view + " · resizing the tools keeps the focused command and its section available", async (t) => {
    const { page, b, settle } = await open(t, view);
    await b("Layout tools").click();
    await b("Horizontal layout").focus();
    await page.setViewportSize({ width: 375, height: 740 });
    await settle();
    const current = page.locator(".map-control-row:visible");
    assert.equal(await current.count(), 1);
    assert.equal(await current.getAttribute("aria-label"), "Layout");
    assert.equal(
      await page.evaluate(() => document.activeElement.getAttribute("aria-label")),
      "Horizontal layout",
    );
    await page.keyboard.press("Enter");
    await page.getByRole("dialog", { name: "Preview layout" }).waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    await settle();
    assert.equal(
      await page.evaluate(() => document.activeElement.getAttribute("aria-label")),
      "Horizontal layout",
    );
    await page.keyboard.press("Escape");
    assert.equal(await b("Layout tools").getAttribute("aria-expanded"), "false");
  });

  test(
    view + " · compact layout tools show one group, retain focus and fit at 320 with enlarged text",
    async (t) => {
      const { page, b, cap, settle } = await open(t, view);
      const panel = page.locator(".map-layout");
      const groups = panel.getByRole("button", { name: /^Layout controls · / });
      await page.setViewportSize({ width: 320, height: 740 });
      await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
      await b("Layout tools").press("Enter");
      await settle();
      await panel.evaluate((el) => el.scrollIntoView({ block: "start" }));
      await cap("compact-layout");
      assert.ok(
        await panel.evaluate((el) => el.getBoundingClientRect().height <= innerHeight),
        "one layout group should fit on screen",
      );
      await groups.press("Enter");
      const list = page.getByRole("listbox", { name: "Layout controls" });
      assert.equal(await list.getByRole("option", { selected: true }).count(), 1);
      await page.keyboard.press("Escape");
      assert.ok(await groups.evaluate((n) => document.activeElement === n));
      for (const name of [
        "Cards",
        "View",
        "Layout",
        ...(view === "architecture" ? ["Project"] : []),
        "Selection",
      ]) {
        await groups.click();
        const options = await list.boundingBox();
        assert.ok(
          options.x >= -1 &&
            options.x + options.width <= 321 &&
            options.y >= -1 &&
            options.y + options.height <= 741,
        );
        await list.getByRole("option", { name, exact: true }).click();
        const row = panel.locator(".map-control-row:visible");
        assert.equal(await row.count(), 1);
        assert.ok(await panel.evaluate((n) => n.scrollWidth <= n.clientWidth + 1));
        assert.deepEqual(
          await row.evaluate((n) => {
            const boxes = new Map(),
              bad = [];
            for (const el of n.querySelectorAll("button,.box")) {
              const r = el.getBoundingClientRect(),
                y = Math.round(r.y),
                h = Math.round(r.height);
              if (
                h < 40 ||
                r.x < 0 ||
                r.right > 321 ||
                el.scrollWidth > el.clientWidth + 1 ||
                el.scrollHeight > el.clientHeight + 1 ||
                (boxes.has(y) && boxes.get(y) !== h)
              )
                bad.push([el.textContent, h]);
              boxes.set(y, h);
            }
            return bad;
          }),
          [],
        );
        if (name === "View") {
          await b("Minimap").press("Enter");
          assert.equal(await b("Minimap").getAttribute("aria-pressed"), "true");
          await cap("compact-view");
        }
      }
      await groups.press("Escape");
      await panel.waitFor({ state: "hidden" });
      assert.ok(await b("Layout tools").evaluate((n) => document.activeElement === n));
      await page.evaluate(() => (document.documentElement.style.fontSize = ""));
      await page.setViewportSize({ width: 1120, height: 900 });
      await b("Layout tools").click();
      await settle();
      assert.equal(await groups.isVisible(), false);
      await page.emulateMedia({ forcedColors: "active" });
      await cap("selection-forced");
    },
  );
}

test("schema · moving a neighbor in the automatic lanes cannot displace a pinned module", async (t) => {
  const { b, page, positions, selected, target } = await open(t, "schema");
  await b("Layout tools").click();
  if ((await selected()).length) await b("Clear selection").click();
  const product = page.getByRole("article", { name: "product", exact: true });
  const category = page.getByRole("article", { name: "category", exact: true });
  const xy = (locator) =>
    locator.evaluate((n) => {
      const r = n.getBoundingClientRect(),
        parent = n.closest(".diagram").getBoundingClientRect();
      return [r.x - parent.x, r.y - parent.y];
    });
  assert.ok((await xy(category))[0] > (await xy(product))[0]);
  await target(0).press("Shift+Space");
  await b("Pin selection").click();
  const fixed = await xy(product);
  await category.locator(".schema-handle").press("Alt+ArrowLeft");
  assert.deepEqual(await xy(product), fixed);
  assert.equal((await positions()).length, 3);
});

for (const view of ["architecture", "schema"]) {
  test(
    view + " · an unresolved resize stays in its own tab across reload and never replaces a newer layout",
    async (t) => {
      const { page, b, cards, camera, cap, openPeer, settle } = await open(t, view);
      const peer = await openPeer();
      const remote = peer.locator(".map-viewport article .map-resize").first();
      const width = () => cards.first().evaluate((card) => card.offsetWidth);
      await page.bringToFront();
      await cards.first().locator(".map-resize").click();
      await page.locator(".map-size-dialog").getByLabel("Width (px)", { exact: true }).fill("379");
      await remote.press("ArrowRight");
      await b("Apply size").click();
      await b("Compare layouts").waitFor();
      assert.equal(await width(), 379);
      await remote.press("ArrowRight");
      const latest = await camera();
      await page.reload();
      await cards.first().waitFor({ state: "attached" });
      await settle();
      assert.equal(await width(), 379, "reload lost the unconfirmed resize");
      assert.deepEqual((await camera()).boxes, latest.boxes);
      await b("Compare layouts").click();
      await cap("recovered-layout");
      const savedWidth = await remote.evaluate((button) => button.parentElement.offsetWidth);
      const review = page.getByRole("dialog", { name: "Compare layouts" });
      assert.match(await review.innerText(), /379/);
      assert.ok((await review.innerText()).includes(String(savedWidth)));
      const theirs = view === "architecture";
      await b(theirs ? "Use saved layout" : "Replace saved layout").click();
      await settle();
      await page.reload();
      await cards.first().waitFor({ state: "attached" });
      await settle();
      assert.equal(await width(), theirs ? savedWidth : 379);
      assert.equal(await page.locator(".map-storage-error").count(), 0);
      assert.equal(
        await page.evaluate(() =>
          Object.keys(sessionStorage).some((k) => k.startsWith("kimepop.layout-recovery.")),
        ),
        false,
      );
    },
  );

  test(
    view +
      " · a blocked placement survives a same-tab visit without a silent write or changing the saved draft",
    async (t) => {
      const { page, b, target, positions, camera, cap, settle } = await open(t, view);
      const original = await camera();
      await page.evaluate(() => {
        const write = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
          if (this === localStorage && key.startsWith("kimepop.camera.1."))
            throw new DOMException("Full", "QuotaExceededError");
          return write.call(this, key, value);
        };
      });
      await target(0).press("Shift+ArrowRight");
      await target(0).press("Shift+ArrowDown");
      await settle();
      const pending = await positions();
      assert.deepEqual((await camera()).boxes, original.boxes);
      await b("Retry layout save").waitFor();
      const url = page.url();
      await page.goto(new URL("/?view=modules", url).href);
      await page.goto(url);
      await target(0).waitFor({ state: "attached" });
      await settle();
      assert.deepEqual(await positions(), pending, "recover this tab’s placement");
      assert.deepEqual((await camera()).boxes, original.boxes, "do not replay the write on load");
      await cap("recovered-placement");
      await b("Retry layout save").click();
      await settle();
      assert.notDeepEqual((await camera()).boxes, original.boxes);
      assert.equal(await page.locator(".map-storage-error").count(), 0);
      await page.reload();
      await target(0).waitFor({ state: "attached" });
      await settle();
      assert.deepEqual(await positions(), pending);
      assert.equal(await page.locator(".map-storage-error").count(), 0);
    },
  );
}

test("a saved layout confirmation leaves the full-screen control reachable on return", async (t) => {
  const { page, b, target, cap, settle } = await open(t, "architecture");
  await page.setViewportSize({ width: 320, height: 480 });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "200%";
  });
  await b("Enter full screen").click();
  await page.evaluate(() => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (this === localStorage && key.startsWith("kimepop.camera.1."))
        throw new DOMException("Full", "QuotaExceededError");
      return write.call(this, key, value);
    };
    window.allowLayout = () => {
      Storage.prototype.setItem = write;
    };
  });
  await target(0).press("Shift+ArrowRight");
  await b("Retry layout save").waitFor();
  await page.evaluate(() => window.allowLayout());
  await b("Retry layout save").click();
  await b("Exit full screen").click();
  await settle();
  await cap("saved-return");
  const saved = page.getByText("Layout saved in this browser.", { exact: true });
  assert.ok(await saved.isVisible());
  const r = await saved.boundingBox();
  const button = b("Enter full screen");
  const a = await button.boundingBox();
  assert.ok(await button.evaluate((n) => n === document.activeElement));
  assert.ok(
    a.y + a.height <= r.y || r.y + r.height <= a.y || a.x + a.width <= r.x || r.x + r.width <= a.x,
    "saved notice covers the focused control",
  );
  assert.ok(
    await button.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    }),
  );
});

test("a read-only visit with storage full never traps navigation, but an unprotected move warns until a retry", async (t) => {
  const { page, b, target, camera, settle } = await open(t, "architecture");
  const before = await camera();
  await page.addInitScript(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (/^kimepop\.(camera|layout-recovery)\./.test(key))
        throw new DOMException("Full", "QuotaExceededError");
      return set.call(this, key, value);
    };
    window.enableSaving = () => {
      Storage.prototype.setItem = set;
    };
  });
  await page.reload();
  await target(0).waitFor({ state: "attached" });
  await settle();
  const warned = () =>
    page.evaluate(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
  await b("Zoom in").click();
  await settle();
  assert.equal(await warned(), false, "zoom alone never blocks a departure");
  await target(0).press("Shift+ArrowRight");
  await settle();
  assert.equal(await warned(), true, "a change stored only in memory needs a warning");
  assert.deepEqual((await camera()).boxes, before.boxes);
  await page.evaluate(() => window.enableSaving());
  await b("Retry layout save").click();
  await settle();
  assert.equal(await warned(), false);
  assert.notDeepEqual((await camera()).boxes, before.boxes);
});
