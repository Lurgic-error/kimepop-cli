const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { editor } = require("./fixture-editor.cjs");
const focused = (n) => n === document.activeElement;
const snap = async (page, label) => {
  if (process.env.KP_EVIDENCE)
    await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "shell-" + label + ".png") });
};
for (const runtime of ["go", "node"]) {
  async function fields(t) {
    const { starter } = await import("../../gui/web/design.mjs");
    const ctx = await editor(t, { ...starter(), runtime });
    await ctx.open("fields");
    const trigger = ctx.main.getByRole("button", { name: /^Type 1 · / }).first();
    return { ...ctx, trigger };
  }
  test(runtime + " type search keeps text editing keys and the active draft", async (t) => {
    const { page, trigger } = await fields(t);
    const field = page.getByLabel("Field name 1", { exact: true });
    await field.fill("inventoryCode");
    await trigger.press("Enter");
    const search = page.locator(".options input");
    await page.keyboard.press("Control+c");
    assert.equal(await search.inputValue(), "", "a copy shortcut must not replace a search");
    await search.fill("zero-matches");
    await search.press("Enter");
    await page.getByText("No matches", { exact: true }).waitFor();
    await search.fill("stri");
    await search.press("Home");
    assert.ok(await search.evaluate(focused), "Home edits the search");
    await search.press("End");
    assert.equal(await search.evaluate((n) => n.selectionStart), 4);
    await search.press("ArrowDown");
    await page.keyboard.press("Escape");
    assert.ok(await trigger.evaluate(focused));
    assert.equal(await field.inputValue(), "inventoryCode");
    await trigger.click();
    await search.fill("money");
    await search.press("Enter");
    await page.getByRole("button", { name: "Type 1 · money", exact: true }).waitFor();
    assert.equal(await field.inputValue(), "inventoryCode");
  });
  test(runtime + " type list aligns to the trigger and closes with the old editor", async (t) => {
    const { page, trigger } = await fields(t);
    await page.setViewportSize({ width: 320, height: 540 });
    await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
    await trigger.evaluate((n) => n.scrollIntoView({ block: "center" }));
    await trigger.click();
    const list = page.locator(".options");
    await list.waitFor();
    const b = await trigger.boundingBox(),
      p = await list.boundingBox();
    await snap(page, runtime + "-picker");
    assert.ok(p.x >= 0 && p.y >= 0 && p.x + p.width <= 320.5 && p.y + p.height <= 540.5);
    assert.ok(
      Math.min(Math.abs(b.x - p.x), Math.abs(b.x + b.width - p.x - p.width)) < 1,
      JSON.stringify({ b, p }),
    );
    await page.keyboard.press("Escape");
    assert.ok(await trigger.evaluate(focused));
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.evaluate(() => (document.documentElement.style.fontSize = "100%"));
    await trigger.click();
    await page.evaluate(() => document.querySelector("#editor .views button[aria-pressed=false]").click());
    await page.getByRole("heading", { name: "Project schema", exact: true }).waitFor();
    await list.waitFor({ state: "detached", timeout: 1200 });
  });
}

test("the compact schema keeps its settings action visible and opens the current project", async (t) => {
  const { page, open, main, narrow } = await editor(t);
  await open("schema");
  await narrow();
  const summary = main.locator("button.summary");
  await summary.focus();
  await snap(page, "schema-settings");
  const visible = await summary.evaluate((n) => {
    const r = n.getBoundingClientRect();
    return (
      r.width >= 44 &&
      r.height >= 44 &&
      n.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
    );
  });
  assert.ok(visible, "the settings button must be visible at its keyboard stop");
  await summary.press("Enter");
  await main.getByRole("heading", { name: "Project settings", exact: true }).waitFor();
  assert.equal(await main.getByLabel("Project name", { exact: true }).inputValue(), "inventory-api");
  await page.goBack();
  await main.getByRole("heading", { name: "Project schema", exact: true }).waitFor();
  await page.setViewportSize({ width: 1440, height: 845 });
  await page.evaluate(() => (document.documentElement.style.fontSize = "100%"));
  await summary.waitFor();
  assert.match(await summary.innerText(), /inventory-api/);
});
