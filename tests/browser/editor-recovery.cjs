const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { unzipSync } = require("fflate");
const { editor, sourceEditor } = require("./fixture-editor.cjs");

const draft = (page) => page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")));
const action = (scope, name) => scope.getByRole("button", { name, exact: true });

test("invalid owner, module and workspace links all return to the correct draft", async (t) => {
  const { page, base, main, b, current, open, ready, snapshot, narrow } = await editor(t);
  await open("fields&module=product");
  await main.getByLabel("Field name 2", { exact: true }).fill("warehouseSku");
  await page.waitForFunction(
    () => JSON.parse(localStorage.getItem("kimepop.design.1"))?.modules[0].fields[1].name === "warehouseSku",
  );
  const before = await draft(page);
  for (const query of [
    "overview&module=unknown",
    "overview&owner=unknown",
    "fields&module=unknown",
    "module&module=product&module=product",
    "overview&module=product",
    "module-config&module=category&owner=unknown",
  ]) {
    await page.goto(base + "?view=" + query);
    await b("Back to overview").waitFor();
    assert.match(await main.getByRole("alert").innerText(), /Unknown or ambiguous/);
    await b("Back to overview").press("Enter");
    await ready("overview");
    assert.equal(current().has("module") || current().has("owner"), false);
    await b("View schema").waitFor();
  }
  await page.goto(base + "?service=unknown");
  await main.getByText("Workspace unavailable", { exact: true }).waitFor();
  await narrow();
  await snapshot("invalid-service");
  await b("Return to builder").click();
  await b("View schema").waitFor();
  assert.equal(current().has("service"), false);
  assert.deepEqual(await draft(page), before);
});

test("a failed new-project import offers a full reload and preserves the previous design", async (t) => {
  const { page, main, base, b, open, snapshot } = await editor(t);
  await open("overview");
  await b("View schema").waitFor();
  const before = await draft(page);
  await page.route("**/project-form.js", (route) => route.fulfill({ status: 503, body: "" }), { times: 1 });
  await page.goto(base + "?view=new-project");
  await b("Reload").waitFor();
  await snapshot("reconnect");
  await b("Reload").click();
  await main.getByLabel("Project name", { exact: true }).waitFor();
  assert.equal(await main.getByLabel("Project name", { exact: true }).inputValue(), "");
  assert.deepEqual(await draft(page), before);
});

test("a blank field editor starts the first module and returns to its field list", async (t) => {
  const { blank } = await import("../../gui/web/design.mjs");
  const { main, b, current, open, ready, page } = await editor(t, { ...blank(), name: "fielddesk" });
  await open("fields");
  await b("Add module", main.locator("#module")).click();
  await ready("create-module");
  await main.getByLabel("Module name", { exact: true }).fill("shipment");
  await b("Continue").press("Enter");
  await b("Add field").click();
  await main.getByLabel("Field name 1", { exact: true }).fill("weight");
  await b("Review module").click();
  await b("Add module").click();
  await ready("module");
  assert.equal(current().get("module"), "shipment");
  assert.deepEqual(
    (await draft(page)).modules.map((m) => [m.name, m.fields.map((f) => f.name)]),
    [["shipment", ["weight"]]],
  );
});

test("nested object breadcrumbs retain edited values and a denied clipboard offers selectable CLI commands", async (t) => {
  const { starter, field } = await import("../../gui/web/design.mjs");
  const design = starter();
  const object = (name, child) => ({ ...field(name, "object"), properties: [child] });
  design.modules[0].fields.push(object("destination", object("address", field("city"))));
  const { main, open, page, b, current, snapshot, narrow } = await editor(t, design);
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async () => {
          throw new DOMException("Denied", "NotAllowedError");
        },
      },
    }),
  );
  await open("fields&module=product");
  const down = () => b("Properties (1)").press("Enter");
  await down();
  await down();
  await main.getByLabel("Field name 1", { exact: true }).fill("town");
  const crumbs = main.getByRole("navigation", { name: "Object path" });
  await b("product", crumbs).click();
  assert.ok(await main.locator("#add-field").evaluate((e) => e === document.activeElement));
  await down();
  await down();
  assert.equal(await main.getByLabel("Field name 1", { exact: true }).inputValue(), "town");
  await b("destination", crumbs).press("Enter");
  assert.equal(await main.getByLabel("Field name 1", { exact: true }).inputValue(), "address");
  await b("product", crumbs).press("Enter");
  assert.equal(current().get("module"), "product");
  await page.locator("#copy").press("Enter");
  const dialog = page.getByRole("dialog", { name: "Copy commands" });
  const script = dialog.getByLabel("CLI commands", { exact: true });
  await script.waitFor();
  await narrow();
  await snapshot("clipboard");
  await script.click();
  await script.press(process.platform === "darwin" ? "Meta+a" : "Control+a");
  const value = await script.inputValue();
  assert.match(value, /kimepop-go .*inventory-api/);
  assert.match(value, /town:string/);
  assert.equal(
    await script.evaluate(
      (el) => el.readOnly && el.selectionStart === 0 && el.selectionEnd === el.value.length,
    ),
    true,
  );
  await page.keyboard.press("Escape");
  assert.ok(await page.locator("#copy").evaluate((e) => e === document.activeElement));
  await page.reload();
  await down();
  await down();
  assert.equal(await main.getByLabel("Field name 1", { exact: true }).inputValue(), "town");
});

