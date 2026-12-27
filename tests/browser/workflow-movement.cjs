// Layout changes belong to the inspected status in this project and module.
// Exercises the real saved design and mounted transition editor on both runtimes.
const test = require("node:test");
const { verifyMinimap } = require("./fixture-minimap.cjs");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const host = require("../../gui/server");
const { browserType } = require("./fixture-engine.cjs");

function fixture(runtime) {
  return {
    name: "warehouse",
    version: 1,
    runtime,
    database: "postgres",
    nodeDatabase: "sqlite",
    enterprise: false,
    modules: ["product", "supplier"].map((name) => ({
      name,
      domain: "",
      statuses: ["draft", "active", "archived"],
      fields: [{ name: "label", type: "string", arg: "", array: false, required: false }],
    })),
  };
}
for (const runtime of ["go", "node"])
  test(
    runtime + " workflow map moves and resizes unique statuses while preserving the editor and saved paths",
    { timeout: 125000 },
    async (t) => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-workflow-map-"));
      const previous = process.env.KIMEPOP_GUI_HOME;
      process.env.KIMEPOP_GUI_HOME = tmp;
      const server = await host({ port: 0, chooseFolder: null });
      const browser = await browserType.launch();
      t.after(async () => {
        await browser.close();
        await server.close();
        if (previous === undefined) delete process.env.KIMEPOP_GUI_HOME;
        else process.env.KIMEPOP_GUI_HOME = previous;
        fs.rmSync(tmp, { recursive: true, force: true });
      });
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(16000);
      const errors = [];
      page.on("pageerror", () => errors.push("Uncaught error"));
      await page.addInitScript((d) => {
        if (!localStorage.getItem("kimepop.design.1"))
          localStorage.setItem("kimepop.design.1", JSON.stringify(d));
      }, fixture(runtime));
      const url = "http://127.0.0.1:" + server.address().port + "/?view=workflow&module=";
      const button = (name, root = page) => root.getByRole("button", { name, exact: true }).first();
      const diagram = page.getByRole("region", { name: "Workflow diagram" });
      const card = (name) => diagram.getByRole("article", { name, exact: true });
      const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")));
      const controlsAlign = async () => {
        const heights = await diagram.locator(".map-bar").evaluate((bar) => {
          const rows = {};
          for (const control of bar.querySelectorAll("button,input")) {
            const { top, height } = control.getBoundingClientRect();
            if (height) (rows[Math.round(top)] ??= []).push(height);
          }
          return Object.values(rows);
        });
        for (const row of heights) assert.equal(new Set(row).size, 1, "Toolbar controls have equal heights");
      };
      const settle = () =>
        page.evaluate(async () => {
          await document.fonts.ready;
          for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame);
        });
      const capture = async (label) => {
        if (process.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(process.env.KP_EVIDENCE, "workflow-map-" + runtime + "-" + label + ".png"),
          });
      };
      const position = (name = "draft") =>
        card(name).evaluate((e) => [e.offsetLeft, e.offsetTop, e.offsetWidth, e.offsetHeight]);
      const drag = async (handle, dx, dy, cancel = false) => {
        await handle.scrollIntoViewIfNeeded();
        const rect = await handle.boundingBox();
        const x = rect.x + rect.width / 2,
          y = rect.y + rect.height / 2;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + dx, y + dy, { steps: 8 });
        if (cancel) await page.keyboard.press("Escape");
        await page.mouse.up();
        await settle();
      };
      await page.goto(url + "product");
      await button("Follow draft to active", diagram).waitFor();
      await settle();
      await capture("initial");
      await controlsAlign();
      assert.equal(
        await diagram.getByRole("article").count(),
        3,
        "Show one movable card per status, including two-way paths",
      );
      assert.equal(await diagram.locator("path[data-link]").count(), 4);
      const compact = (w) =>
        page.evaluate((n) => (document.documentElement.style.fontSize = n === 320 ? "200%" : ""), w);
      await page.setViewportSize({ width: 320, height: 700 });
      await compact(320);
      await settle();
      await page.locator("#editor").evaluate((e) => (e.scrollTop = 0));
      await capture("narrow-start");
      const mobileTitle = await card("draft").locator("header").boundingBox();
      assert.ok(mobileTitle.y + mobileTitle.height <= 700, JSON.stringify(mobileTitle));
      await page.setViewportSize({ width: 1440, height: 900 });
      await compact(1440);
      await settle();
      const data = await saved();
      const initial = await position();
      const adjacent = await position("active");
      const grip = button("Move draft", diagram),
        handle = button("Resize draft", diagram);
      const wire = () => diagram.locator("path[data-link]").first().getAttribute("d");
      const beforeWire = await wire();
      await drag(card("active").locator("header strong"), 10, 14);
      assert.ok((await position("active"))[1] > adjacent[1], "The title is a drag handle");
      await button("Undo layout", diagram).click();
      await settle();
      assert.deepEqual(await position("active"), adjacent);
      await drag(grip, 12, 32);
      const moved = await position();
      assert.ok(
        moved[0] > initial[0] && moved[1] > initial[1],
        "The status grip moves the selected card on both axes",
      );
      assert.deepEqual(await position("active"), adjacent, "A single drag preserves unselected neighbours");
      assert.ok(
        Math.abs(moved[0] - initial[0] - 12) <= 8 && Math.abs(moved[1] - initial[1] - 32) <= 8,
        JSON.stringify({ initial, moved }),
      );
      assert.notEqual(await wire(), beforeWire);
      await drag(handle, 12, 31);
      const resized = await position();
      assert.ok(resized[2] > moved[2] && resized[3] > moved[3], "The corner handle resizes both dimensions");
      await capture("resized");
      await handle.press("ArrowDown");
      await settle();
      assert.equal((await position())[3], resized[3] + 16, "Keyboard size changes use board pixels");
      await button("Undo layout", diagram).click();
      await settle();
      assert.deepEqual(await position(), resized);
      await drag(grip, 14, -18, true);
      assert.deepEqual(await position(), resized, "Escape cancels a drag");
      await button("Layout tools", diagram).click();
      await button("Undo layout", diagram).click();
      assert.deepEqual(await position(), moved);
      await button("Redo layout", diagram).click();
      assert.deepEqual(await position(), resized);
      await button("Pin selection", diagram).click();
      await grip.press("Shift+ArrowRight");
      await settle();
      assert.deepEqual(await position(), resized, "Pinned statuses stay in place");
      await button("Pin selection", diagram).click();
      await grip.press("Shift+ArrowRight");
      await settle();
      const shifted = await position();
      assert.ok(shifted[0] > resized[0]);
      await button("Move active", diagram).press("Shift+Space");
      await button("Resize selection", diagram).click();
      const group = page.getByRole("dialog", { name: "Resize selection" });
      await group.getByLabel("Width (px)").fill("306");
      await capture("resize-selection");
      await button("Resize 2 cards", group).click();
      await settle();
      assert.equal((await position())[2], 306);
      assert.equal((await position("active"))[2], 306);
      await button("Undo layout", diagram).click();
      await settle();
      assert.deepEqual(await position(), shifted);
      assert.deepEqual(await position("active"), adjacent);
      await button("Move active", diagram).press("Shift+Space");
      await verifyMinimap({ page, root: diagram, settle, shot: capture, position });
      await button("Layout tools", diagram).click();
      assert.deepEqual(await saved(), data, "Moving cards cannot rewrite the workflow");
      await page.reload();
      await grip.waitFor();
      await settle();
      assert.deepEqual(await position(), shifted);
      await handle.press("Enter");
      const size = page.getByRole("dialog", { name: "Resize draft" });
      const widthField = size.getByLabel("Width (px)");
      const heightField = size.getByLabel("Height (px)");
      await widthField.fill("199");
      await heightField.fill("144");
      await button("Apply size", size).click();
      assert.equal(await widthField.getAttribute("aria-invalid"), "true");
      assert.equal(await heightField.inputValue(), "144");
      assert.deepEqual(await position(), shifted);
      await widthField.fill("200");
      assert.equal(await widthField.getAttribute("aria-invalid"), null);
      await button("Apply size", size).click();
      await settle();
      assert.deepEqual((await position()).slice(2), [200, 144]);
      await capture("minimum");
      assert.ok(
        await button("Edit paths", diagram).evaluate((el) => {
          const bounds = el.parentElement.getBoundingClientRect();
          const rect = el.getBoundingClientRect();
          return rect.top >= bounds.top && rect.bottom <= bounds.bottom;
        }),
        "At minimum size, keep the entire action visible before any scrolling",
      );
      await button("Edit paths", diagram).focus();
      await page.keyboard.press("Enter");
      await button("Save transitions").waitFor();
      await page.keyboard.press("Escape");
      await button("Undo layout", diagram).click();
      await settle();
      assert.deepEqual(await position(), shifted);
      await button("Layout tools", diagram).click();
      await button("Full screen", diagram).click();
      assert.equal(await button("Layout tools", diagram).getAttribute("aria-expanded"), "false");
      await button("Layout tools", diagram).click();
      await button("Collapse or expand", diagram).click();
      await button("Layout tools", diagram).click();
      await settle();
      assert.equal(await button("Edit paths", diagram).isVisible(), false);
      await button("Follow draft to active", diagram).press("Enter");
      await button("Inspect status · active").waitFor();
      await settle();
      assert.ok(await button("Edit paths").evaluate((e) => document.activeElement === e));
      const fullscreen = await diagram.locator(".map-full").boundingBox();
      assert.ok(fullscreen.width >= 1438 && fullscreen.height >= 898, JSON.stringify(fullscreen));
      assert.notDeepEqual(await position(), shifted, "Each inspected status owns its layout");
      await button("Follow active to draft").click();
      await settle();
      assert.deepEqual(await position(), shifted);
      assert.ok(await button("Edit paths", diagram).evaluate((e) => e === document.activeElement));
      await page.keyboard.press("Escape");
      assert.equal(await diagram.locator(".map-full").count(), 0);
      await page.goto(url + "supplier");
      await grip.waitFor();
      await settle();
      assert.deepEqual(await position(), initial, "The second module uses its own layout");
      await page.goto(url + "product");
      await grip.waitFor();
      await settle();
      assert.deepEqual(await position(), shifted);
      await button("Edit paths", diagram).click();
      await page.getByRole("checkbox", { name: "archived", exact: true }).uncheck();
      await button("Save transitions").click();
      await button("Follow draft to active", diagram).waitFor();
      await button("Inspect archived before draft", diagram).waitFor();
      await settle();
      assert.equal(await button("Follow draft to archived").count(), 0);
      assert.deepEqual((await saved()).modules[0].behavior.transitions.draft, ["active"]);
      assert.equal(await diagram.locator("path[data-link]").count(), 3);
      for (const width of [768, 320]) {
        await page.setViewportSize({ width, height: width === 320 ? 700 : 900 });
        await page.emulateMedia({ colorScheme: "dark", forcedColors: width === 320 ? "active" : "none" });
        await compact(width);
        await settle();
        await diagram.evaluate((e) => e.scrollIntoView({ block: "start" }));
        await capture(String(width));
        await controlsAlign();
        const overflow = await diagram.evaluate((e) => {
          const editor = document.querySelector("#editor");
          return {
            diagram: e.scrollWidth - e.clientWidth,
            editor: editor.scrollWidth - editor.clientWidth,
            document: document.documentElement.scrollWidth - innerWidth,
          };
        });
        assert.ok(
          overflow.diagram <= 1 && overflow.editor <= 1 && overflow.document <= 0,
          JSON.stringify(overflow),
        );
        const header = await card("draft").locator("header").boundingBox();
        const viewport = await diagram.locator(".map-viewport").boundingBox();
        assert.ok(
          header.x >= viewport.x &&
            header.x + Math.min(header.width, viewport.width - 10) <= viewport.x + viewport.width,
          JSON.stringify({ header, viewport }),
        );
        await button("Inspect status · draft", diagram).press("Enter");
        await page.keyboard.press("Escape");
        assert.ok(
          await button("Inspect status · draft", diagram).evaluate((e) => document.activeElement === e),
        );
      }
      await button("Inspect archived before draft", diagram).press("Enter");
      await button("Inspect status · archived").waitFor();
      await settle();
      assert.ok(await button("Edit paths", diagram).evaluate((e) => document.activeElement === e));
      // A second project with the same module and status names must not
      // inherit saved positions, selection or dimensions from the first.
      const other = fixture(runtime);
      other.name = "dispatch";
      await page.evaluate((d) => localStorage.setItem("kimepop.design.1", JSON.stringify(d)), other);
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.emulateMedia({ forcedColors: "none" });
      await page.reload();
      await grip.waitFor();
      await settle();
      assert.deepEqual(await position(), initial, "Project layouts are isolated");
      other.modules[0].statuses.push("waiting", "approved", "declined", "published");
      await page.evaluate((d) => localStorage.setItem("kimepop.design.1", JSON.stringify(d)), other);
      await page.reload();
      const search = diagram.getByRole("searchbox", { name: "Search workflow statuses" });
      await search.waitFor();
      const many = await saved();
      await search.fill("publ");
      await search.press("ArrowDown");
      await page.keyboard.press("Enter");
      await button("Inspect status · published", diagram).waitFor();
      await settle();
      assert.equal(await diagram.getByRole("article").count(), 7);
      assert.ok(await button("Edit paths", diagram).evaluate((e) => document.activeElement === e));
      await capture("search");
      const selection = card("published");
      await button("Zoom in", diagram).click();
      await settle();
      assert.equal(await diagram.locator(".map-scale").textContent(), "120%");
      const canvasPosition = await position("published");
      const screenPosition = await selection.boundingBox();
      await button("Pan canvas", diagram).click();
      await drag(selection.locator("header strong"), -36, -30);
      await page.keyboard.press("Escape");
      const panned = await selection.boundingBox();
      assert.ok(panned.x < screenPosition.x - 20 && panned.y < screenPosition.y - 15);
      assert.deepEqual(
        await position("published"),
        canvasPosition,
        "Panning must leave card positions intact",
      );
      await button("Fit all", diagram).click();
      await settle();
      assert.ok(
        await diagram.locator(".map-viewport").evaluate((view) => {
          const bounds = view.getBoundingClientRect();
          return Array.from(view.querySelectorAll("article")).every((el) => {
            const box = el.getBoundingClientRect();
            return (
              box.left >= bounds.left - 1 &&
              box.right <= bounds.right + 1 &&
              box.top >= bounds.top - 1 &&
              box.bottom <= bounds.bottom + 1
            );
          });
        }),
        "Fit all brings each connected status into view",
      );
      assert.deepEqual(await saved(), many);
      assert.deepEqual(errors, []);
    },
  );
