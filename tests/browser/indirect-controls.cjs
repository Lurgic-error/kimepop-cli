const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { confirm } = require("../../scripts/acceptance/control-receipt.cjs");
const { browserType } = require("./fixture-engine.cjs");
const { editor } = require("./fixture-editor.cjs");

for (const runtime of ["go", "node"]) {
  test(
    runtime + " saved design reaches a new workspace with exactly the chosen modules and fields",
    async (t) => {
      const { starter, field } = await import("../../gui/web/design.mjs");
      const design = {
        ...starter(),
        name: "shippingdesk",
        runtime,
        database: "sqlite",
        nodeDatabase: "sqlite",
      };
      design.modules[0].fields.push(field("deliveryCode", "string", true));
      const first = await editor(t, design, { prefix: "delivery-save-" + runtime });
      await first.open("fields&module=product");
      await first.main.getByLabel("Field name 6", { exact: true }).waitFor();
      const read = (ctx) => ctx.page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")));
      const stored = await read(first);
      const [file] = await Promise.all([
        first.page.waitForEvent("download"),
        first.b("Save design", first.top).press("Enter"),
      ]);
      assert.equal(file.suggestedFilename(), "shippingdesk.kimepop.json");
      const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-export-test-")));
      t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
      const copy = path.join(folder, file.suggestedFilename());
      await file.saveAs(copy);
      assert.deepEqual(JSON.parse(fs.readFileSync(copy, "utf8")), stored);
      confirm("design-json");
      const second = await editor(
        t,
        { ...starter(), name: "receiving" },
        { prefix: "delivery-import-" + runtime },
      );
      await second.open("fields&module=product");
      const upload = async () => {
        const [picker] = await Promise.all([
          second.page.waitForEvent("filechooser"),
          second.b("Open design", second.top).click(),
        ]);
        assert.equal(picker.isMultiple(), false);
        assert.equal(await picker.element().getAttribute("id"), "upload");
        await picker.setFiles(copy);
        const review = second.page.getByRole("dialog", { name: "Open design?" });
        await review.getByText("Replace 1 draft, receiving, with shippingdesk?", { exact: true }).waitFor();
        return review;
      };
      await second.b("Cancel", await upload()).press("Enter");
      assert.equal((await read(second)).name, "receiving");
      const review = await upload();
      await second.page.setViewportSize({ width: 768, height: 870 });
      await second.page.emulateMedia({ colorScheme: "dark" });
      await second.snapshot("review");
      await second.b("Open design", review).press("Enter");
      await review.waitFor({ state: "hidden" });
      await second.page.reload();
      const position = stored.modules[0].fields.findIndex((f) => f.name === "deliveryCode") + 1;
      assert.equal(
        await second.main.getByLabel("Field name " + position, { exact: true }).inputValue(),
        "deliveryCode",
      );
      const reopened = await read(second);
      assert.equal(reopened.runtime, runtime);
      assert.equal(reopened.name, "shippingdesk");
      assert.deepEqual(reopened.modules, stored.modules);
    },
  );

  test(
    runtime + " link choices survive collapse, cancelled dismissal, the Edit field jump and a reload",
    async (t) => {
      const { starter, field } = await import("../../gui/web/design.mjs");
      const design = { ...starter(), runtime, database: "sqlite", nodeDatabase: "sqlite" };
      design.modules[1].statuses = ["open", "closed"];
      design.modules[0].fields.push({
        ...field("partner", "ref"),
        arg: "category",
        options: { status: ["closed"] },
      });
      const { open, page, b, main, snapshot } = await editor(t, design, {
        prefix: "delivery-rule-" + runtime,
      });
      await open("field-rules");
      await b("Configure product.partner").press("Enter");
      const dialog = page.getByRole("dialog", { name: "Field settings" });
      const selected = dialog.locator('.link-requirements input[type="hidden"]');
      const requirements = b("Link requirements", dialog);
      assert.equal(await selected.inputValue(), JSON.stringify(["closed"]));
      await dialog.getByRole("button", { name: /^Allowed statuses · / }).click();
      await page.getByRole("option", { name: "open", exact: true }).press("Enter");
      await requirements.press("Enter");
      assert.equal(await requirements.getAttribute("aria-expanded"), "false");
      assert.equal(await selected.inputValue(), JSON.stringify(["closed", "open"]));
      await page.keyboard.press("Escape");
      await b("Keep editing", page).press("Enter");
      assert.equal(await selected.inputValue(), JSON.stringify(["closed", "open"]));
      await snapshot("held");
      await b("Apply and edit field", dialog).click();
      await dialog.waitFor({ state: "hidden" });
      await page.waitForURL(
        (url) => !url.searchParams.has("view") && url.searchParams.get("module") === "product",
      );
      const name = main.getByLabel("Field name 6", { exact: true });
      assert.deepEqual(await name.evaluate((el) => [el.value, el === document.activeElement]), [
        "partner",
        true,
      ]);
      await page.reload();
      await main.locator("h1").waitFor();
      const saved = await page.evaluate(() =>
        JSON.parse(localStorage.getItem("kimepop.design.1")).modules.find((m) => m.name === "product"),
      );
      const links = saved.fields.filter((f) => f.name === "partner");
      assert.equal(links.length, 1);
      assert.deepEqual(links[0].options.status, ["closed", "open"]);
      confirm("link-mirror");
      confirm("edit-submit");
    },
  );
}

