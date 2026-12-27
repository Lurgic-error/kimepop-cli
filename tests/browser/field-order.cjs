const { test } = require("node:test");
const assert = require("node:assert/strict");
const { browserType } = require("./fixture-engine.cjs");
const gui = require("../../gui/server");

test("editable fields and properties name every column and follow keyboard moves in authored order", async (t) => {
  const host = await gui({ port: "0", chooseFolder: null });
  t.after(() => host.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  for (const runtime of ["go", "node"]) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(3500);
    const button = (name) => page.getByRole("button", { name, exact: true });
    const table = page.locator("#module table");
    const names = () => table.getByRole("textbox").evaluateAll((rows) => rows.map((row) => row.value));
    const columns = async (nested) => {
      const headers = table.getByRole("columnheader");
      assert.equal(await headers.count(), 6);
      for (const [index, heading] of [
        nested ? "Move property" : "Move field",
        "Field name",
        "Type",
        "Required",
        "Array",
        nested ? "Property actions" : "Field actions",
      ].entries()) {
        assert.equal(
          await table.getByRole("columnheader", { name: heading, exact: true }).count(),
          1,
          heading,
        );
        assert.equal(await headers.nth(index).getAttribute("scope"), "col");
      }
      assert.equal(await table.locator("thead :is(button,[aria-sort])").count(), 0);
    };
    const move = async (nested) => {
      await columns(nested);
      const initial = await names();
      const grip = table.locator(".grip");
      const positions = () =>
        table
          .locator("tbody tr:first-child td")
          .evaluateAll((cells) => cells.map((cell) => cell.offsetWidth));
      const before = await positions();
      await grip.first().press("Enter");
      await button("Position · Position 1").press("Enter");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      await page.keyboard.press("Escape");
      await button("Keep editing").press("Enter");
      await button("Position · Position 2").waitFor();
      assert.deepEqual(await names(), initial);
      await button("Move").press("Enter");
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      assert.deepEqual(await names(), [initial[1], initial[0], ...initial.slice(2)]);
      assert.ok(
        await grip.nth(1).evaluate((el) => document.activeElement === el),
        "focus follows the moved field",
      );
      assert.deepEqual(await positions(), before);
    };
    const base = "http://127.0.0.1:" + host.address().port + "/";
    await page.goto(base+"?view=fields");
    await button("Add field").waitFor();
    await page.evaluate((runtime) => {
      const data = JSON.parse(localStorage.getItem("kimepop.design.1"));
      data.runtime = runtime;
      const text = (name) => ({ name, type: "string", arg: "", required: false, array: false });
      data.modules[0].fields = [
        text("title"),
        { ...text("box"), type: "object", properties: [text("height"), text("depth"), text("width")] },
        text("location"),
      ];
      localStorage.setItem("kimepop.design.1", JSON.stringify(data));
    }, runtime);
    await page.reload();
    await button("Properties (3)").waitFor();
    await move(false);
    await page.setViewportSize({ width: 320, height: 810 });
    await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
    await button("Properties (3)").press("Enter");
    await move(true);
    await page.goto(base + "?view=field-rules&module=product");
    await button("Field").press("Enter");
    await button("Field").press("Enter");
    assert.equal(await page.locator("th[aria-sort]").getAttribute("aria-sort"), "descending");
    await page.goto(base+"?view=fields");
    await button("Properties (3)").waitFor();
    assert.deepEqual(await names(), ["box", "title", "location"]);
    await button("Properties (3)").press("Enter");
    assert.deepEqual(await names(), ["depth", "height", "width"]);
    await page.close();
  }
});
