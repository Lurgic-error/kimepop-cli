const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const host = require("../../gui/server");

async function fixture(t) {
  const server = await host({ port: 0, chooseFolder: null });
  t.after(() => server.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 820 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(3600);
  await page.goto("http://127.0.0.1:" + server.address().port + "/");
  await page.waitForSelector("#editor h1");
  await page.evaluate(async () => {
    const { grid } = await import("/admin.js");
    const rows = [
      ["Kit 10", -2, "-10.00", "2026-12-01T10:00:00+03:00", ["b", "c"]],
      ["Kit 2", -10, "-2.00", "2026-12-01T08:00:00Z", ["z"]],
      ["Kit 3", 0, "9007199254740992.22", "2026-12-01T07:30:00Z", []],
      ["Kit 4", null, "9007199254740992.01", null, ["*"]],
      ["Kit 5", 10, "0.00", "2026-12-01T11:00:00Z", ["a", "b", "c"]],
    ].map(([id, price, balance, at, permissions]) => ({ id, price, balance, at, permissions }));
    window.reviewed = [];
    const wrapper = document.createElement("div");
    wrapper.className = "adm";
    wrapper.append(
      grid({
        title: "Stock",
        key: "stock",
        items: rows,
        columns: [
          { key: "id", title: "Stock number" },
          { key: "price", title: "Price" },
          { key: "balance", title: "Balance", type: "decimal" },
          { key: "at", title: "Created", type: "timestamp" },
          {
            key: "permissions",
            title: "Grants",
            sortValue: (r) => (r.permissions.includes("*") ? Infinity : r.permissions.length),
            draw: (r) => String(r.permissions.includes("*") ? "All" : r.permissions.length),
          },
        ],
        bulk: {
          verb: "Review",
          eligible: () => true,
          itemId: (r) => r.id,
          run: (items) => (window.reviewed = items.map((r) => r.id)),
        },
      }),
    );
    document.querySelector("#editor").replaceChildren(wrapper);
  });
  return page;
}
async function capture(page, name) {
  if (process.env.KP_EVIDENCE)
    await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "workspace-" + name + ".png") });
}
const orders = {
  "Stock number": [2, 3, 4, 5, 10],
  Price: [2, 10, 3, 5, 4],
  Balance: [10, 2, 5, 4, 3],
  Created: [10, 3, 2, 5, 4],
  Grants: [3, 2, 10, 5, 4],
};
test("workspace grid orders typed values without changing selected identities", async (t) => {
  const page = await fixture(t);
  const grid = page.getByRole("region", { name: "Stock" });
  const ids = () => grid.locator('td[data-label="Stock number"]').allTextContents();
  const selected = grid.getByRole("checkbox", { name: "Select record Kit 2" });
  await selected.press("Space");
  const errors = [];
  for (const [name, order] of Object.entries(orders)) {
    const button = grid.getByRole("button", { name, exact: true });
    for (const direction of ["ascending", "descending"]) {
      await button.press("Enter");
      if (name === "Price" && direction === "ascending") await capture(page, "order");
      const desc = order.slice().reverse();
      if (["Price", "Created"].includes(name)) desc.push(desc.shift());
      const expected = (direction === "ascending" ? order : desc).map((id) => "Kit " + id);
      const actual = await ids();
      if (String(actual) !== String(expected)) errors.push({ name, direction, expected, actual });
      assert.ok(await selected.isChecked());
      assert.ok(await button.evaluate((node) => document.activeElement === node));
      assert.equal(await grid.locator("th[aria-sort]").getAttribute("aria-sort"), direction);
    }
  }
  await page.getByRole("button", { name: "Review", exact: true }).click();
  assert.deepEqual(await page.evaluate(() => window.reviewed), ["Kit 2"]);
  await page.getByLabel("Search Stock", { exact: true }).fill("Kit 10");
  assert.deepEqual(await ids(), ["Kit 10"]);
  assert.equal(await page.getByRole("button", { name: "Review", exact: true }).count(), 0);
  await page.getByText("Selection cleared after filtering.", { exact: true }).first().waitFor();
  assert.deepEqual(errors, []);
});
test("workspace sort buttons reserve space, fit the compact grid and keep keyboard focus", async (t) => {
  const page = await fixture(t);
  const grid = page.getByRole("region", { name: "Stock" });
  const button = grid.getByRole("button", { name: "Stock number", exact: true });
  const before = await button.boundingBox();
  await button.click();
  const after = await button.boundingBox();
  await page.setViewportSize({ width: 320, height: 650 });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await button.press("Enter");
  await capture(page, "compact");
  assert.ok(await button.evaluate((node) => document.activeElement === node));
  assert.ok(await grid.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  assert.ok(
    await grid
      .locator("thead th:visible")
      .evaluateAll((headers) => headers.every((h) => Math.abs(h.offsetWidth - h.parentNode.offsetWidth) < 2)),
    "Stack sort controls at 320 px and 200% text",
  );
  assert.ok(Math.abs(before.width - after.width) < 1, "Sort direction must not move its neighbours");
});

test("amounts compare only within a matching unit or currency and retain exact displayed digits", async (t) => {
  const page = await fixture(t);
  await page.evaluate(async () => {
    const { grid } = await import("/admin.js");
    document.querySelector(".adm").replaceChildren(
      grid({
        title: "Delivery",
        items: [
          ["Z", "2.10", "USD", "kg"],
          ["Y", "1234567.90", "TZS", "g"],
          ["X", "2.01", "USD", "kg"],
        ].map(([id, value, currency, unit]) => ({
          id,
          cost: { amount: value, currency },
          weight: { value, unit },
        })),
        columns: [
          { key: "id", title: "Label" },
          { key: "cost", title: "Cost", type: "money" },
          { key: "weight", title: "Weight", type: "quantity" },
        ],
      }),
    );
  });
  for (const name of ["Cost", "Weight"]) {
    const button = page.getByRole("button", { name, exact: true });
    const labels = () => page.locator('td[data-label="Label"]').allTextContents();
    await button.click();
    assert.deepEqual(await labels(), ["Y", "X", "Z"]);
    await button.click();
    assert.deepEqual(await labels(), ["Z", "X", "Y"]);
  }
  assert.deepEqual(await page.locator('td[data-label="Cost"]').allTextContents(), [
    "2.10 USD",
    "2.01 USD",
    "1,234,567.90 TZS",
  ]);
  assert.deepEqual(await page.locator('td[data-label="Weight"]').allTextContents(), [
    "2.10 kg",
    "2.01 kg",
    "1,234,567.90 g",
  ]);

  for (const amount of ["1,234,567.90", "1234567.90"]) {
    await page.getByLabel("Search Delivery", { exact: true }).fill(amount);
    assert.deepEqual(await page.locator('td[data-label="Label"]').allTextContents(), ["Y"]);
  }
  assert.ok(
    await page
      .locator('td[data-label="Cost"]')
      .evaluate((cell) => getComputedStyle(cell).textAlign === "end"),
  );
});
