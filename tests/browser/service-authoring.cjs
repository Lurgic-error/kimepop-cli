const test = require("node:test"),
  assert = require("node:assert/strict");
const path = require("node:path"),
  fs = require("node:fs");
const { browserType } = require("./fixture-engine.cjs");
const { unzipSync, strFromU8 } = require("fflate");
const gui = require("../../gui/server");

for (const runtime of ["go", "node"]) {
  test(
    runtime + " authors independent services, assigns modules and protects unfinished edits",
    async (t) => {
      const host = await gui({ port: "0", chooseFolder: null });
      t.after(() => host.close());
      const browser = await browserType.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(5200);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.name));
      const go = "http://127.0.0.1:" + host.address().port + "/";
      const button = (name, root = page) => root.getByRole("button", { name, exact: true });
      const dialog = page.getByRole("dialog").last(),
        field = (name) => dialog.getByLabel(name, { exact: true });
      const click = (name) => button(name, dialog).click();
      const state = () => page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")));
      const form = page.getByRole("form");
      const entry = (name) => form.getByLabel(name, { exact: true });
      const proceed = (name) => button(name, form).click();
      const finish = async (kind) => {
        await proceed("Continue");
        await proceed("Review " + kind);
        await proceed(kind === "service" ? "Create service" : "Add module");
        await form.waitFor({ state: "hidden" });
      };
      await page.goto(go + "?view=fields");
      await button(runtime === "node" ? "Node.js" : "Go").click();
      await button("Console", page.locator("#rail")).click();
      await page.locator('[data-view="services"]').first().click();
      await button("Standalone").click();
      await button("Create service").click();
      await entry("Service name").fill("identity");
      await entry("First module").fill("invoice");
      await proceed("Continue");
      await form
        .getByRole("alert")
        .filter({ hasText: /reserves/i })
        .waitFor();
      assert.equal(await entry("First module").inputValue(), "invoice");
      await entry("Service name").fill("billing");
      await page.keyboard.press("Escape");
      await click("Keep editing");
      assert.equal(await entry("Service name").inputValue(), "billing");
      const note = async (label) => {
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        if (process.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(process.env.KP_EVIDENCE, "author-" + runtime + "-" + label + ".png"),
          });
      };
      await page.setViewportSize({ width: 320, height: 630 });
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "200%";
      });
      await page.emulateMedia({ colorScheme: "dark" });
      await note("mobile");
      await finish("service");
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      const row = page.locator(".service-row").filter({ hasText: "billing" });
      await row.waitFor();
      assert.equal((await state()).modules.find((m) => m.name === "invoice").service, "billing");
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "";
      });
      await page.setViewportSize({ width: 768, height: 910 });
      await button("Create service").click();
      await entry("Service name").fill("BILLING");
      await entry("First module").fill("receipt");
      await proceed("Continue");
      await form
        .getByRole("alert")
        .filter({ hasText: /already exists/ })
        .waitFor();
      await proceed("Cancel");
      await click("Discard changes");
      assert.equal((await state()).modules.length, 4);
      await button("Add module", page.locator(".console-page")).click();
      await entry("Module name").fill("receipt");
      await form.getByRole("button", { name: /^Placement/ }).click();
      await page.getByRole("option", { name: "Module in billing", exact: true }).click();
      await finish("module");
      await button("2 modules in billing", row).click();
      await button("View module receipt").waitFor();
      await page.goBack();
      await button("2 modules in billing", row).waitFor();
      await button("Add module", page.locator(".console-page")).click();
      await entry("Module name").fill("line");
      await form.getByRole("button", { name: /^Parent module/ }).click();
      await page.getByRole("option", { name: "invoice", exact: true }).click();
      assert.equal(await form.getByRole("button", { name: /^Placement/ }).count(), 0);
      await finish("module");
      assert.equal((await state()).modules.find((m) => m.name === "invoice/line").service, "billing");
      await note("tablet");
      await page.reload();
      await button("3 modules in billing", row).press("Enter");
      await button("View module invoice").click();
      await button("Edit module").click();
      await field("Domain (optional)").fill("sales");
      await page.evaluate(() => history.back());
      await click("Keep editing");
      assert.equal(await field("Domain (optional)").inputValue(), "sales");
      assert.equal(new URL(page.url()).searchParams.get("view"), "module");
      assert.equal(new URL(page.url()).searchParams.get("module"), "invoice");
      await click("Apply changes");
      assert.equal((await state()).modules.find((m) => m.name === "invoice").domain, "sales");
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.emulateMedia({ colorScheme: "light" });
      await note("desktop");
      const got = page.waitForEvent("download", { timeout: 55000 });
      await button("Generate project").click();
      const zip = unzipSync(fs.readFileSync(await (await got).path()));
      const manifest = JSON.parse(strFromU8(zip["inventory-api/services.json"])).services;
      assert.deepEqual(
        manifest.map((s) => s.name),
        ["inventory-api", "billing", "identity"],
      );
      assert.deepEqual(manifest.find((s) => s.name === "billing").owns.sort(), [
        "invoice",
        "invoice/line",
        "receipt",
      ]);
      assert.deepEqual(errors, []);
    },
  );
}

test("removing a module or a workflow stage previews named effects and supports cancellation", async (t) => {
  const host = await gui({ port: "0", chooseFolder: null });
  t.after(() => host.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(3000);
  await page.goto("http://127.0.0.1:" + host.address().port + "/?view=fields");
  const click = (name) => page.getByRole("button", { name, exact: true }).last().click();
  const preview = page.getByRole("dialog").last();
  await click("Edit module");
  await click("Remove");
  const text = await preview.innerText();
  for (const content of [
    "product",
    "5 fields",
    "name",
    "sku",
    "price",
    "3 statuses",
    "draft",
    "active",
    "archived",
  ])
    assert.ok(text.includes(content), content);
  await click("Cancel");
  await click("Cancel");
  await click("Remove status active");
  await preview.getByText(/1 status/).waitFor();
  assert.ok((await preview.innerText()).includes("active"));
  await click("Cancel");
  await click("Remove status active");
  await click("Remove status");
  assert.equal(await page.getByRole("button", { name: "Remove status active", exact: true }).count(), 0);
});
