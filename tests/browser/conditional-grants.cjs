const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const { sample } = require("../fixtures/workflow-service.cjs");

test("a saved conditional permission changes only the selected transition and simulator", async (t) => {
  const gui = await require("../../gui/server")({ port: "0", chooseFolder: null });
  t.after(() => gui.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1330, height: 860 } });
  page.setDefaultTimeout(12000);
  const design = await sample("go");
  const policy = design.modules[0].behavior.workflowPolicy;
  policy.rules.push({ id: "ordinary", condition: { field: "quantity", op: "lte", value: "5" } });
  await page.addInitScript((d) => {
    if (!localStorage.getItem("kimepop.design.1"))
      localStorage.setItem("kimepop.design.1", JSON.stringify(d));
  }, design);
  const read = () =>
    page.evaluate(
      () => JSON.parse(localStorage.getItem("kimepop.design.1")).modules[0].behavior.workflowPolicy,
    );
  await page.goto("http://127.0.0.1:" + gui.address().port + "/?module=claim&view=workflow");
  const dialog = page.locator("dialog[open]").last();
  const button = (name) => page.getByRole("button", { name, exact: true });
  const edit = button("Edit guard from draft to submitted");
  await edit.press("Enter");
  const capture = async (name) => {
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "permission-" + name + ".png") });
  };
  await capture("open");
  await dialog.getByText("Conditional permission", { exact: true }).click();
  await dialog.getByRole("button", { name: /^Standard rule ·/ }).press("Enter");
  await page.getByRole("option", { name: "ordinary", exact: true }).press("Enter");
  const extra = dialog.getByLabel("Additional permission", { exact: true });
  await extra.fill("role:admin");
  await button("Review transition").click();
  await dialog
    .getByText(/Choose a separate conditional permission/)
    .first()
    .waitFor();
  await extra.fill("claims:large");
  for (const [width, scale] of [
    [1330, 100],
    [768, 100],
    [320, 200],
  ]) {
    await page.setViewportSize({ width, height: 800 });
    await page.evaluate((s) => (document.documentElement.style.fontSize = s + "%"), scale);
    await extra.scrollIntoViewIfNeeded();
    await capture(width);
    assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    assert.equal(await extra.inputValue(), "claims:large");
  }
  await button("Review transition").click();
  await dialog
    .getByText(/claims:large/)
    .first()
    .waitFor();
  await button("Apply transition").click();
  await edit.waitFor();
  await page.setViewportSize({ width: 1330, height: 860 });
  await page.reload();
  await edit.waitFor();
  const saved = await read();
  assert.equal(saved.guards[0].unlessRule, "ordinary");
  assert.equal(saved.guards[0].extraPermission, "claims:large");
  assert.deepEqual(saved.guards[1], policy.guards[1]);
  await button("Simulate draft to submitted").click();
  await dialog.getByLabel("Sample evidence").fill("checked");
  const amount = dialog.getByLabel("Sample quantity");
  const run = async (word) => {
    await button("Run simulation").click();
    await dialog.getByRole("status").filter({ hasText: word }).waitFor();
  };
  await amount.fill("5");
  await run(/passed/);
  await amount.fill("6");
  await run(/Additional permission required/);
  await dialog.getByLabel(/Explicit grants/).fill("claims:large");
  await run(/passed/);
  await page.keyboard.press("Escape");
  assert.deepEqual(await read(), saved);
});