for (const runtime of process.env.KIMEPOP_GUI_TEST_GO ? ["go", "node"] : ["node"]) {
  test(
    runtime + " reopens the intended project from an expired local link without reusing old permissions",
    async (t) => {
      const { page, main, base, b, project, initial, snapshot, narrow } = await sourceEditor(t, runtime, {
        database: "sqlite",
      });
      const replies = [];
      page.on("response", (r) => {
        if (r.url().endsWith("/project")) replies.push(r.status());
      });
      await page.goto(base + "?view=schema#project=00000000-0000-0000-0000-000000000000");
      await b("Open project").waitFor();
      assert.match(await main.innerText(), /no longer active/);
      await narrow();
      await snapshot("expired");
      await b("Open project").click();
      const chooser = page.getByRole("dialog", { name: "Open an existing project" });
      await action(chooser, "Choose folder…").first().press("Enter");
      await main.getByText("fielddesk", { exact: true }).first().waitFor();
      await main.locator("h1").waitFor();
      assert.deepEqual(replies, [403, 200]);
      assert.equal(project.read().revision, initial.revision);
    },
  );

  test(
    runtime + " managed IAM modules open the correct administration route without exposing the raw editor",
    async (t) => {
      const { page, main, b, visit, project, initial, current, snapshot } = await sourceEditor(t, runtime, {
        database: "sqlite",
        iam: true,
      });
      for (const [name, view] of [
        ["roles", "roles"],
        ["users", "users"],
        ["sessions", "users"],
      ]) {
        await visit("fields&module=" + name);
        assert.equal(await b("Add field").count(), 0);
        const pending = page.waitForResponse((r) => r.url().endsWith("/admin"), { timeout: 30000 });
        await b("Manage " + name).press("Enter");
        const res = await pending;
        assert.equal(res.status(), 200);
        assert.equal(current().get("view"), view);
        await main.getByText("Built-in IAM", { exact: true }).first().waitFor();
        assert.equal(await b("Add field").count(), 0);
        if (name === "roles") await snapshot("iam-page");
      }
      assert.equal(project.read().revision, initial.revision);
    },
  );

  test(
    runtime + " project tools export one standalone identity service with reviewed permission names",
    async (t) => {
      const { page, main, b, visit, project, initial, snapshot, narrow } = await sourceEditor(t, runtime, {
        database: "sqlite",
      });
      let sent = 0;
      page.on("request", (r) => {
        if (r.url().endsWith("/identity")) sent++;
      });
      await visit("fields&module=shipment");
      await b("Project tools").click();
      const [file, response] = await Promise.all([
        page.waitForEvent("download", { timeout: 90000 }),
        page.waitForResponse((r) => r.url().endsWith("/identity"), { timeout: 90000 }),
        b("Export standalone IAM", page).press("Enter"),
      ]);
      assert.equal(response.status(), 200);
      assert.equal(response.request().postDataJSON().revision, initial.revision);
      assert.equal(file.suggestedFilename(), "identity.zip");
      const bytes = fs.readFileSync(await file.path());
      const files = unzipSync(bytes);
      const registry = JSON.parse(Buffer.from(files["identity/.kimepop/consumer-permissions.json"]));
      assert.ok(registry.includes("shipment:read"));
      const paths = Object.keys(files);
      assert.ok(
        paths.every(
          (k) =>
            k.startsWith("identity/") &&
            !k.includes("/shipment/") &&
            !k.endsWith("/.env") &&
            !k.endsWith(".db"),
        ),
      );
      const iamPath =
        runtime === "node"
          ? "identity/src/modules/roles/role.spec.js"
          : "identity/internal/modules/roles/role.spec.json";
      assert.ok(files[iamPath]?.length, "Include the standalone role declaration");
      const dialog = page.locator("dialog[open]").last();
      await narrow();
      await snapshot("identity-export");
      const openExtracted = action(dialog, "Open extracted project");
      const visible = await openExtracted.evaluate((button) => {
        const card = button.closest("dialog").getBoundingClientRect(),
          rect = button.getBoundingClientRect();
        return rect.top >= card.top && rect.bottom <= Math.min(innerHeight, card.bottom);
      });
      assert.ok(visible, "Keep the next action in view at 320px with enlarged text");
      await dialog.locator("summary").filter({ hasText: "Setup instructions" }).press("Enter");
      assert.match(
        await dialog.locator("details[open] pre").innerText(),
        /private database.*JWT.*administrator/,
      );
      const [repeat] = await Promise.all([
        page.waitForEvent("download"),
        action(dialog, "Download again").click(),
      ]);
      assert.ok(fs.readFileSync(await repeat.path()).equals(bytes));
      assert.equal(sent, 1);
      assert.equal(initial.revision, project.read().revision);
      assert.equal(await dialog.getAttribute("aria-label"), "Project generated");
      assert.equal(
        await dialog.evaluate((node) =>
          [node, node.querySelector(".body")].every((e) => e.scrollWidth <= e.clientWidth + 1),
        ),
        true,
      );
      await action(dialog, "Open extracted project").press("Enter");
      await page.getByRole("dialog", { name: "Open an existing project" }).waitFor();
      assert.equal(await main.getByLabel("Field name 1", { exact: true }).inputValue(), "label");
    },
  );
}
