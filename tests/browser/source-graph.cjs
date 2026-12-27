const test = require("node:test");
const { verifyMinimap } = require("./fixture-minimap.cjs");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { browserType, fullTab } = require("./fixture-engine.cjs");
const { fixture } = require("../fixtures/source-graph.cjs");
for (const go of [false, true]) {
  const runtime = go ? "Go" : "Node";
  test(
    runtime +
      " validates saved files, downloads the exact public relationship graph and rejects an out-of-date export",
    { timeout: 160000 },
    async (t) => {
      const f = fixture(t, go);
      const { origin, session } = await f.open();
      const browser = await browserType.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({
        viewport: { width: 1440, height: 950 },
        acceptDownloads: true,
        reducedMotion: "reduce",
      });
      page.setDefaultTimeout(22500);
      const errors = [],
        requests = [],
        downloads = [];
      page.on("pageerror", (e) => errors.push(e.name));
      page.on("request", (r) => {
        if (r.url().endsWith("/source/graph")) requests.push(r.postDataJSON());
        if (/\/(apply|review|generate)$/.test(r.url())) errors.push("unexpected write path");
      });
      page.on("download", (d) => downloads.push(d));
      const url = origin + "/?view=overview#project=" + session;
      const button = (name, root = page) => root.getByRole("button", { name, exact: true }).first();
      const tools = page.getByRole("dialog", { name: "Project tools", exact: true });
      const open = button("Validate & export graph", tools);
      const report = page.getByRole("dialog", { name: "Saved module graph", exact: true });
      const save = button("Download DOT", report);
      const shot = async (name) => {
        if (process.env.KP_EVIDENCE)
          await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, runtime + "-" + name + ".png") });
      };
      const fits = async () => {
        const text = await report.innerText();
        assert.ok(!/accessToken|sessionToken/.test(text) && !text.includes(f.marker));
        assert.ok(
          await report.evaluate((el) => {
            const style = getComputedStyle(el);
            const buttons = [...el.querySelectorAll("button")]
              .filter((b) => b.offsetWidth)
              .map((b) => b.getBoundingClientRect());
            return (
              new Set(["Top", "Right", "Bottom", "Left"].map((s) => style["border" + s + "Width"])).size ===
                1 &&
              [
                document.documentElement,
                el,
                ...el.querySelectorAll("header, .body, footer,pre,button"),
              ].every((n) => n.scrollWidth <= n.clientWidth + 1) &&
              buttons.every(
                (a) =>
                  a.left >= -1 &&
                  a.right <= innerWidth + 1 &&
                  buttons.every((b) => Math.abs(a.top - b.top) > 1 || b.height === a.height),
              )
            );
          }),
          "Uniform frame, no horizontal overflow, equal live control heights",
        );
      };
      await page.goto(url);
      await button("Project tools").press("Enter");
      await tools.waitFor();
      if (!(await open.count())) await shot("before");
      assert.equal(await open.count(), 1, "The service has a non-writing declaration and relationship check");
      await open.press("Enter");
      await report.getByText("No saved modules yet", { exact: true }).waitFor();
      assert.equal(await save.count(), 0);
      assert.equal(await button("Diagram", report).count(), 0);
      await shot("empty");
      await page.keyboard.press("Escape");
      await report.waitFor({ state: "hidden" });
      assert.ok(await open.evaluate((b) => b === document.activeElement));
      await page.keyboard.press("Escape");
      f.modules();
      const expected = f.run("graph", "--dot");
      f.redact();
      await page.reload();
      await button("Project tools").click();
      await open.click();
      await save.waitFor();
      await report.getByText("Declaration check passed", { exact: true }).waitFor();
      assert.match(await report.innerText(), /2 modules.+1 relationship/);
      const preview = report.locator("pre");
      assert.equal(await preview.textContent(), expected);
      for (const [width, colorScheme, forcedColors, size] of [
        [1440, "light", "none", 100],
        [768, "dark", "none", 100],
        [768, "light", "active", 100],
        [320, "dark", "none", 200],
      ]) {
        await page.setViewportSize({ width, height: width === 320 ? 720 : 930 });
        await page.emulateMedia({ colorScheme, forcedColors, reducedMotion: "reduce" });
        await page.evaluate((size) => (document.documentElement.style.fontSize = size + "%"), size);
        await fits();
        await shot("graph-" + width + "-" + (forcedColors === "active" ? "forced" : colorScheme));
      }
      const download = page.waitForEvent("download");
      await save.press("Enter");
      const file = await download;
      assert.equal(file.suggestedFilename(), "modules.dot");
      assert.equal(fs.readFileSync(await file.path(), "utf8"), expected);
      fs.appendFileSync(f.spec("category"), "\n");
      await save.click();
      await report.getByRole("alert").waitFor();
      assert.equal(await report.getByRole("button", { name: "Check again" }).count(), 0);
      assert.match(await report.getByRole("alert").innerText(), /reopen the service/i);
      assert.ok(
        await report
          .getByRole("alert")
          .evaluate((el) => el === document.activeElement && el.getBoundingClientRect().top < innerHeight),
        "A narrow stale-source warning puts keyboard focus on visible recovery guidance",
      );
      assert.equal(await save.count(), 0);
      assert.equal(await preview.count(), 0);
      assert.equal(downloads.length, 1);
      assert.equal(requests.length, 4);
      assert.ok(
        requests.every((r) => Object.keys(r).join() === "revision" && typeof r.revision === "string"),
      );
      assert.equal(requests[1].revision, requests[3].revision);
      await shot("stale");
      await page.keyboard.press(fullTab);
      assert.ok(await button("Back to tools", report).evaluate((el) => el === document.activeElement));
      await page.keyboard.press("Escape");
      await report.waitFor({ state: "hidden" });
      assert.ok(await open.evaluate((b) => b === document.activeElement));
      // The stale warning has its own return action, separate from the regular footer.
      await open.click();
      await report.getByRole("alert").getByText(/reopen the service/i).waitFor();
      await button("Back to tools", report).click();
      await report.waitFor({ state: "hidden" });
      assert.ok(await open.evaluate((b) => b === document.activeElement));
      assert.equal(requests.length, 5);
      assert.deepEqual(requests[4], requests[3]);
      assert.equal(downloads.length, 1);
      assert.equal(page.url(), url);
      assert.deepEqual(errors, []);
    },
  );
}

