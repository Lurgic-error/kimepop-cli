const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const { editor } = require("./fixture-editor.cjs");

test("overview, guide, service and module navigation keep the owner and reject invalid direct links", async (t) => {
  const { page, main, top, rail, b, current, snapshot, ready, open, narrow } = await editor(t);
  await open("overview");
  await b("View schema").press("Enter");
  await ready("schema");
  await b("Quick search", rail).click();
  const search = page.getByLabel("Search tools", { exact: true });
  await search.fill("supplier");
  await search.press("Enter");
  await page.waitForFunction(
    () => document.activeElement?.getAttribute("aria-label") === "Open supplier fields",
  );
  assert.equal(current().get("view"), "schema");
  await open("module&module=supplier");
  await ready("module");
  assert.equal(current().get("module"), "supplier");
  await b("inventory-api").click();
  await ready("service");
  assert.equal(current().get("owner"), "inventory-api");
  await b("Add module").click();
  const name = page.getByLabel("Module name", { exact: true });
  await name.waitFor();
  assert.equal(await name.inputValue(), "");
  await b("Cancel", page).last().click();
  await open("service-list");
  await b("Service architecture").click();
  await ready("services");
  await open("service&owner=inventory-api&owner=inventory-api");
  await main.getByText("Item unavailable", { exact: true }).waitFor();
  await b("Back to overview").click();
  await ready("overview");
  await b("Guide", rail).click();
  await page.getByText("Field types and CLI notation", { exact: true }).click();
  await narrow();
  const guide = page.getByRole("dialog", { name: "Project builder guide" });
  const notation = guide.locator("details[open]").filter({ hasText: "Field types and CLI notation" });
  assert.match(await notation.innerText(), /42 field types/);
  await notation.locator("summary").scrollIntoViewIfNeeded();
  await snapshot("guide-open");
  await page.keyboard.press("Escape");
  await guide.waitFor({ state: "hidden" });
  await b("Project navigation", top).click();
  await page.getByLabel("Find module", { exact: true }).filter({ visible: true }).fill("supp");
  await b("Clear module search", page).filter({ visible: true }).press("Enter");
  const input = page.getByLabel("Find module", { exact: true }).filter({ visible: true });
  assert.equal(await input.inputValue(), "");
  assert.ok(await input.evaluate((el) => el === document.activeElement));
  await b("Add module", page.getByRole("dialog").last()).click();
  await name.waitFor();
  await snapshot("mobile-add");
});

test("mobile shortcut pagination reaches the final module by name in its own draft", async (t) => {
  const { blank, moduleSpec, field } = await import("../../gui/web/design.mjs");
  const modules = Array.from({ length: 53 }, (_, i) => ({
    ...moduleSpec("unit" + i),
    fields: [field("label", "string", true)],
  }));
  const { page, top, b, current, snapshot, ready, open, narrow } = await editor(t, {
    ...blank(),
    name: "directory",
    modules,
  });
  await open("overview");
  await narrow();
  await b("Project navigation", top).click();
  const more = b("Show more modules", page);
  await more.press("Enter");
  await more.press("Enter");
  await more.waitFor({ state: "hidden" });
  const last = page.getByRole("button", { name: /^unit52\b/ }).filter({ visible: true });
  await last.scrollIntoViewIfNeeded();
  await snapshot("final-module");
  await last.click();
  await page.waitForURL((url) => url.searchParams.get("module") === "unit52");
  assert.ok(["fields", null].includes(current().get("view")));
  assert.equal(await page.getByLabel("Field name 1", { exact: true }).inputValue(), "label");
});

test(
  "a second download is identical to the generated archive without resubmission",
  { timeout: 120000 },
  async (t) => {
    const { page, b, top, open, narrow, snapshot } = await editor(t);
    await open("overview");
    let generates = 0;
    page.on("request", (r) => {
      if (new URL(r.url()).pathname === "/generate") generates++;
    });
    const zip = async (button) => {
      const file = page.waitForEvent("download", { timeout: 70000 });
      await button.click();
      const downloaded = await file;
      return fs.readFileSync(await downloaded.path());
    };
    const first = await zip(b("Generate project", top));
    await narrow();
    const summary = page.getByText("Setup instructions", { exact: true });
    await summary.click();
    const help = page.locator("details.terminal-help[open]");
    assert.match(await help.innerText(), /PostgreSQL[\s\S]+go run/);
    await snapshot("setup");
    const actions = await page
      .locator("dialog[open]")
      .getByRole("button", { name: /^(Open extracted project|Download again)$/ })
      .evaluateAll((bs) => bs.map((b) => b.offsetHeight));
    assert.equal(actions.length, 2);
    assert.equal(actions[0], actions[1], "ZIP recovery actions have equal height");
    const again = await zip(b("Download again", page));
    assert.deepEqual(first, again);
    assert.equal(generates, 1);
  },
);