test("combined workspace uses the selected design files and leaves its source unchanged", async (t) => {
  const { starter, projectModel } = await import("../../gui/web/design.mjs");
  const { open, page, b, snapshot } = await editor(t, null, { prefix: "delivery-combine" });
  await open("projects");
  const raw = () => page.evaluate(() => localStorage.getItem("kimepop.design.1"));
  const original = await raw();
  assert.ok(original);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-design-choices-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const files = ["delivery", "invoicing", "excluded"].map((name, i) => {
    const design = { ...starter(), name, runtime: i === 1 ? "node" : "go" };
    design.architecture = projectModel.architectureFor(design);
    const file = path.join(dir, name + ".json");
    fs.writeFileSync(file, JSON.stringify(design), { mode: 0o600, flag: "wx" });
    return file;
  });
  await b("Combine designs", page).press("Enter");
  const dialog = page.getByRole("dialog", { name: "Combine designs" });
  const [picker] = await Promise.all([
    page.waitForEvent("filechooser"),
    b("Choose designs", dialog).press("Enter"),
  ]);
  assert.ok(picker.isMultiple());
  assert.ok(
    await dialog
      .locator('input[type="file"]')
      .evaluate(
        (input, chooser) => input === chooser && input.accept.split(",").includes(".json"),
        picker.element(),
      ),
  );
  await picker.setFiles(files);
  for (const file of files) await b("Remove " + path.basename(file), dialog).waitFor();
  await b("Remove excluded.json", dialog).press("Enter");
  await b("Continue", dialog).press("Enter");
  await dialog.getByLabel("Workspace name").fill("Route desk");
  await b("Review import", dialog).press("Enter");
  await dialog.getByText("2 designs → 2 services · 6 modules", { exact: true }).waitFor();
  await snapshot("review");
  assert.equal(await raw(), original);
  await b("Create draft", dialog).press("Enter");
  await page.waitForURL(
    (url) => url.searchParams.has("service") && url.searchParams.get("view") === "overview",
  );
  await b("Architecture", page).first().press("Enter");
  const summary = page.locator(".architecture-stage .graph-title");
  await summary.getByText("Route desk", { exact: true }).waitFor();
  await page.reload();
  await summary.getByText("2 services · 6 modules", { exact: true }).waitFor();
  const services = page.locator(".arch-node");
  assert.equal(await services.count(), 2);
  assert.equal(await services.filter({ hasText: /delivery/i }).count(), 1);
  assert.equal(await services.filter({ hasText: /invoicing/i }).count(), 1);
  assert.equal(await services.filter({ hasText: /excluded/i }).count(), 0);
  assert.equal(await raw(), original);
});

test(
  "Go workspace loads and applies its own stylesheet after refresh",
  { skip: !process.env.KIMEPOP_GUI_TEST_GO },
  async (t) => {
    const fixture = require("../fixtures/go-workspace.cjs")(t);
    delete process.env.KIMEPOP_GUI_GO_WORKSPACE;
    const app = await require("../fixtures/go-workspace-console.cjs")(t, fixture);
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(16000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.name));
    const css = page.waitForResponse(app.origin + "/go-workspace.css");
    await page.goto(app.url);
    assert.equal((await css).status(), 200);
    const refresh = page.getByRole("button", { name: "Refresh workspace", exact: true });
    const [reply] = await Promise.all([
      page.waitForResponse(app.origin + "/project"),
      refresh.press("Enter"),
    ]);
    assert.equal(reply.status(), 200);
    await page.waitForFunction(() => !document.querySelector("#module")?.inert);
    const note = page.locator(".go-manifest .go-note:visible").first();
    await note.waitFor();
    assert.deepEqual(
      await note.evaluate((el) => {
        const style = getComputedStyle(el);
        const sheet = document.querySelector('link[href="/go-workspace.css"]').sheet;
        return [
          Array.from(sheet.cssRules).some((rule) => rule.selectorText === ".go-manifest .go-note"),
          Math.round((parseFloat(style.lineHeight) / parseFloat(style.fontSize)) * 100),
        ];
      }),
      [true, 150],
    );
    assert.deepEqual(errors, []);
    confirm("workspace-style");
  },
);
