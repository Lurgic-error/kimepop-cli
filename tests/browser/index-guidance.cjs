const { chromium } = require("playwright");
const test = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, rmSync } = require("node:fs");
const path = require("node:path"),
  os = require("node:os");

test(
  "index guidance distinguishes a shared prefix, reverse order and an existing field declaration",
  { timeout: 70000 },
  async (t) => {
    const root = mkdtempSync(path.join(os.tmpdir(), "guidance-"));
    const prev = process.env.KIMEPOP_GUI_HOME;
    process.env.KIMEPOP_GUI_HOME = root;
    t.after(() => {
      rmSync(root, { recursive: true, force: true });
      if (prev === undefined) delete process.env.KIMEPOP_GUI_HOME;
      else process.env.KIMEPOP_GUI_HOME = prev;
    });
    const gui = await require("../../gui/server")({ port: "0" });
    t.after(() => gui.close());
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1120, height: 820 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(12000);
    const requests = [];
    page.on("request", (r) => {
      if (r.method() === "POST") requests.push(new URL(r.url()).pathname);
    });
    const { starter } = await import("../../gui/web/design.mjs");
    const b = (name) => page.getByRole("button", { name, exact: true }).first();
    const pick = async (label, value) => {
      await page.getByRole("button", { name: new RegExp("^" + label + " · ") }).click();
      await page.getByRole("option", { name: value, exact: true }).click();
    };
    const dialog = page.locator("dialog.domain-form[open]").first();
    const shot = async (name) => {
      if (process.env.KP_EVIDENCE)
        await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "guidance-" + name + ".png") });
    };
    await page.goto("http://127.0.0.1:" + gui.address().port + "/?view=indexes&module=product");
    for (const runtime of ["go", "node"]) {
      const design = { ...starter(), runtime, nodeDatabase: "postgres" };
      const m = design.modules[0];
      m.fields.find((f) => f.name === "stock").options = { index: true };
      m.behavior = { indexes: [{ fields: { name: 1, sku: -1 }, options: { unique: true } }] };
      await page.evaluate((d) => localStorage.setItem("kimepop.design.1", JSON.stringify(d)), design);
      await page.reload();
      await b("Add index").click();
      await b("Add column").click();
      await pick("Column 2", "price");
      assert.match(await dialog.innerText(), /same leading column, name/);
      assert.match(await dialog.innerText(), /name ↑, sku ↓/);
      assert.match(await dialog.innerText(), /unique combination/i);
      await shot(runtime + "-shared");
      await pick("Column 2", "sku");
      await pick("Direction 1", "Descending");
      assert.match(await dialog.innerText(), runtime === "go" ? /reverse|backward/i : /equality/i);
      await shot(runtime + "-reverse");
      await b("Remove column 2").click();
      await pick("Column 1", "stock");
      await pick("Direction 1", "Ascending");
      assert.match(await dialog.innerText(), /field index on stock/i);
      assert.ok(await b("Preview SQL").isDisabled());
      await b("Save index").click();
      await dialog
        .getByRole("alert")
        .filter({ hasText: /field index|Field indexes/ })
        .first()
        .waitFor();
      assert.ok(await dialog.isVisible());
      await pick("Column 1", "price");
      assert.ok(await b("Preview SQL").isEnabled());
      await b("Save index").click();
      await b("Edit index price").waitFor();
    }
    assert.deepEqual(
      requests.filter((x) => ["/database", "/indexes", "/apply", "/generate"].includes(x)),
      [],
    );
  },
);