test("IAM configuration validates incompatible ownership and persists independent database selections", async (t) => {
  const { page, b, main, open, narrow, snapshot } = await editor(t);
  await open("roles");
  const wizard = page.getByRole("dialog", { name: "Configure IAM", exact: true });
  const configure = b("Configure IAM", main);
  const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")));
  const choose = async (name, value) => {
    await wizard.getByRole("button", { name: new RegExp("^" + name + " · ") }).press("Enter");
    await page.getByRole("option", { name: value, exact: true }).press("Enter");
    await b(name + " · " + value, wizard).waitFor();
  };
  await configure.press("Enter");
  await choose("Database", "MySQL");
  const enterprise = wizard.getByLabel("Enterprise profile", { exact: true });
  await enterprise.check();
  await b("Apply changes", wizard).click();
  const error = wizard.locator('[role="alert"]');
  await error.filter({ hasText: /enterprise|PostgreSQL/i }).waitFor();
  assert.equal((await saved()).database, "postgres");
  await snapshot("invalid-iam");
  await choose("Database", "PostgreSQL");
  assert.equal(await error.textContent(), "", "A keyboard selection clears resolved validation");
  await choose("Database", "MySQL");
  await b("Apply changes", wizard).click();
  await error.filter({ hasText: /enterprise|PostgreSQL/i }).waitFor();
  await enterprise.uncheck();
  assert.equal(
    await error.textContent(),
    "",
    "A corrected database profile clears the incompatible profile error",
  );
  await choose("Identity and access management", "Standalone IAM service");
  await choose("IAM database", "SQLite");
  await b("Apply changes", wizard).click();
  await wizard.waitFor({ state: "hidden" });
  await page.reload();
  await configure.click();
  await b("IAM database · SQLite", wizard).waitFor();
  await b("Database · MySQL", wizard).waitFor();
  await b("Node.js", wizard).click();
  await choose("Database", "MongoDB");
  await choose("IAM database", "PostgreSQL");
  await narrow();
  await snapshot("mixed-iam");
  const geometry = await wizard.evaluate((el) => {
    const triggers = [...el.querySelectorAll("button.picker")];
    const items = [...el.querySelectorAll("footer button")];
    return {
      clipped: triggers.filter(
        (b) => b.scrollHeight > b.clientHeight + 1 || b.scrollWidth > b.clientWidth + 1,
      ).length,
      buttons: items.map((b) => b.offsetHeight),
      reachable: items.every((b) => b.getBoundingClientRect().bottom <= innerHeight + 1),
    };
  });
  assert.equal(geometry.clipped, 0, "All picker text is visible");
  assert.equal(geometry.buttons[0], geometry.buttons[1], "IAM footer buttons are equal height");
  assert.ok(geometry.reachable, "Keep the final step visible while the form scrolls");
  await b("Apply changes", wizard).press("Enter");
  await wizard.waitFor({ state: "hidden" });
  await page.reload();
  await configure.waitFor();
  const design = await saved();
  assert.equal(design.runtime, "node");
  assert.equal(design.nodeDatabase, "mongodb");
  assert.equal(design.iam, "standalone");
  assert.equal(design.iamDatabase, "postgres");
  assert.equal(design.database, "mysql");
});