for (const go of [false, true]) {
  const runtime = go ? "Go" : "Node";
  test(
    runtime + " explores the saved public graph without changing source or the exported DOT",
    { timeout: 160000 },
    async (t) => {
      const f = fixture(t, go);
      f.modules();
      const expected = f.run("graph", "--dot");
      f.redact();
      const { origin, session } = await f.open();
      const browser = await browserType.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width: 1440, height: 950 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(22500);
      const errors = [],
        requests = [];
      page.on("pageerror", (e) => errors.push(e.name));
      page.on("request", (r) => {
        if (r.url().endsWith("/source/graph")) requests.push(r.postDataJSON());
        if (/\/(apply|review|generate)$/.test(r.url())) errors.push("unexpected write path");
      });
      const shot = async (name) => {
        if (process.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(process.env.KP_EVIDENCE, runtime + "-diagram-" + name + ".png"),
          });
      };
      await page.goto(origin + "/?view=overview#project=" + session);
      const report = page.getByRole("dialog", { name: "Saved module graph", exact: true });
      const button = (name, root = report) => root.getByRole("button", { name, exact: true });
      await button("Project tools", page).click();
      await button("Validate & export graph", page).click();
      await report.getByText("Declaration check passed", { exact: true }).waitFor();
      assert.equal(await report.locator("pre").textContent(), expected);
      assert.equal(await report.locator(".map-viewport").count(), 0, "The canvas loads on request");
      await shot("dot");
      const show = button("Diagram");
      assert.equal(await show.count(), 1, "A saved public graph offers an interactive diagram");
      const board = report.getByRole("region", { name: "Saved relationships" });
      const grip = button("Move category"),
        resize = button("Resize category");
      const card = (name) => board.getByRole("article", { name, exact: true });
      const pos = (name = "category") =>
        card(name).evaluate((c) => [c.offsetLeft, c.offsetTop, c.offsetWidth, c.offsetHeight]);
      const settle = () =>
        page.evaluate(
          () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
        );
      const drag = async (element, dx, dy, cancel = false) => {
        const b = await element.boundingBox();
        const x = b.x + b.width / 2,
          y = b.y + b.height / 2;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + dx, y + dy, { steps: 8 });
        if (cancel) await page.keyboard.press("Escape");
        await page.mouse.up();
        await settle();
      };
      await show.press("Enter");
      await grip.waitFor();
      await settle();
      assert.equal(await show.getAttribute("aria-pressed"), "true");
      assert.equal(await board.getByRole("article").count(), 2);
      assert.ok(!(await board.innerText()).includes(f.marker));
      assert.doesNotMatch(await board.innerText(), /accessToken|sessionToken/);
      const wire = () => board.locator("path[data-link]").first().getAttribute("d");
      const original = await pos(),
        other = await pos("product"),
        initialWire = await wire();
      // A direct grip click selects just that card, even within a previous group.
      await grip.click();
      await button("Move product").press("Shift+Space");
      assert.equal(await board.locator(".map-selected").count(), 2);
      await grip.click();
      assert.deepEqual(await board.locator(".map-selected").evaluateAll(cards =>
        cards.map(c => c.getAttribute("aria-label"))), ["category"]);
      assert.deepEqual(await pos(), original);
      assert.deepEqual(await pos("product"), other);
      await drag(grip, 14, 39);
      const moved = await pos();
      assert.ok(moved[0] > original[0] && moved[1] > original[1], "Drag moves a public module");
      assert.deepEqual(await pos("product"), other);
      assert.notEqual(await wire(), initialWire, "The relationship follows its module");
      await drag(grip, 30, 20, true);
      assert.deepEqual(await pos(), moved, "Cancel restores the previous position");
      await drag(resize, 23, 24);
      const resized = await pos();
      assert.ok(resized[2] > moved[2] && resized[3] > moved[3], "The saved graph supports two-axis resizing");
      await grip.press("Shift+ArrowDown");
      await resize.press("ArrowRight");
      await settle();
      const edited = await pos();
      assert.equal(edited[1], resized[1] + 16);
      assert.equal(edited[2], resized[2] + 16);
      const boardScroll = () => board.locator(".map-viewport").evaluate((v) => [v.scrollLeft, v.scrollTop]);
      const scrollBefore = await boardScroll();
      await grip.focus();
      await page.keyboard.down("Space");
      await drag(grip, -23, -18);
      await page.keyboard.up("Space");
      const afterPan = await pos();
      const scrollAfter = await boardScroll();
      await grip.press("Control+z");
      await settle();
      const afterUndo = await pos();
      assert.deepEqual(
        {
          panned: scrollAfter.some((v, i) => v !== scrollBefore[i]),
          unchanged: JSON.stringify(afterPan) === JSON.stringify(edited),
          widthAfterUndo: afterUndo[2],
        },
        { panned: true, unchanged: true, widthAfterUndo: resized[2] },
        "Space pans over the card and Ctrl+Z only undoes its last resize",
      );
      await grip.press("Control+Shift+z");
      await settle();
      assert.deepEqual(await pos(), edited);
      await shot("moved");
      await button("Layout tools").click();
      await button("Move product").press("Shift+Space");
      await button("Resize selection").click();
      const group = page.getByRole("dialog", { name: "Resize selection" });
      await group.getByLabel("Width (px)").fill("274");
      await shot("resize-selection");
      await button("Resize 2 cards", group).click();
      await settle();
      assert.equal((await pos())[2], 274);
      assert.equal((await pos("product"))[2], 274);
      await button("Undo layout").click();
      await settle();
      assert.deepEqual(await pos(), edited);
      assert.deepEqual(await pos("product"), other);
      await button("Move product").press("Shift+Space");
      await verifyMinimap({ page, root: board, settle, shot, position: pos });
      await button("Full screen").click();
      assert.equal(await button("Layout tools").getAttribute("aria-expanded"), "false");
      await settle();
      const bounds = await report.locator(".map-full").boundingBox();
      assert.ok(
        bounds.width >= 1438 && bounds.height >= 948,
        "Full screen fills the viewport beyond the drawer",
      );
      await shot("full");
      await grip.press("Escape");
      assert.equal(await report.locator(".map-full").count(), 0);
      await board.getByRole("searchbox").fill("prod");
      await board.getByRole("searchbox").press("ArrowDown");
      await page.keyboard.press("Escape");
      await settle();
      assert.ok(await board.isVisible(), "Dismissing search results leaves the graph open");
      assert.ok(await board.getByRole("searchbox").evaluate((el) => document.activeElement === el));
      await board.getByRole("searchbox").fill("product");
      await board.getByRole("searchbox").press("Enter");
      await settle();
      assert.ok(await button("Move product").evaluate((b) => b === document.activeElement));
      await button("Back to previous view").click();
      assert.ok(await button("Back to previous view").isDisabled());
      await button("DOT").click();
      assert.equal(await board.count(), 0);
      assert.equal(await report.locator("pre").textContent(), expected);
      await show.click();
      await grip.waitFor();
      await settle();
      assert.deepEqual(
        await pos(),
        edited,
        "The diagram remembers only this saved revision's personal layout",
      );
      for (const [width, colorScheme, forcedColors, zoom] of [
        [768, "dark", "none", 100],
        [768, "light", "active", 100],
        [320, "dark", "none", 200],
      ]) {
        await page.setViewportSize({ width, height: width === 320 ? 720 : 930 });
        await page.emulateMedia({ colorScheme, forcedColors, reducedMotion: "reduce" });
        await page.evaluate((n) => (document.documentElement.style.fontSize = n + "%"), zoom);
        await settle();
        const geometry = await report.evaluate((d) => {
          const bar = d.querySelector(".map-bar");
          const controls = [...bar.querySelectorAll(":scope > button, .map-find input")].filter(
            (b) => b.offsetWidth,
          );
          const viewport = d.querySelector(".map-viewport").getBoundingClientRect();
          const footer = d.querySelector("footer").getBoundingClientRect();
          const header = d.querySelector(".flow-card header");
          const divider = getComputedStyle(header, "::after");
          return {
            divider:
              getComputedStyle(header).boxShadow !== "none" ||
              (parseFloat(divider.height) === 1 &&
                Math.abs(parseFloat(divider.width) - header.offsetWidth) <= 1),
            fits: [d, bar, ...d.querySelectorAll(":scope > header, :scope > footer, .graph-options")].every(
              (n) => n.scrollWidth <= n.clientWidth + 1,
            ),
            heights: [...new Set(controls.map((b) => b.offsetHeight))],
            action: d.querySelector("footer .primary").getBoundingClientRect().bottom <= innerHeight,
            viewport: Math.min(footer.top, viewport.bottom) - Math.max(0, viewport.top),
          };
        });
        t.diagnostic([width, colorScheme, forcedColors, zoom].join(" ") + " " + JSON.stringify(geometry));
        await shot("width-" + width + "-" + (forcedColors === "active" ? "forced" : colorScheme));
        assert.ok(
          geometry.divider &&
            geometry.fits &&
            geometry.action &&
            geometry.viewport >= 180 &&
            geometry.heights.length === 1,
          JSON.stringify({ width, geometry }),
        );
      }
      await button("Graph view · Diagram").press("Enter");
      await page.getByRole("option", { name: "DOT", exact: true }).press("Enter");
      await button("Graph view · DOT").waitFor();
      await shot("compact");
      const save = button("Download DOT");
      assert.ok(
        await save.evaluate((b) => b.getBoundingClientRect().bottom <= innerHeight),
        "Download remains reachable at 320px and 200% text",
      );
      const file = page.waitForEvent("download");
      await save.press("Enter");
      assert.equal(fs.readFileSync(await (await file).path(), "utf8"), expected);
      fs.appendFileSync(f.spec("category"), "\n");
      await button("Graph view · DOT").click();
      await page.getByRole("option", { name: "Diagram", exact: true }).click();
      await report.getByRole("alert").waitFor();
      assert.equal(await board.count(), 0, "A changed revision cannot open the previous diagram");
      assert.equal(await report.locator(".delivery-choices").count(), 0);
      assert.equal(await save.count(), 0);
      assert.equal(requests.length, 5);
      assert.ok(
        requests.every((r) => Object.keys(r).join() === "revision" && r.revision === requests[0].revision),
      );
      assert.deepEqual(errors, []);
    },
  );
}

