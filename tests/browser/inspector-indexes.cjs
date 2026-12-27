const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const test = require("node:test");
const { fixture } = require("../fixtures/database-review.cjs");
const { browserType } = require("./fixture-engine.cjs");
const gui = require("../../gui/server");
const project = require("../../gui/project");

for (const [runtime, database, authored] of [
  ["node", "postgres"], ["node", "mongodb"], ["go", "mysql"], ["go", "postgres"],
  ["node", "postgres", true],
]) {
  const outcome = authored
    ? "shows source indexes with a withheld document comparison"
    : "compares saved and draft index evidence without a database request";
  test(runtime + " " + database + " " + outcome, {
    skip: runtime === "go" && !process.env.KIMEPOP_GO,
    timeout: 90000,
  }, async (t) => {
    const { root, cli } = fixture(t, runtime, "index-pair", database);
    const instance = project(root, cli);
    const { revision, design } = instance.read();
    const survey = design.modules.find((m) => m.name === "crmSurvey");
    survey.behavior = { ...survey.behavior, indexes: [
      { fields: { rating: -1, code: 1 }, options: { unique: true } },
    ] };
    instance.apply((await instance.review(revision, design)).id);
    if (authored)
      fs.appendFileSync(path.join(root, "src/core/schemas/baseFields.js"), "\n// Authored schema extension.\n");
    const before = instance.read();
    const host = await gui({ port: "0", chooseFolder: async () => root });
    t.after(() => host.close());
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1120, height: 820 }, reducedMotion: "reduce" });
    const origin = "http://127.0.0.1:" + host.address().port;
    const chosen = await page.request.post(origin + "/choose", { data: {}, headers: { Origin: origin } });
    assert.equal(chosen.status(), 200);
    const { session } = await chosen.json();
    const unexpected = [];
    page.on("pageerror", (e) => unexpected.push(e.name));
    page.on("request", (req) => {
      const route = new URL(req.url()).pathname;
      if (req.method() === "POST" && ["/apply", "/database", "/migrations", "/migration", "/index-preview"].includes(route))
        unexpected.push(route);
    });
    page.setDefaultTimeout(10000);
    const b = (name) => page.getByRole("button", { name, exact: true }).first();
    const dialog = page.locator("dialog[open]").last();
    const shot = async (name) => {
      if (process.env.KP_EVIDENCE)
        await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, runtime + "-" + database + "-" + name + ".png") });
    };
    await page.goto(origin + "/?view=schema&module=crmSurvey#project=" + session);
    const search = page.getByLabel("Search schema", { exact: true });
    await search.fill("crmSurvey.rating");
    await search.press("Enter");
    await b("Edit crmSurvey.rating").click();
    await b("Advanced settings").press("Enter");
    await dialog.getByText("Indexed", { exact: true }).click();
    await b("Apply settings").click();
    await b("Done").click();
    await b("Inspect selection").press("Enter");
    const shortcut = runtime === "node" && database === "postgres";
    if (shortcut) await b("Indexes and API").press("Enter");
    const pending = page.waitForResponse((r) => r.url().endsWith("/review"), { timeout: 30000 });
    await b(shortcut ? "Compare index sources" : "Migration plan").press("Enter");
    assert.ok(await b("Migration plan").evaluate((el) => el === document.activeElement));
    const response = await pending;
    assert.equal(response.status(), 200, "endpoint lookup must finish before source inspection");
    const result = await response.json();
    assert.equal(result.revision, before.revision);
    await dialog.getByText("Source only", { exact: true }).waitFor();
    const mongo = database === "mongodb";
    const plan = result.indexPlan;
    assert.equal(plan.saved.length, 1);
    assert.equal(plan.proposed.length, 2);
    await shot(authored ? "withheld" : await dialog.locator("pre").count() ? "evidence" : "unavailable");
    for (const [label, rows] of [["Saved", plan.saved], ["Draft", plan.proposed]]) {
      const name = label + (mongo ? " MongoDB declarations" : " index SQL");
      const code = dialog.locator("pre").and(page.getByLabel(name, { exact: true }));
      assert.equal(await code.count(), 1, name);
      if (mongo) assert.deepEqual(JSON.parse(await code.textContent()), rows);
      else assert.equal(await code.textContent(), rows.map((i) => i.sql.replace(/;?$/, ";")).join("\n"));
    }
    const text = await dialog.innerText();
    assert.match(text, /No database was inspected/);
    if (authored) {
      assert.equal(result.logical, undefined);
      assert.match(text, /Document comparison unavailable/);
      assert.ok(text.indexOf("Document comparison unavailable") < text.indexOf("Index sources"), "State is visible before the long SQL");
      assert.equal(await dialog.getByRole("button", { name: "Copy draft index SQL", exact: true }).count(), 1);
      assert.doesNotMatch(text, /No matching change|No matching operations|Authored schema extension|SQL preview unavailable/);
    } else if (runtime === "node" || database === "mysql") {
      assert.match(text, /Document changes/);
      assert.match(text, /Add field.*crmSurvey.rating/);
      assert.doesNotMatch(text, /installed successfully/i);
    }
    if (mongo) assert.doesNotMatch(text, /CREATE |ALTER TABLE |index SQL/i);
    if (shortcut && !authored) {
      for (const [width, colorScheme, forcedColors] of [
        [1440, "light", "none"], [768, "light", "active"], [320, "dark", "none"],
      ]) {
        await page.setViewportSize({ width, height: 780 });
        await page.emulateMedia({ colorScheme, forcedColors, reducedMotion: "reduce" });
        await page.evaluate((w) => { document.documentElement.style.fontSize = w === 320 ? "200%" : "100%"; }, width);
        const draft = page.getByLabel("Draft index SQL", { exact: true });
        await draft.scrollIntoViewIfNeeded();
        await draft.focus();
        assert.ok(await dialog.evaluate((node) =>
          [node, ...node.querySelectorAll(".body, button, pre, .si-pane, .si-excerpt-title")]
            .every((el) => el.scrollWidth <= el.clientWidth + 1),
        ), "Inspector fits at " + width);
        await shot("draft-" + width);
      }
      await page.evaluate(() => { document.documentElement.style.fontSize = "100%"; });
      await page.setViewportSize({ width: 1120, height: 820 });
      await page.emulateMedia({ colorScheme: "light", forcedColors: "none", reducedMotion: "reduce" });
      await page.keyboard.press("Escape");
      assert.ok(await b("Inspect selection").evaluate((el) => el === document.activeElement));
      await search.fill("crmSurvey.recordId");
      await search.press("Enter");
      await b("Inspect selection").click();
      await b("Migration plan").click();
      await dialog.getByText(/crmSurvey\.recordId.*crmRecord/).first().waitFor({ timeout: 30000 });
      assert.doesNotMatch(await dialog.innerText(), /crmSurvey\.rating/);
      await shot("reference");
    }
    await page.keyboard.press("Escape");
    assert.equal(instance.read().revision, before.revision);
    assert.equal(fs.existsSync(path.join(root, "migrations")), false);
    assert.deepEqual(unexpected, []);
  });
}