for (const [runtime, type] of [
  ["node", "ref"],
  ["go", "polymorphicRef"],
]) {
  test(
    runtime + " " + type + " supports an explicit self link and a first peer inside its own service",
    async (t) => {
      const { blank, moduleSpec, field } = await import("../../gui/web/design.mjs");
      const primary = { ...moduleSpec("item"), fields: [field("sku")] };
      const team = {
        ...moduleSpec("team"),
        service: "directory",
        fields: [
          { ...field("parent", type), arg: "team" },
          { ...field("externalRef", "objectId"), arg: "Account" },
        ],
      };
      const { page, b, main, base, current, snapshot, ready } = await editor(t, {
        ...blank(),
        name: "catalog",
        modules: [primary, team],
        serviceProfiles: [{ name: "directory", runtime, database: "sqlite" }],
      });
      const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")));
      const fields = () => page.goto(base + "?module=team");
      await fields();
      const model = main.getByLabel("Model 2", { exact: true });
      await model.fill("Member");
      const self = "team · This module";
      if (type === "ref") {
        await b("Related module 1 · " + self).waitFor();
      } else {
        assert.equal(await main.getByRole("checkbox", { name: self, exact: true }).isChecked(), true);
      }
      await snapshot(runtime + "-first-peer");
      const add = b("Add related module");
      assert.equal(await add.count(), 1, "A single-module service needs a direct path to add its first peer");
      if (runtime === "node") {
        await page.setViewportSize({ width: 320, height: 710 });
        await page.emulateMedia({ colorScheme: "dark" });
        await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
      } else {
        await page.setViewportSize({ width: 768, height: 880 });
        await page.emulateMedia({ forcedColors: "active" });
      }
      await add.scrollIntoViewIfNeeded();
      await snapshot(runtime + "-add-peer");
      const clipped = await main
        .locator(".module-fields tr")
        .filter({ has: add })
        .locator("button, label.box")
        .evaluateAll((elements) =>
          elements
            .filter(
              (el) =>
                el.scrollHeight > el.clientHeight + 1 ||
                el.scrollWidth > el.clientWidth + 1 ||
                el.getBoundingClientRect().right > innerWidth + 1 ||
                el.getBoundingClientRect().left < 0,
            )
            .map((el) => el.textContent),
        );
      assert.deepEqual(clipped, [], "All related field controls are reachable and fully labelled");
      await add.press("Enter");
      await ready("create-module");
      assert.equal(current().get("owner"), "directory");
      await main.getByLabel("Module name", { exact: true }).fill("division");
      await b("Continue").click();
      await b("Add field").click();
      await main.getByLabel("Field name 1", { exact: true }).fill("label");
      await b("Review module").click();
      await b("Add module").click();
      await ready("module");
      assert.equal(current().get("module"), "division");
      assert.equal((await saved()).modules.find((m) => m.name === "division").service, "directory");
      await fields();
      await model.waitFor();
      assert.equal(await model.inputValue(), "Member");
      assert.equal(await add.count(), 0);
      if (type === "ref") {
        await b("Related module 1 · " + self).click();
        assert.equal(await page.getByRole("option", { name: "item", exact: true }).count(), 0);
        await page.getByRole("option", { name: "division", exact: true }).press("Enter");
      } else {
        await main.getByRole("checkbox", { name: "division", exact: true }).check();
      }
      await b((runtime === "node" ? "Node.js" : "Go") + " settings").click();
      const settings = page.getByRole("dialog", { name: "Configure directory" });
      await settings.getByRole("button", { name: /^Service database ·/ }).click();
      await page.getByRole("option", { name: "PostgreSQL", exact: true }).click();
      await b("Save service", settings).click();
      await settings.waitFor({ state: "hidden" });
      await page.reload();
      await model.waitFor();
      const design = await saved();
      assert.equal(
        design.modules.find((m) => m.name === "team").fields[0].arg,
        type === "ref" ? "division" : "team,division",
      );
      assert.deepEqual(design.serviceProfiles, [{ name: "directory", runtime, database: "postgres" }]);
      assert.deepEqual(
        design.modules.find((m) => m.name === "item"),
        primary,
      );
      await snapshot(runtime + "-peer-saved");
    },
  );
}

test("reviewing a blocked removal opens the owning module on the map even with duplicate names", async (t) => {
  const { scenario } = await import("../../examples/designer/scenario.mjs");
  const project = scenario();
  const map = project.architecture;
  const beta = map.services.find((item) => item.name === "beta");
  const resource = map.resources.find((r) => r.name === "entry" && r.service === beta.name);
  const { page, b, base, ready, current, snapshot } = await editor(t, project);
  await page.goto(base + "?module=entry&memberId=" + beta.id);
  await b("Edit module").press("Enter");
  const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")));
  const before = await saved();
  const form = page.getByRole("dialog", { name: "Edit module" });
  const info = form.locator("details").filter({ hasText: "Module dependencies" });
  await info.locator("summary").first().click();
  assert.match(await info.innerText(), /place/);
  assert.match(await info.innerText(), /reserve/);
  await form.getByLabel("Module name", { exact: true }).fill("ticket");
  const blocked = page.getByRole("dialog", { name: "Module in use" });
  await b("Remove", form).click();
  assert.match(await blocked.innerText(), /reserve/);
  assert.match(await blocked.innerText(), /beta \/ entry · 3 contracts/);
  await snapshot("review-impact");
  await b("Back to module", blocked).press("Enter");
  await blocked.waitFor({ state: "hidden" });
  assert.equal(await form.getByLabel("Module name", { exact: true }).inputValue(), "ticket");
  await b("Remove", form).click();
  await b("Review architecture", blocked).click();
  await b("Keep editing", page).click();
  assert.equal(await form.getByLabel("Module name", { exact: true }).inputValue(), "ticket");
  await b("Remove", form).click();
  await b("Review architecture", blocked).press("Enter");
  await b("Discard changes", page).press("Enter");
  await ready("architecture");
  await b("Select beta").waitFor();
  await snapshot("blocked-review");
  assert.deepEqual((await saved()).modules, before.modules);
  assert.equal(current().get("node"), beta.id, "Review retains the specific service owner");
  assert.equal(current().get("resource"), resource.id, "Review selects the affected resource");
  assert.equal(current().get("projectId"), map.project.id);
  await b("Open module entry").filter({ visible: true }).first().click();
  await ready("module");
  assert.equal(current().get("memberId"), beta.id);
  assert.equal(current().get("module"), "entry");
});
