// Optional read-only checks against a locally running generated inventory register.
const test = require("node:test");
const assert = require("node:assert/strict");
const { browserType } = require("../../tests/browser/fixture-engine.cjs");
const verifyLayout = require("./register-layout.cjs");
const port = process.env.KP_INVENTORY_PORT;
test(
  "Generated register in dark mode preserves search and receipt focus",
  {
    timeout: 120000,
    skip: port ? false : "Set KP_INVENTORY_PORT to the development inventory port on loopback",
  },
  async (t) => {
    assert.match(port, /^[1-9][0-9]{0,4}$/);
    assert.ok(Number(port) < 65536);
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({
      colorScheme: "dark",
      reducedMotion: "reduce",
      viewport: { width: 1120, height: 780 },
    });
    const origin = "http://127.0.0.1:" + port;
    await page.route("**/*", (r) =>
      new URL(r.request().url()).origin === origin && r.request().method() === "GET"
        ? r.continue()
        : r.abort(),
    );
    await page.goto(origin + "/portal");
    const button = (name) => page.getByRole("button", { name, exact: true });
    const summary = page.getByRole("region", { name: "Register summary" });
    await summary.waitFor();
    const original = await summary.innerText();
    const search = page.getByRole("searchbox", { name: "Search records" });
    await search.fill("NoMatchForLocalRegisterLayout");
    await search.press("Enter");
    await summary.getByText("0 matching records", { exact: true }).waitFor();
    await search.fill("");
    await button("Search").click();
    await summary.getByText("All search terms", { exact: true }).waitFor();
    assert.equal(await summary.innerText(), original);
    await verifyLayout(page);
    const receipt = button("Find a receipt");
    await receipt.press("Enter");
    const code = page.getByRole("textbox", { name: "Receipt code" });
    await code.waitFor();
    assert.ok(await code.evaluate((el) => el === document.activeElement));
    await code.press("Escape");
    await code.waitFor({ state: "hidden" });
    assert.ok(await receipt.evaluate((el) => el === document.activeElement));
  },
);
