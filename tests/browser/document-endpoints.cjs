const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { execFileSync } = require("node:child_process");
const { unzipSync } = require("fflate");
const { browserType } = require("./fixture-engine.cjs");
const gui = require("../../gui/server");
const { sample } = require("../fixtures/workflow-service.cjs");
const { readStaticNodeSpec } = require("../../gui/source-inspector");

const cli = process.env.KIMEPOP_GUI_TEST_GO || process.env.KIMEPOP_GO || "kimepop-go";
const exact = (owner, name) => owner.getByRole("button", { name, exact: true });

async function open(t, kind, runtime) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-doc-endpoints-"));
  const root = path.join(temp, "review");
  const home = process.env.KIMEPOP_GUI_HOME;
  process.env.KIMEPOP_GUI_HOME = path.join(temp, "builder");
  t.after(() => {
    if (home) process.env.KIMEPOP_GUI_HOME = home;
    else delete process.env.KIMEPOP_GUI_HOME;
    fs.rmSync(temp, { recursive: true, force: true });
  });
  if (kind === "existing") {
    const tool = runtime === "node" ? [process.execPath, require.resolve("../../bin/cli")] : [cli];
    const run = (cwd, ...args) => execFileSync(tool[0], [...tool.slice(1), ...args], { cwd, stdio: "pipe" });
    run(temp, "new", "review", "--db", "sqlite");
    run(root, "m", "claim", "-f", "quantity:integer!,evidence:string");
  }
  const server = await gui({ port: "0", chooseFolder: async () => root });
  t.after(() => server.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 1440, height: 950 },
    colorScheme: "light",
    reducedMotion: "reduce",
  });
  const failures = [];
  page.on("pageerror", (e) => failures.push(e.name));
  page.setDefaultTimeout(12000);
  const base = "http://127.0.0.1:" + server.address().port + "/";
  const endpoints = base + "?view=endpoints&module=claim";
  if (kind === "existing") {
    await page.goto(base);
    await exact(page, "Open project").first().click();
    await exact(page, "Choose folder…").first().click();
    await exact(page, "Review changes").first().waitFor({ timeout: 60000 });
    await page.goto(endpoints + new URL(page.url()).hash);
  } else {
    const d = await sample(runtime);
    d.modules[0].statuses = [];
    delete d.modules[0].behavior;
    if (kind === "new") {
      const { field } = await import("../../gui/web/design.mjs");
      for (const name of ["reference", "shippingDestinationReference", "counter", "provider", "keyAlias"])
        d.modules[0].fields.push(field(name, "string"));
    }
    await page.addInitScript((data) => {
      if (!localStorage.getItem("kimepop.design.1"))
        localStorage.setItem("kimepop.design.1", JSON.stringify(data));
    }, d);
    await page.goto(endpoints);
  }
  await exact(page, "Edit endpoints").waitFor({ timeout: 45000 });
  const dialog = page.locator("dialog[open]").last();
  const shot = async (name) => {
    if (process.env.KP_EVIDENCE)
      await page.screenshot({
        path: path.join(process.env.KP_EVIDENCE, "document-" + (runtime === "node" ? "node-" : "") + kind + "-" + name + ".png"),
      });
  };
  return { root, page, dialog, shot, failures };
}