for (const go of [false, true]) {
  test((go ? "Go" : "Node") + " retries a graph read and reveals every field on a shared arrow", async (t) => {
    const f = fixture(t, go);
    const { origin, session } = await f.open();
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 768, height: 930 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(18000);
    const errors = [], requests = [];
    page.on("pageerror", (e) => errors.push(e.name));
    page.on("request", (r) => {
      if (r.url().endsWith("/source/graph")) requests.push(r.postDataJSON());
      if (/\/(apply|review|generate)$/.test(r.url())) errors.push("unexpected write");
    });
    const button = (name) => page.getByRole("button", { name, exact: true });
    const launch = button("Validate & export graph");
    const report = page.getByRole("dialog", { name: "Saved module graph" });
    const openTools = async () => {
      await button("Project navigation").press("Enter");
      await button("Project tools").press("Enter");
    };
    const back = async () => {
      await button("Back to tools").press("Enter");
      await report.waitFor({ state: "hidden" });
      assert.ok(await launch.evaluate((el) => el === document.activeElement));
    };
    await page.goto(origin + "/?view=overview#project=" + session);
    await openTools();
    await page.route("**/source/graph", (route) => route.abort("failed"), { times: 1 });
    await launch.press("Enter");
    await report.getByRole("alert").waitFor();
    assert.equal(await button("Download DOT").count(), 0);
    await button("Check again").press("Enter");
    await report.getByText("No saved modules yet", { exact: true }).waitFor();
    assert.equal(requests.length, 2);
    assert.deepEqual(requests[1], requests[0]);
    await back();
    await page.keyboard.press("Escape");

    f.run("m", "category", "-f", "title:string!");
    const fields = Array.from({ length: 14 }, (_, i) => "owner" + String(i + 1).padStart(2, "0"));
    f.run("m", "product", "-f", fields.map((name) => name + ":ref(category)").join(","));
    const before = fs.readFileSync(f.spec("product"));
    await page.reload();
    await openTools();
    await launch.press("Enter");
    await button("Diagram").press("Enter");
    const board = report.getByRole("region", { name: "Saved relationships" });
    const links = board.getByRole("button", { name: /^owner\d+ → category$/ });
    const more = button("More links · 2");
    await more.waitFor();
    assert.equal(await links.count(), 12);
    await more.press("Enter");
    assert.equal(await links.count(), 14);
    assert.equal(await more.count(), 0);
    assert.ok(await links.nth(12).evaluate((el) => el === document.activeElement));
    assert.equal(await board.locator("path[data-link]").count(), 1);
    await links.last().press("Enter");
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Move category");
    await back();
    assert.deepEqual(fs.readFileSync(f.spec("product")), before);
    assert.deepEqual(errors, []);
  });
}

