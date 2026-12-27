const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const { fixture } = require("../fixtures/module-regeneration.cjs");

for (const runtime of ["node", "go"])
  test(
    runtime + " framework upgrade stages private edits, writes once and reconciles fresh output",
    {
      timeout: 180000,
      skip: runtime === "go" && !process.env.KIMEPOP_GUI_TEST_GO,
    },
    async (t) => {
      const f = fixture(t, runtime === "go");
      const read = (name) => fs.readFileSync(path.join(f.root, name), "utf8");
      const output = f.output("product");
      const initial = read(output),
        hook = read(f.authored);
      f.change("product", "catalogueNote");
      const spec = read(f.filename("product"));
      const { session, origin } = await f.launch();
      const browser = await browserType.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width: 1440, height: 940 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(45000);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.name));
      t.after(() => assert.deepEqual(errors, []));
      const requests = [];
      page.on("request", (r) => {
        const route = new URL(r.url()).pathname;
        if (r.method() === "POST" && ["/review", "/apply"].includes(route))
          requests.push([route, r.postDataJSON()?.task || null]);
      });
      const b = (name, area = page) => area.getByRole("button", { name, exact: true }).first();
      const dialog = page.locator("dialog.source-review[open]");
      const review = b("Upgrade framework", page.getByRole("dialog", { name: "Project tools", exact: true }));
      const run = async () => {
        await b("Project tools").press("Enter");
        await review.press("Enter");
      };
      const apply = b("Apply changes", dialog);
      await page.goto(origin + "/?view=overview#project=" + session);
      await run();
      await apply
        .or(dialog.getByRole("alert"))
        .or(dialog.getByText(/No file changes/))
        .first()
        .waitFor();
      assert.equal(await apply.isVisible(), true, (await dialog.innerText()).slice(0, 255));
      assert.match(await dialog.innerText(), /Upgrade framework/);
      assert.ok((await dialog.innerText()).includes(output), "Name the file in the review");
      assert.equal(read(output), initial);
      assert.deepEqual(requests, [["/review", "upgrade"]]);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      assert.equal(read(output), initial);
      if (!(await review.isVisible())) await b("Project tools").click();
      await review.click();
      await apply.waitFor();
      await page.emulateMedia({ colorScheme: "dark" });
      await page.setViewportSize({ width: 320, height: 715 });
      await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
      await apply.scrollIntoViewIfNeeded();
      assert.ok(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth + 1));
      if (process.env.KP_EVIDENCE)
        await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, runtime + "-upgrade.png") });
      await apply.press("Enter");
      await dialog.getByText("Changes applied", { exact: true }).waitFor();
      assert.match(read(output), /catalogueNote/i);
      assert.equal(read(f.authored), hook);
      assert.equal(read(f.filename("product")), spec);
      await b("Done", dialog).click();
      await page.reload();
      // On narrow screens the overview exposes its tools through Manage project.
      await b("Manage project").click();
      await page.waitForURL((url) => url.searchParams.get("view") === "project-settings");
      await run();
      await dialog.getByText("upgrade passed. No file changes.", { exact: true }).waitFor();
      await b("Done", dialog).click();
      assert.deepEqual(requests, [
        ["/review", "upgrade"],
        ["/review", "upgrade"],
        ["/apply", null],
        ["/review", "upgrade"],
      ]);
      assert.equal(read(f.authored), hook);
    },
  );