for (const runtime of ["go", "node"]) for (const kind of ["new", "existing"])
  test(
    (runtime === "go" ? "Go" : "Node.js") + " document routes through the endpoint designer and " + kind + " project",
    { timeout: 240000 },
    async (t) => {
      const { page, root, dialog, shot, failures } = await open(t, kind, runtime);
      const existing = kind === "existing";
      const file = runtime === "go" ? "internal/modules/claim/claim.spec.json" : "src/modules/claim/claim.spec.js";
      const read = bytes => runtime === "go" ? JSON.parse(bytes) : readStaticNodeSpec("claim", bytes.toString("utf8")).spec;
      const source = path.join(root, file);
      const original = existing && fs.readFileSync(source);
      const configure = exact(page, "Configure document routes");
      assert.equal(await configure.count(), 1, "document options are missing");
      await configure.press("Enter");
      const check = (name) => dialog.getByRole("checkbox", { name, exact: true });
      await check("Publish and unpublish").press("Space");
      await check("Record files").check();
      await check("Unarchive alias").check();
      await check("CSV export").check();
      await exact(dialog, "Review document routes").click();
      await dialog
        .getByRole("alert")
        .filter({ hasText: /column/i })
        .waitFor();
      await check("evidence").check();
      if (!existing) {
        const search = dialog.getByRole("searchbox", { name: "Find a column" });
        await search.fill("unmatched");
        await dialog.getByText(/No matching columns/).waitFor();
        await search.fill("Qua");
        assert.ok(!(await check("evidence").isVisible()));
        await check("quantity").check();
        await search.fill("");
        assert.ok(await check("evidence").isChecked());
      } else await check("quantity").check();
      assert.equal(
        await dialog
          .getByRole("alert")
          .filter({ hasText: /column/i })
          .count(),
        0,
      );
      await page.keyboard.press("Escape");
      await exact(dialog, "Keep editing").click();
      assert.ok(await check("evidence").isChecked());
      if (!existing) {
        for (const [w, theme, text] of [
          [1440, "light", 100],
          [768, "dark", 100],
          [320, "light", 200],
          [768, "forced", 100],
        ]) {
          await page.setViewportSize({ width: w, height: 850 });
          await page.emulateMedia({
            colorScheme: theme === "dark" ? "dark" : "light",
            forcedColors: theme === "forced" ? "active" : "none",
          });
          await page.evaluate((p) => (document.documentElement.style.fontSize = p + "%"), text);
          const submit = exact(dialog, "Review document routes");
          await submit.focus();
          await submit.scrollIntoViewIfNeeded();
          await shot(w + "-" + theme);
          assert.ok(
            await dialog.evaluate(
              (d) =>
                d.scrollWidth <= d.clientWidth + 1 &&
                d.querySelector("form .body").scrollWidth <= d.querySelector("form .body").clientWidth + 1,
            ),
          );
          assert.ok(
            await submit.evaluate((b) => {
              const r = b.getBoundingClientRect();
              return r.x >= 0 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1;
            }),
          );
          assert.ok(
            await dialog.locator(".document-options, .document-columns .domain-checks").evaluateAll(
              (groups) =>
                groups.length === 2 &&
                groups.every((g) => {
                  const css = getComputedStyle(g);
                  return (
                    ["Top", "Right", "Bottom", "Left"].every(
                      (side) => css["border" + side + "Width"] === "1px",
                    ) && [...g.children].every((row) => row.scrollWidth <= row.clientWidth + 1)
                  );
                }),
            ),
          );
          const columns = dialog.locator(".document-columns");
          assert.ok(
            await columns.locator(".domain-checks").evaluate((list) => {
              const right = list.getBoundingClientRect().right - 1;
              const cells = Array.from(list.children, (c) => c.getBoundingClientRect());
              return cells.every((cell, i) => {
                const next = cells[i + 1];
                return !next || next.y !== cell.y
                  ? Math.abs(cell.right - right) < 1
                  : next.height === cell.height && Math.abs(next.width - cell.width) < 1;
              });
            }),
            "Column choices must fill every row",
          );
          assert.ok(
            await columns.getByRole("searchbox").evaluate((field) => {
              const css = getComputedStyle(field);
              return field.clientHeight >= 42 && css.borderWidth === "1px" && css.borderStyle === "solid";
            }),
            "Column search needs a 44px field with one uniform border",
          );
          if (w >= 768) {
            const heights = await dialog
              .locator("footer button")
              .evaluateAll((buttons) => buttons.map((b) => b.getBoundingClientRect().height));
            assert.ok(heights.length === 2 && heights[0] === heights[1]);
          }
        }
        await page.setViewportSize({ width: 1440, height: 950 });
        await page.emulateMedia({ colorScheme: "light", forcedColors: "none" });
        await page.evaluate(() => (document.documentElement.style.fontSize = "100%"));
      }
      await exact(dialog, "Review document routes").press("Enter");
      await exact(dialog, "Apply document routes").waitFor();
      const review = await dialog.innerText();
      for (const value of ["claim:export", "claim:restore", "claim:publish", "evidence", "quantity"])
        assert.ok(review.includes(value), value);
      await shot("review");
      await exact(dialog, "Apply document routes").click();
      await page.getByText("claim:publish", { exact: true }).first().waitFor();
      const routeList = page.locator(".domain-endpoints section").filter({ has: configure });
      assert.equal(await routeList.locator("li").count(), 8);
      assert.equal(await routeList.getByText("claim:read + claim:downloadFile", { exact: true }).count(), 1);
      assert.equal(await routeList.getByText("claim:read + claim:export", { exact: true }).count(), 1);
      await configure.evaluate((b) => b.scrollIntoView({ block: "start" }));
      await shot("enabled");
      if (!existing) {
        for (const [width, scale] of [
          [768, 100],
          [320, 200],
        ]) {
          await page.setViewportSize({ width, height: 850 });
          await page.evaluate((p) => (document.documentElement.style.fontSize = p + "%"), scale);
          await configure.evaluate((b) => b.scrollIntoView({ block: "center" }));
          await shot("routes-" + width);
          const clipped = await routeList.evaluate((panel) =>
            [panel, ...panel.querySelectorAll("header, header button, li, code")]
              .filter(
                (item) =>
                  item.scrollWidth > item.clientWidth + 1 ||
                  item.getBoundingClientRect().right > innerWidth + 1,
              )
              .map((el) => el.tagName + " " + el.scrollWidth + "/" + el.clientWidth),
          );
          assert.deepEqual(clipped, []);
        }
        await page.evaluate(() => (document.documentElement.style.fontSize = "100%"));
        await page.setViewportSize({ width: 1440, height: 950 });
      }
      let spec;
      if (existing) {
        assert.deepEqual(fs.readFileSync(source), original);
        await exact(page, "Review changes").first().click();
        await exact(dialog, "Apply changes").waitFor({ timeout: 60000 });
        assert.ok((await dialog.locator(".files").innerText()).includes(path.basename(file)));
        assert.deepEqual(fs.readFileSync(source), original);
        await exact(dialog, "Apply changes").click();
        await exact(dialog, "Done").click({ timeout: 60000 });
        spec = read(fs.readFileSync(source));
      } else {
        await page.waitForFunction(
          () => JSON.parse(localStorage.getItem("kimepop.design.1")).modules[0].behavior?.publication,
        );
        const [download] = await Promise.all([
          page.waitForEvent("download", { timeout: 90000 }),
          exact(page.locator("#top"), "Generate project").click(),
        ]);
        const zip = unzipSync(fs.readFileSync(await download.path()));
        spec = read(Buffer.from(zip["review/" + file]));
      }
      assert.deepEqual(spec.exportFields, ["evidence", "quantity"]);
      assert.ok(spec.files && spec.unarchive && spec.lockPublished);
      assert.deepEqual(spec.statuses, ["draft", "published", "archived"]);
      assert.equal(spec.customActions.publish.event, "PUBLISHED");
      await page.reload();
      await configure.waitFor({ timeout: 45000 });
      await configure.click();
      assert.ok(await check("evidence").isChecked());
      assert.ok(await check("quantity").isChecked());
      assert.ok(await check("Unarchive alias").isChecked());
      if (existing) {
        assert.ok(await check("Record files").isDisabled());
        assert.ok(await check("Publish and unpublish").isDisabled());
        await check("Unarchive alias").uncheck();
        await exact(dialog, "Review document routes").click();
        await dialog.getByText(/Remove PATCH .*unarchive/).waitFor();
        await exact(dialog, "Cancel").click();
        await page.keyboard.press("Escape");
        await exact(dialog, "Discard edits").click();
        assert.equal(read(fs.readFileSync(source)).unarchive, true);
      } else {
        await page.keyboard.press("Escape");
      }
      await configure.waitFor();
      assert.ok(await configure.evaluate((b) => b === document.activeElement));
      assert.deepEqual(failures, []);
    },
  );
