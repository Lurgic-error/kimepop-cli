const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { execFileSync } = require("node:child_process");
const { unzipSync } = require("fflate");
const { browserType } = require("./fixture-engine.cjs");
const gui = require("../../gui/server");

function assertPair(contents, runtime, names) {
  const spec = JSON.parse(
    contents.toString("utf8").split("module.exports = ").at(-1).trim().replace(/;$/, ""),
  );
  for (const name of names) {
    const f = spec.fields[name];
    assert.equal(f.to, name);
    assert.equal(f.authorizeLink, true);
    assert.equal(f.required, true);
    assert.equal(runtime === "go" ? f.immutable : f.updatable === false, true);
    assert.equal(f.onArchive, "restrict");
    assert.equal(f.onDelete ?? "restrict", "restrict");
  }
  assert.ok(spec.indexes.some((i) => i.options?.unique && names.every((name) => i.fields[name] === 1)));
}

for (const runtime of ["go", "node"]) {
  test(runtime + " schema creates a protected link module as one undoable edit", async (t) => {
    const { starter, plan } = await import("../../gui/web/design.mjs");
    const server = await gui({ port: "0", chooseFolder: null });
    t.after(() => server.close());
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 920 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const save = async (label) => {
      if (process.env.KP_EVIDENCE)
        await page.screenshot({
          path: path.join(process.env.KP_EVIDENCE, runtime + "-junction-" + label + ".png"),
        });
    };
    await page.goto("http://127.0.0.1:" + server.address().port + "/?view=schema");
    // Wait for the initial schema imports before reloading with the test design.
    await page.locator(".schema-panel").waitFor();
    await page.evaluate((design) => localStorage.setItem("kimepop.design.1", JSON.stringify(design)), {
      ...starter(),
      runtime,
      database: "sqlite",
      nodeDatabase: "sqlite",
    });
    await page.reload();
    const button = (name, root = page) => root.getByRole("button", { name, exact: true });
    const dialog = page.getByRole("dialog", { name: "Add module" });
    const card = page.getByRole("article", { name: "stockCategory", exact: true });
    await button("Add module", page.locator(".schema-panel")).click();
    const mode = button("Link module", dialog);
    if (!(await mode.count())) await save("before");
    assert.equal(await mode.count(), 1, "Add module offers a link with a protected pair");
    const name = dialog.getByLabel("Module name", { exact: true });
    await name.fill("stockCategory");
    await button("Standard", dialog).press("ArrowRight");
    assert.equal(await mode.getAttribute("aria-pressed"), "true");
    assert.equal(await name.inputValue(), "stockCategory");
    await button("Standard", dialog).click();
    assert.equal(await name.inputValue(), "stockCategory");
    await mode.click();
    const first = dialog.getByRole("button", { name: /^First module/ });
    const second = dialog.getByRole("button", { name: /^Second module/ });
    await first.waitFor();
    assert.equal(await second.count(), 1);
    await second.click();
    await page.getByRole("option", { name: "supplier", exact: true }).click();
    await second.press("Enter");
    await page.keyboard.press("Escape");
    assert.equal(await second.evaluate((n) => n === document.activeElement), true);
    await second.click();
    await page.getByRole("option", { name: "category", exact: true }).click();
    await page.keyboard.press("Escape");
    await button("Keep editing").click();
    assert.equal(await name.inputValue(), "stockCategory");
    assert.equal(await mode.getAttribute("aria-pressed"), "true");
    assert.match(await second.getAttribute("aria-label"), /category/);
    const create = button("Create module", dialog);
    await name.fill("product");
    await create.click();
    assert.ok((await dialog.getByRole("alert").textContent()).length > 0);
    await name.fill("stockCategory");
    await page.waitForFunction(() => document.querySelector("dialog[open] [role=alert]")?.textContent === "");
    for (const [width, theme, scale] of [
      [1440, "light", 100],
      [768, "dark", 100],
      [320, "dark", 100],
      [320, "light", 200],
    ]) {
      await page.setViewportSize({ width, height: width === 320 ? 650 : 900 });
      await page.emulateMedia({ colorScheme: theme });
      await page.evaluate((size) => (document.documentElement.style.fontSize = size + "%"), scale);
      await name.focus();
      await save(width + "-" + scale);
      const stats = await dialog.evaluate((dlg) => {
        const heights = (q) =>
          [...dlg.querySelectorAll(q)]
            .filter((n) => n.getClientRects().length)
            // Firefox subtracts fractional page coordinates when reading a rect.
            // Compare the exact used CSS height and the rendered height in device pixels.
            .map((n) =>
              [
                getComputedStyle(n).height,
                Math.round(n.getBoundingClientRect().height * devicePixelRatio),
              ].join("/"),
            );
        return {
          wide: [dlg, dlg.querySelector(".body"), document.documentElement].some(
            (n) => n.scrollWidth > n.clientWidth + 1,
          ),
          choices: heights("button[aria-pressed], button.choice-select"),
          actions: heights("footer button"),
          targets: heights(".rule-pair .picker"),
        };
      });
      assert.equal(stats.wide, false, JSON.stringify({ width, scale, stats }));
      assert.equal(new Set(stats.actions).size, 1);
      assert.equal(stats.choices.length, width <= 480 ? 1 : 2);
      if (width <= 480) await button("Module type · Link module", dialog).waitFor();
      assert.equal(new Set(stats.choices).size, 1);
      assert.equal(new Set(stats.targets).size, 1, JSON.stringify({ width, scale, stats }));
    }
    if (browserType.name() === "chromium") await page.emulateMedia({ forcedColors: "active" });
    await create.focus();
    await create.scrollIntoViewIfNeeded();
    await save("keyboard");
    await create.press("Enter");
    if (browserType.name() === "chromium") await page.emulateMedia({ forcedColors: "none" });
    await dialog.waitFor({ state: "hidden" });
    await card.waitFor();
    await page.evaluate(() => (document.documentElement.style.fontSize = ""));
    await page.setViewportSize({ width: 1440, height: 950 });
    await button("Undo").click();
    await card.waitFor({ state: "hidden" });
    await button("Redo").click();
    await card.waitFor();
    await page.waitForFunction(() =>
      JSON.parse(localStorage.getItem("kimepop.design.1"))?.modules?.some((m) => m.name === "stockCategory"),
    );
    await page.reload();
    await card.waitFor();
    const design = await page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")));
    const link = plan(design).modules.find((m) => m.name === "stockCategory");
    assert.equal(link.fields, "product:ref(product)!,category:ref(category)!");
    assert.ok(link.options.product.authorizeLink && link.options.category.authorizeLink);
    assert.deepEqual(link.behavior.indexes, [
      { fields: { product: 1, category: 1 }, options: { unique: true } },
    ]);
    await save("reopened");
    const [download] = await Promise.all([
      page.waitForEvent("download", { timeout: 60000 }),
      button("Generate project", page.locator("#top")).click(),
    ]);
    const archive = unzipSync(fs.readFileSync(await download.path()));
    const spec = Object.keys(archive).find((item) => /\/stockCategory\.spec\.(js|json)$/.test(item));
    assert.ok(spec);
    assertPair(Buffer.from(archive[spec]), runtime, ["product", "category"]);
    assert.deepEqual(errors, []);
  });

  test(
    runtime + " linking an existing service preserves authored sources through review, save and reopen",
    async (t) => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-link-designer-"));
      const root = path.join(tmp, "library");
      const oldHome = process.env.KIMEPOP_GUI_HOME;
      process.env.KIMEPOP_GUI_HOME = path.join(tmp, "private");
      let server, browser;
      t.after(async () => {
        await browser?.close();
        server?.close();
        if (oldHome === undefined) delete process.env.KIMEPOP_GUI_HOME;
        else process.env.KIMEPOP_GUI_HOME = oldHome;
        fs.rmSync(tmp, { recursive: true, force: true });
      });
      const go = runtime === "go";
      const command = go
        ? [process.env.KIMEPOP_GO || "kimepop-go"]
        : [process.execPath, require.resolve("../../bin/cli")];
      const run = (cwd, ...args) =>
        execFileSync(command[0], [...command.slice(1), ...args], { cwd, stdio: "pipe" });
      run(tmp, "new", "library", "--db", "sqlite");
      for (const name of ["book", "reader"]) run(root, "m", name, "-f", "title:string!");
      const modules = path.join(root, go ? "internal" : "src", "modules");
      const hook = path.join(modules, "book", go ? "hooks.go" : "policies/book.policy.js");
      const spec = path.join(modules, "loan", "loan.spec." + (go ? "json" : "js"));
      fs.appendFileSync(hook, "\n// Library policy\n");
      const authored = fs.readFileSync(hook);
      server = await gui({ port: "0", chooseFolder: async () => root });
      browser = await browserType.launch();
      const page = await browser.newPage({ viewport: { width: 1280, height: 850 } });
      page.setDefaultTimeout(12000);
      const button = (name, parent = page) => parent.getByRole("button", { name, exact: true });
      const base = "http://127.0.0.1:" + server.address().port + "/";
      await page.goto(base);
      await button("Open project").last().click();
      await button("Choose folder…").click();
      await button("Review changes").waitFor({ timeout: 60000 });
      await page.goto(base + "?view=schema&module=book" + new URL(page.url()).hash);
      await button("Add module", page.locator(".schema-panel")).click();
      const dialog = page.locator("dialog[open]").last();
      await button("Link module", dialog).click();
      await dialog.getByLabel("Module name", { exact: true }).fill("loan");
      await button("Create module", dialog).click();
      const card = page.getByRole("article", { name: "loan", exact: true });
      await card.waitFor();
      assert.equal(fs.existsSync(spec), false);
      await button("Review changes").click();
      await button("Apply changes", dialog).waitFor({ timeout: 60000 });
      const files = await dialog.locator(".files").innerText();
      assert.ok(files.includes(path.relative(root, spec)));
      assert.ok(!files.includes(path.relative(root, hook)));
      assert.equal(fs.existsSync(spec), false);
      await button("Apply changes", dialog).click();
      await button("Done", dialog).click({ timeout: 60000 });
      assertPair(fs.readFileSync(spec), runtime, ["book", "reader"]);
      assert.deepEqual(fs.readFileSync(hook), authored);
      await page.reload();
      await card.waitFor({ timeout: 60000 });
      assert.ok((await card.innerText()).includes("reader"));
    },
  );
}
