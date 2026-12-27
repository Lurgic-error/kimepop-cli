const test = require("node:test");
const assert = require("node:assert/strict");
const { editor } = require("./fixture-editor.cjs");
const focused = async (locator) => locator.evaluate((el) => el === document.activeElement);
const choice = (scope, label) => scope.getByRole("group", { name: label, exact: true });
async function inset(group) {
  const layout = await group.evaluate((el) => {
    const controls = [...el.querySelectorAll(":scope>button[aria-pressed]")].map((button) =>
      button.getBoundingClientRect(),
    );
    const active = el.querySelector("[aria-pressed=true]").getBoundingClientRect();
    const r = el.getBoundingClientRect();
    return {
      widths: controls.map((b) => b.width),
      adjacent: controls.slice(1).every((b, i) => Math.abs(b.x - controls[i].right) < 1),
      inset: Math.min(
        active.left - r.left,
        r.right - active.right,
        active.top - r.top,
        r.bottom - active.bottom,
      ),
    };
  });
  assert.ok(layout.inset >= 3, JSON.stringify(layout));
  assert.ok(layout.adjacent);
  assert.ok(Math.max(...layout.widths) - Math.min(...layout.widths) < 1);
}
async function picker(group, label) {
  const control = group.locator('button[aria-haspopup="listbox"]');
  await control.waitFor();
  assert.ok(
    await control.evaluate((el) => Math.abs(el.offsetWidth - el.parentElement.clientWidth) <= 1),
    label + " fills the compact group",
  );
  assert.equal(await group.getByRole("button").count(), 1);
  assert.equal(await control.getAttribute("aria-label"), label);
  return control;
}
for (const runtime of ["go", "node"])
  test(
    runtime + " designer reflows project and field choices without changing the draft or route",
    async (t) => {
      const { starter } = await import("../../gui/web/design.mjs");
      const { page, main, open, narrow, b, snapshot, ready } = await editor(
        t,
        { ...starter(), runtime },
        { prefix: "designer-" + runtime },
      );
      page.setDefaultTimeout(3800);
      const size = (width) => page.setViewportSize({ width, height: 836 });
      await open("new-project");
      const name = main.getByLabel("Project name", { exact: true });
      await name.fill("delivery");
      const lang = choice(main, "Runtime");
      await inset(lang);
      await snapshot("runtime-1440");
      const selected = lang.locator('[aria-pressed="true"]');
      const value = await selected.innerText();
      const label = "Runtime · " + (value.includes("Node") ? "Node.js" : "Go");
      const url = page.url();
      await size(768);
      await inset(lang);
      await snapshot("runtime-768");
      await size(481);
      await inset(lang);
      await selected.focus();
      await size(480);
      await snapshot("runtime-480");
      const select = await picker(lang, label);
      assert.ok(await focused(select));
      await select.press("Enter");
      await page.keyboard.press("End");
      await page.keyboard.press("Escape");
      assert.ok(await focused(select));
      assert.equal(page.url(), url);
      await select.click();
      const desired = label.endsWith("Go") ? "Node.js" : "Go";
      await page.getByRole("option", { name: desired, exact: true }).click();
      assert.ok(await focused(await picker(lang, "Runtime · " + desired)));
      assert.equal(await name.inputValue(), "delivery");
      await b("Continue").click();
      const identity = choice(main, "Identity placement");
      await narrow();
      const external = await picker(identity, "Identity placement · External");
      await external.press("Enter");
      await snapshot("placement-open");
      await page.keyboard.press("End");
      await page.keyboard.press("Enter");
      const standalone = await picker(identity, "Identity placement · Standalone");
      await standalone.scrollIntoViewIfNeeded();
      await snapshot("placement-320");
      await standalone.click();
      await page.evaluate(() => (document.documentElement.style.fontSize = "100%"));
      await size(1440);
      await b("Standalone", identity).waitFor();
      assert.ok(await focused(b("Standalone", identity)));
      assert.equal(await b("Standalone", identity).getAttribute("aria-pressed"), "true");
      await inset(identity);
      await b("Embedded", identity).click();
      await inset(identity);
      await snapshot("placement-1440");
      await b("External", identity).click();
      await inset(identity);
      await b("Back").click();
      assert.equal(await name.inputValue(), "delivery");
      await b("Cancel").click();
      await page.getByRole("button", { name: "Discard changes" }).click();
      await open("fields&module=product");
      await size(480);
      const editorMode = choice(main, "Editor view");
      const field = await picker(editorMode, "Editor view · Fields");
      await field.click();
      await page.getByRole("option", { name: "Schema", exact: true }).click();
      await ready("schema");
      await picker(editorMode, "Editor view · Schema");
      assert.equal(new URL(page.url()).searchParams.get("module"), "product");
      await open("module&module=product");
      const moduleMode = choice(main, "Module view");
      await (await picker(moduleMode, "Module view · Details")).click();
      await page.getByRole("option", { name: "Configure", exact: true }).click();
      await ready("module-config");
      const config = await picker(moduleMode, "Module view · Configure");
      assert.ok(await focused(config));
      await b("Module permissions").waitFor();
      await snapshot("module-480");
      await size(1440);
      await b("Configure", moduleMode).waitFor();
      await inset(moduleMode);
      assert.ok(await focused(b("Configure", moduleMode)));
    },
  );
