const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const { design, pinned } = require("../fixtures/rule-releases.cjs");

async function setup(t, d) {
  const host = await require("../../gui/server")({ port: "0" });
  t.after(() => host.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 980 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(11000);
  const errors = [],
    writes = [];
  page.on("pageerror", (e) => errors.push(e.name));
  page.on("request", (r) => {
    if (r.method() !== "GET") writes.push(r.method());
  });
  t.after(() => {
    assert.deepEqual(errors, []);
    assert.deepEqual(writes, []);
  });
  await page.addInitScript((d) => {
    if (!localStorage.getItem("kimepop.design.1")) localStorage.setItem("kimepop.design.1", JSON.stringify(d));
  }, d);
  const go = (name) => page.goto("http://127.0.0.1:" + host.address().port + "/?view=rules&module=" + name);
  const saved = (name) =>
    page.evaluate(
      (name) =>
        JSON.parse(localStorage.getItem("kimepop.design.1")).modules.find((m) => m.name === name)?.behavior,
      name,
    );
  const button = (name) => page.getByRole("button", { name, exact: true });
  const dialog = page.locator("dialog[open]").last();
  const shared = page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: /^Shared rules/ }) })
    .last();
  const shot = async (label, control, box = dialog) => {
    await control.scrollIntoViewIfNeeded();
    if (process.env.KP_EVIDENCE)
      await page.screenshot({
        path: path.join(process.env.KP_EVIDENCE, browserType.name() + "-" + label + ".png"),
      });
    const over = await box.evaluate((el) =>
      [el, ...el.querySelectorAll(".body,.wf-layout,.wf-controls,.domain-group,.domain-label,button")]
        .filter((x) => x.scrollWidth > x.clientWidth + 2)
        .map((x) => x.tagName + "." + x.className),
    );
    assert.deepEqual(over, [], label + " fits horizontally");
  };
  return { page, go, saved, button, dialog, shared, shot };
}
for (const runtime of ["node", "go"])
  test(
    runtime + " publication, draft cancellation and an explicitly reviewed update keep local enforcement",
    async (t) => {
      const { page, go, saved, button, dialog, shared, shot } = await setup(t, await design(runtime));
      await go("threshold");
      await page.getByRole("heading", { name: /^Rule library/ }).waitFor();
      assert.equal(await button("Publish version").count(), 1, "offer publication on a public rule");
      await button("Publish version").press("Enter");
      assert.match(await dialog.innerText(), /public/i);
      assert.match(await dialog.innerText(), /review/);
      await button("Review publication").click();
      assert.match(await dialog.innerText(), /minimum · v1/i);
      await shot(runtime + "-publish", button("Save version"));
      await button("Save version").press("Enter");
      await shared
        .getByText(/minimum · v1/)
        .first()
        .waitFor();
      assert.equal((await saved("threshold")).ruleLibrary.releases.length, 1);
      assert.equal(await button("Publish version").count(), 0);
      await go("claim");
      await button("Use published rule").click();
      assert.equal(
        (await dialog.innerText()).match(/threshold · minimum · v1/g)?.length,
        1,
        "Show one release label",
      );
      const id = dialog.getByLabel("Local rule ID", { exact: true });
      await id.fill("9 invalid");
      await button("Review import").click();
      await dialog
        .getByRole("alert")
        .filter({ hasText: /rule|id/i })
        .waitFor();
      assert.equal(await id.inputValue(), "9 invalid");
      const map = button("Map units · quantity");
      await map.press("Enter");
      await page.getByRole("option", { name: "quantity", exact: true }).waitFor();
      await page.keyboard.press("Escape");
      assert.equal(await map.evaluate((el) => el === document.activeElement), true);
      await id.fill("minimumClaim");
      await page.setViewportSize({ width: 960, height: 760 });
      await page.emulateMedia({ forcedColors: "active" });
      await shot(runtime + "-forced", map);
      await page.keyboard.press("Escape");
      await button("Keep editing").click();
      assert.equal(await id.inputValue(), "minimumClaim");
      await page.emulateMedia({ forcedColors: "none", colorScheme: "dark" });
      await page.setViewportSize({ width: 768, height: 800 });
      await shot(runtime + "-import", button("Review import"));
      await button("Review import").click();
      assert.match(await dialog.innerText(), /units → quantity/);
      await button("Save import").click();
      await button("Edit rule minimumClaim").waitFor();
      const imported = await saved("claim");
      assert.deepEqual(imported.ruleLibrary.pins[0].fields, ["quantity"]);
      assert.ok(!imported.workflowPolicy.rules[0].onWrite);
      await button("Edit rule minimumClaim").click();
      await page.getByRole("checkbox", { name: "Validate every write", exact: true }).check();
      await button("Review rule").click();
      await button("Save rule").click();
      await shared
        .getByText(/Pinned to v1/)
        .first()
        .waitFor();
      await go("threshold");
      await button("Edit rule minimum").click();
      await dialog.getByLabel("Value 1", { exact: true }).fill("5");
      await button("Review rule").click();
      await button("Save rule").click();
      await button("Publish version").click();
      await button("Review publication").click();
      await button("Save version").click();
      await shared
        .getByText(/minimum · v2/)
        .first()
        .waitFor();
      await button("History for minimum").press("Enter");
      assert.match(
        await dialog.innerText(),
        /minimum · v2[\s\S]*at least 5[\s\S]*minimum · v1[\s\S]*at least 2/i,
      );
      await shot(runtime + "-history", dialog.getByRole("button", { name: "Close", exact: true }));
      assert.ok(
        await dialog.evaluate((el) => Math.abs(el.querySelector("ul").clientWidth - el.clientWidth) <= 1),
        "History dividers reach the drawer edges",
      );
      await page.keyboard.press("Escape");
      assert.equal(await button("History for minimum").evaluate((el) => el === document.activeElement), true);
      const before = await saved("claim");
      assert.equal(before.ruleLibrary.pins[0].version, 1);
      assert.equal(before.workflowPolicy.rules[0].onWrite, true);
      await go("claim");
      const update = button("Review update for minimumClaim");
      await update.waitFor();
      assert.equal(
        (await shared.innerText()).match(/v1/gi)?.length,
        1,
        "Pinned version is repeated only in the detail view",
      );
      await shot(runtime + "-available", update, shared);
      assert.ok(
        await shared.evaluate((el) => {
          const title = el.querySelector("header h2").getBoundingClientRect(),
            action = el.querySelector("header button").getBoundingClientRect();
          const heights = [...el.querySelectorAll("li button")].map((x) => x.offsetHeight);
          return (
            Math.abs(title.y + title.height / 2 - action.y - action.height / 2) <= 2 &&
            heights.length === 2 &&
            heights[0] === heights[1]
          );
        }),
        "Header alignment and equal update and detach control heights",
      );
      await update.click();
      await page.setViewportSize({ width: 320, height: 700 });
      await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
      await shot(runtime + "-320", button("Review update"));
      await button("Review update").click();
      assert.match(await dialog.innerText(), /quantity at least 2/i);
      assert.match(await dialog.innerText(), /quantity at least 5/i);
      assert.match(await dialog.innerText(), /every write/i);
      await shot(runtime + "-320-review", button("Apply version"));
      await page.keyboard.press("Escape");
      assert.deepEqual(await saved("claim"), before);
      await button("Review update").click();
      await button("Apply version").press("Enter");
      await shared
        .getByText(/Pinned to v2/)
        .first()
        .waitFor();
      await page.reload();
      await shared
        .getByText(/Pinned to v2/)
        .first()
        .waitFor();
      const after = await saved("claim");
      assert.equal(after.workflowPolicy.rules[0].onWrite, true);
      assert.match(JSON.stringify(after.workflowPolicy.rules[0].condition), /"value":"5"/);
      assert.equal(after.ruleLibrary.pins[0].version, 2);
      await button("Detach minimumClaim").click();
      await page.keyboard.press("Escape");
      assert.deepEqual(await saved("claim"), after);
      await button("Detach minimumClaim").click();
      await button("Remove pin for minimumClaim").click();
      await page.reload();
      await button("Edit rule minimumClaim").waitFor();
      const detached = await saved("claim");
      assert.deepEqual(detached.workflowPolicy, after.workflowPolicy);
      assert.equal(detached.ruleLibrary, undefined);
    },
  );
