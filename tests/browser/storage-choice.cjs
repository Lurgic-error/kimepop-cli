const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");

for (const runtime of ["go", "node"])
  test(runtime + " designer saves and reopens the native storage choice", async (t) => {
    const { blank, moduleSpec, field, plan, readDesign } = await import("../../gui/web/design.mjs");
    const mod = moduleSpec("item");
    mod.fields = [field("description", "string", true), field("units", "integer", true)];
    const design = {
      ...blank(),
      name: "stock",
      runtime,
      database: "postgres",
      nodeDatabase: "sqlite",
      modules: [mod],
    };
    const server = await require("../../gui/server")({ port: "0", chooseFolder: null });
    t.after(() => server.close());
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1240, height: 780 } });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript((d) => {
      if (!localStorage.getItem("kimepop.design.1"))
        localStorage.setItem("kimepop.design.1", JSON.stringify(d));
    }, design);
    await page.goto("http://127.0.0.1:" + server.address().port + "/?view=indexes&module=item");
    const button = (name) => page.getByRole("button", { name, exact: true });
    await button("Change storage").press("Enter");
    assert.equal(await button("Map existing table").count(), runtime === "go" ? 1 : 0);
    const choice = page.getByLabel("Use relational storage", { exact: true });
    await choice.press("Space");
    assert.equal(await choice.isChecked(), true);
    await button("Review storage").click();
    for (const [width, scale] of [
      [1240, 1],
      [768, 1],
      [320, 2],
    ]) {
      await page.setViewportSize({ width, height: 650 });
      await page.evaluate((s) => (document.documentElement.style.fontSize = s * 100 + "%"), scale);
      await button("Apply storage").scrollIntoViewIfNeeded();
      assert.ok(
        await page.evaluate(() =>
          [document.documentElement, document.querySelector("dialog[open]")].every(
            (e) => e && e.scrollWidth <= e.clientWidth + 1,
          ),
        ),
      );
      if (process.env.KP_EVIDENCE)
        await page.screenshot({
          path: path.join(process.env.KP_EVIDENCE, runtime + "-storage-" + width + ".png"),
        });
    }
    await button("Apply storage").click();
    await page.waitForFunction(() =>
      localStorage.getItem("kimepop.design.1")?.includes('"storage":"relational"'),
    );
    await page.reload();
    await button("Change storage").click();
    assert.equal(await choice.isChecked(), true);
    const saved = await page.evaluate(() => localStorage.getItem("kimepop.design.1"));
    assert.equal(plan(readDesign(saved)).modules[0].behavior.storage, "relational");
    assert.deepEqual(errors, []);
  });