test("Node maps every saved public module beyond the 60-line DOT preview", { timeout: 160000 }, async (t) => {
  const f = fixture(t, false);
  f.modules();
  for (let i = 1; i <= 35; i++) {
    const name = "source" + String(i).padStart(2, "0");
    f.write(name, { name, fields: { owner: { type: "ref", to: "category" } } });
  }
  const expected = f.run("graph", "--dot");
  f.redact();
  const { origin, session } = await f.open();
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 930 }, reducedMotion: "reduce" });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.name));
  await page.goto(origin + "/?view=overview#project=" + session);
  const button = (name, root = page) => root.getByRole("button", { name, exact: true });
  await button("Project tools").click();
  await button("Validate & export graph").click();
  const report = page.getByRole("dialog", { name: "Saved module graph" });
  await report.getByText("Declaration check passed", { exact: true }).waitFor();
  assert.equal(
    await report.locator("pre").textContent(),
    expected.trimEnd().split("\n").slice(0, 60).join("\n"),
  );
  await button("DOT", report).press("ArrowRight");
  const board = report.getByRole("region", { name: "Saved relationships" });
  await board.locator("path[data-link]").first().waitFor({ state: "attached" });
  assert.equal(await board.getByRole("article").count(), 37);
  assert.equal(await board.locator("path[data-link]").count(), 36);
  assert.doesNotMatch(await board.innerText(), /accessToken|sessionToken/);
  const search = board.getByRole("searchbox");
  await search.fill("source35");
  await search.press("Enter");
  const last = board.getByRole("article", { name: "source35" });
  await button("owner → category", last).click();
  assert.ok(await button("Move category", board).evaluate((el) => el === document.activeElement));
  await button("Back to previous view", board).click();
  assert.ok(await last.evaluate((el) => el.classList.contains("map-selected")));
  if (process.env.KP_EVIDENCE)
    await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "Node-dense.png") });
  const file = page.waitForEvent("download");
  await button("Download DOT", report).click();
  assert.equal(fs.readFileSync(await (await file).path(), "utf8"), expected);
  fs.appendFileSync(f.spec("category"), "\n");
  await button("Download DOT", report).click();
  await report.getByRole("alert").waitFor();
  assert.equal(await board.count(), 0, "A stale download retires the active diagram");
  assert.equal(await report.locator(".saved-board").count(), 0);
  assert.deepEqual(errors, []);
});