test("Unavailable publishers retain the pinned local rule without exposing source details", async (t) => {
  const d = await pinned();
  d.modules.shift();
  const { page, go, saved, button, shared, shot } = await setup(t, d);
  await go("claim");
  await shared
    .getByText(/publisher unavailable/i)
    .first()
    .waitFor();
  assert.equal(await button("Review update for minimumClaim").count(), 0);
  assert.equal(await button("Use published rule").count(), 0);
  assert.doesNotMatch(await shared.innerText(), /threshold|units|1a234567/);
  await page.setViewportSize({ width: 320, height: 740 });
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await shot("unavailable", button("Detach minimumClaim"), shared);
  assert.deepEqual((await saved("claim")).workflowPolicy, d.modules[0].behavior.workflowPolicy);
});
test("Switching releases preserves separate drafts and importing a prior version leaves the latest one for review", async (t) => {
  const d = await pinned(),
    [src, dst] = d.modules;
  delete dst.behavior;
  src.behavior.workflowPolicy.rules[0].condition.value = "5";
  src.behavior.ruleLibrary = require("../../gui/web/rule-library.mjs").publishRule(d, src, "minimum");
  const { page, go, saved, button, dialog, shot } = await setup(t, d);
  await go("claim");
  await button("Use published rule").press("Enter");
  const id = dialog.getByLabel("Local rule ID", { exact: true });
  const pick = async (from, to) => {
    await button("Published version · threshold · minimum · v" + from).click();
    await page.getByRole("option", { name: "threshold · minimum · v" + to, exact: true }).click();
  };
  await id.fill("secondDraft");
  await pick(2, 1);
  assert.equal(await id.inputValue(), "minimum");
  await id.fill("priorDefinition");
  await pick(1, 2);
  assert.equal(await id.inputValue(), "secondDraft");
  await pick(2, 1);
  assert.equal(await id.inputValue(), "priorDefinition");
  await shot("prior", id);
  await button("Review import").click();
  await button("Save import").click();
  await button("Review update for priorDefinition").waitFor();
  const result = await saved("claim");
  assert.equal(result.workflowPolicy.rules[0].condition.value, "2");
  assert.equal(result.ruleLibrary.pins[0].version, 1);
});
