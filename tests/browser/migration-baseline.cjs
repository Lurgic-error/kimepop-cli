const { browserType } = require("./fixture-engine.cjs");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const assert = require("node:assert/strict");
const { fixture } = require("../fixtures/database-review.cjs");
const gui = require("../../gui/server");

test(
  "a saved 219-operation baseline yields a separate one-index source-only review",
  {
    skip: !process.env.KIMEPOP_GO,
    timeout: 120000,
  },
  async (t) => {
    const { root, run, cli } = fixture(t, "go", "comparison");
    const home = process.env.KIMEPOP_GUI_HOME;
    process.env.KIMEPOP_GUI_HOME = path.join(path.dirname(root), "private");
    t.after(() => {
      if (home === undefined) delete process.env.KIMEPOP_GUI_HOME;
      else process.env.KIMEPOP_GUI_HOME = home;
    });
    const diff = () => JSON.parse(run(["migrate", "diff", "--json"]));
    assert.equal(diff().operations.length, 219);
    run(["migrate", "create", "baseline"]);
    assert.equal(diff().operations.length, 0);
    const project = require("../../gui/project")(root, cli);
    const { revision, design } = project.read();
    const survey = design.modules.find((m) => m.name === "crmSurvey");
    survey.fields.find((f) => f.name === "rating").options.index = true;
    const review = await project.review(revision, design);
    assert.equal(review.delta.baseline, 0);
    assert.equal(review.delta.added.length, 1);
    project.apply(review.id);
    const source = project.read().revision;
    const { baseline, operations } = diff();
    assert.equal(baseline, "000001-baseline.json");
    assert.equal(operations.length, 1);
    assert.equal(operations[0].sql, review.delta.added[0]);

    const server = await gui({ port: "0", chooseFolder: async () => root });
    t.after(() => server.close());
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({
      viewport: { width: 1120, height: 850 },
      colorScheme: "dark",
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(24000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.name));
    const shot = async (name) => {
      if (process.env.KP_EVIDENCE)
        await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "baseline-" + name + ".png") });
    };
    const b = (name) => page.getByRole("button", { name, exact: true }).first();
    const dialog = page.locator("dialog[open]").last();
    await page.goto("http://127.0.0.1:" + server.address().port + "/");
    for (const item of [
      "Open project",
      "Choose folder…",
      "Console",
      "Database connections",
      "Prepare offline revision",
    ])
      await b(item).click();
    const list = dialog.getByRole("list", { name: "Affected items" });
    await list.waitFor();
    assert.match(await dialog.innerText(), /Source only · 1 change/);
    assert.equal(await dialog.getByRole("searchbox").count(), 0);
    assert.equal(await dialog.getByRole("button", { name: /Sort operations/ }).count(), 0);
    const section = dialog.locator("summary").filter({ hasText: "Changes since baseline" });
    assert.equal(await section.count(), 1);
    assert.ok((await section.innerText()).includes(baseline));
    const item = list.locator("summary");
    assert.equal(await item.count(), 1);
    assert.match(await item.innerText(), /crmSurvey · Create index · rating/);
    assert.equal(await list.locator("pre").isVisible(), true);
    assert.ok(await section.evaluate((s) => parseFloat(getComputedStyle(s).paddingInlineStart) >= 8));
    await item.press("Enter");
    assert.equal(await list.locator("pre").isVisible(), false);
    await item.press("Enter");
    assert.equal(await list.locator("pre").innerText(), operations[0].sql);
    assert.match(await list.innerText(), /Lock duration is unknown/);
    await section.press("Enter");
    assert.equal(await list.isVisible(), false);
    await section.press("Enter");
    assert.equal(await list.locator("pre").isVisible(), true);
    await shot("delta");
    await list.getByRole("button", { name: "Open crmSurvey" }).press("Enter");
    await page.waitForURL((url) => url.searchParams.get("module") === "crmSurvey");
    await page.goBack();
    await list.waitFor();
    await page.waitForFunction(() => document.activeElement.closest?.(".operation-review button"));
    assert.equal(await list.locator("pre").innerText(), operations[0].sql);
    await page.setViewportSize({ width: 320, height: 740 });
    await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
    await section.scrollIntoViewIfNeeded();
    assert.equal(await section.evaluate((s) => s.scrollWidth > s.clientWidth + 1), false);
    assert.equal(await dialog.evaluate((d) => d.scrollWidth > d.clientWidth + 1), false);
    await shot("delta-320");
    const create = b("Create revision file");
    await create.scrollIntoViewIfNeeded();
    assert.ok(
      await create.evaluate((button) => {
        const box = button.getBoundingClientRect();
        return (
          box.bottom <= innerHeight + 1 &&
          box.top >= 0 &&
          button.scrollHeight <= button.clientHeight + 1 &&
          button.scrollWidth <= button.clientWidth + 1
        );
      }),
    );
    await shot("delta-320-controls");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.equal(project.read().revision, source);
    assert.equal(diff().operations.length, 1);
    assert.deepEqual(errors, []);
  },
);
