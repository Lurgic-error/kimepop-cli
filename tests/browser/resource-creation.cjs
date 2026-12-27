const test = require("node:test");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { execFileSync } = require("node:child_process");
const gui = require("../../gui/server");

async function setup(t, project) {
  const savedHome = process.env.KIMEPOP_GUI_HOME;
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-resource-home-"));
  process.env.KIMEPOP_GUI_HOME = stateDir;
  t.after(() => {
    if (savedHome === undefined) delete process.env.KIMEPOP_GUI_HOME;
    else process.env.KIMEPOP_GUI_HOME = savedHome;
    fs.rmSync(stateDir, { recursive: true, force: true });
  });
  const host = await gui({ port: "0", chooseFolder: project ? async () => project : null });
  t.after(() => host.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(8500);
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  t.after(() => assert.deepEqual(errors, []));
  const base = "http://127.0.0.1:" + host.address().port + "/";
  const form = page.getByRole("form");
  const button = (name, scope = form) => scope.getByRole("button", { name, exact: true });
  const pick = async (name, option) => {
    await form.getByRole("button", { name: new RegExp("^" + name + " ·") }).press("Enter");
    await page.getByRole("option", { name: option, exact: true }).press("Enter");
  };
  const field = (name) => form.getByLabel(name, { exact: true });
  const state = () => page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")));
  const capture = async (label) => {
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, label + ".png") });
    const overflow = await page.evaluate(() =>
      [
        document.documentElement,
        document.getElementById("editor"),
        ...document.querySelectorAll(".resource-create :is(button,section,header,footer,.picker,.control)"),
      ]
        .filter((x) => x.scrollWidth > x.clientWidth + 1)
        .map((x) => [x.tagName, x.className, x.clientWidth, x.scrollWidth]),
    );
    assert.deepEqual(overflow, [], label);
  };
  return { page, base, form, button, pick, field, state, capture };
}
test("service creation keeps a private draft, validates ownership and saves once after review", async (t) => {
  const { page, base, form, button, pick, field, state, capture } = await setup(t);
  await page.goto(base + "?view=create-service");
  await page.locator("#module").waitFor();
  await field("Service name").waitFor();
  const before = await state();
  await capture("service-details");
  await field("Service name").fill("inventory-api");
  await field("First module").fill("invoice");
  await button("Continue").click();
  await form
    .getByRole("alert")
    .filter({ hasText: /distinct/ })
    .waitFor();
  await field("Service name").fill("billing");
  await pick("Service runtime", "Node.js");
  await pick("Service database", "SQLite");
  await field("Domain (optional)").fill("sales");
  await field("Domain (optional)").press("Enter");
  await button("Add field").click();
  await field("Field name 1").fill("invoiceId");
  await button("Review service").click();
  await form
    .getByRole("alert")
    .filter({ hasText: /reserved/i })
    .waitFor();
  await field("Field name 1").fill("paid");
  const type = form.getByRole("button", { name: /^Type 1 ·/ });
  await type.press("Enter");
  await page.keyboard.press("Escape");
  assert.ok(await type.evaluate((x) => document.activeElement === x));
  await pick("Type 1", "boolean");
  await field("Required 1").press("Space");
  await button("Add field").click();
  await field("Field name 2").fill("paid");
  await button("Review service").click();
  await form
    .getByRole("alert")
    .filter({ hasText: /duplicate/i })
    .waitFor();
  await field("Field name 2").fill("tags");
  await field("Array 2").press("Space");
  await page.setViewportSize({ width: 768, height: 840 });
  await page.emulateMedia({ colorScheme: "dark" });
  await capture("starter-fields-tablet");
  await button("Back").click();
  assert.equal(await field("First module").inputValue(), "invoice");
  await field("Domain (optional)").fill("orders");
  await button("Continue").click();
  assert.equal(await field("Field name 2").inputValue(), "tags");
  await button("Review service").click();
  for (const value of [
    "billing",
    "invoice",
    "orders",
    "Node.js",
    "SQLite",
    "paid",
    "boolean",
    "tags",
    "string",
  ])
    assert.ok((await form.innerText()).includes(value), value);
  assert.deepEqual(await state(), before);
  await capture("service-review-dark");
  await page.setViewportSize({ width: 320, height: 480 });
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await button("Back").click();
  await field("Field name 1").focus();
  await capture("starter-fields-zoom");
  await type.click();
  const open = page.getByRole("listbox", { name: "Type 1" });
  const popup = await open.boundingBox();
  assert.ok(popup.y >= 0 && popup.x >= 0 && popup.x + popup.width <= 320 && popup.y + popup.height <= 480);
  await capture("type-picker-zoom");
  await page.keyboard.type("bool");
  assert.equal(await page.getByRole("option").count(), 1);
  await page.keyboard.press("Enter");
  await button("Review service").click();
  await page.emulateMedia({ forcedColors: "active" });
  await button("Create service").focus();
  await capture("review-forced-zoom");
  await button("Create service").press("Enter");
  await form.waitFor({ state: "hidden" });
  const data = await state();
  assert.deepEqual(data.serviceProfiles, [{ name: "billing", runtime: "node", database: "sqlite" }]);
  const invoices = data.modules.filter((m) => m.name === "invoice");
  assert.equal(invoices.length, 1);
  assert.equal(invoices[0].service, "billing");
  assert.equal(invoices[0].domain, "orders");
  assert.deepEqual(
    invoices[0].fields.map((f) => [f.name, f.type, f.required, f.array]),
    [
      ["paid", "boolean", true, false],
      ["tags", "string", false, true],
    ],
  );
  await page.reload();
  await button("Edit field paid", page.locator("#module")).waitFor();
  assert.deepEqual(await state(), data);
});

test("module routes reject ambiguous context, retain guards and inherit ownership", async (t) => {
  const { page, base, form, button, pick, field, state, capture } = await setup(t);
  await page.goto(base + "?view=fields");
  await page.getByRole("button", { name: "Edit module", exact: true }).waitFor();
  await page.evaluate(() => {
    const d = JSON.parse(localStorage.getItem("kimepop.design.1"));
    d.modules.push({ name: "invoice", service: "billing", domain: "", statuses: [], fields: [] });
    localStorage.setItem("kimepop.design.1", JSON.stringify(d));
  });
  for (const query of [
    "parent=absent",
    "owner=billing&owner=billing",
    "parent=invoice&parent=invoice",
    "owner=",
    "owner=unknown",
    "owner=inventory-api&parent=invoice",
    "module=product",
  ]) {
    await page.goto(base + "?view=create-module&" + query);
    await page
      .locator("#module [role=alert]")
      .filter({ hasText: /unknown|ambiguous/i })
      .waitFor();
    assert.equal(await form.count(), 0);
  }
  await page.goto(base + "?view=create-module&owner=billing&parent=invoice");
  await field("Module name").fill("line");
  await capture("child-owner");
  assert.ok((await form.innerText()).includes("billing"));
  await button("Continue").click();
  await button("Review module").click();
  await button("Add module").click();
  await form.waitFor({ state: "hidden" });
  assert.equal((await state()).modules.find((m) => m.name === "invoice/line").service, "billing");
  await page.goto(base + "?view=create-module");
  await field("Module name").fill("piece");
  await pick("Parent module", "invoice/line");
  await button("Continue").click();
  await button("Review module").click();
  await button("Add module").click();
  await form.waitFor({ state: "hidden" });
  await page.reload();
  await page.getByRole("button", { name: "Edit module", exact: true }).waitFor();
  assert.equal((await state()).modules.find((m) => m.name === "invoice/line/piece").service, "billing");
  await capture("nested-owner");
  await page.goto(base + "?view=create-module");
  await field("Module name").fill("credit");
  await pick("Placement", "Independent service");
  await field("Service name").fill("lending");
  await pick("Parent module", "invoice");
  assert.equal(await field("Service name").count(), 0);
  await pick("Parent module", "None");
  assert.equal(await field("Service name").inputValue(), "lending");
  await button("Continue").click();
  await button("Add field").click();
  await field("Field name 1").fill("balance");
  await page.keyboard.press("Escape");
  const dialog = page.getByRole("dialog", { name: "Unsaved changes" });
  await button("Keep editing", dialog).click();
  assert.equal(await field("Field name 1").inputValue(), "balance");
  await button("Cancel").click();
  await button("Discard changes", dialog).click();
  await form.waitFor({ state: "hidden" });
  assert.equal(
    (await state()).modules.some((m) => m.name === "credit"),
    false,
  );
});

for (const runtime of ["go", "node"])
  test(
    runtime + " stages a new module in an existing project and writes only after source review",
    async (t) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-new-module-"));
      t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
      const go = runtime === "go",
        root = path.join(dir, "catalog");
      const run = (cwd, ...args) =>
        execFileSync(
          go ? process.env.KIMEPOP_GO || "kimepop-go" : process.execPath,
          go ? args : [require.resolve("../../bin/cli"), ...args],
          { cwd, stdio: "pipe" },
        );
      run(dir, "new", "catalog", "--db", "sqlite");
      run(root, "m", "item", "-f", "name:string!");
      run(root, "add-iam");
      const { page, base, form, button, field } = await setup(t, root);
      const global = (name) => button(name, page).last();
      await page.goto(base + "?view=fields");
      await global("Open project").click();
      await global("Choose folder…").click({timeout:60000});
      await global("Review changes").waitFor({timeout:60000});
      const session = new URL(page.url()).hash;
      await page.goto(base + "?view=create-module&parent=users" + session);
      await page
        .locator("#module [role=alert]")
        .filter({ hasText: /unknown|ambiguous/i })
        .waitFor();
      assert.equal(await form.count(), 0);
      await page.goto(base + "?view=create-module" + session);
      await field("Module name").fill("receipt");
      assert.equal(await form.getByRole("button", { name: /^Placement/ }).count(), 0);
      await button("Continue").click();
      await button("Add field").click();
      await field("Field name 1").fill("receiptCode");
      await button("Review module").click();
      await button("Add module").click();
      await form.waitFor({ state: "hidden" });
      const folder = path.join(root, go ? "internal" : "src", "modules", "receipt");
      assert.equal(fs.existsSync(folder), false);
      await global("Review changes").click({timeout:60000});
      await global("Apply changes").click({timeout:60000});
      await global("Done").click({timeout:60000});
      await page.reload();
      const file = fs.readdirSync(folder).find((name) => name.includes(".spec."));
      assert.ok(fs.readFileSync(path.join(folder, file), "utf8").includes("receiptCode"));
      await global("Edit field receiptCode").waitFor();
    },
  );

test("service details allow a direct database choice and guard unfinished fields on Back", async (t) => {
  const { page, base, form, button, pick, field, state, capture } = await setup(t);
  await page.goto(base + "?view=services");
  const create = button("Create service", page.locator("#module"));
  await create.click();
  await field("Service name").fill("orders");
  await field("First module").fill("salesOrder");
  await pick("Service database", "SQLite");
  await form.getByRole("button", { name: "Service runtime · Go", exact: true }).waitFor();
  await form.getByText("Unsaved changes", { exact: true }).waitFor();
  const route = page.url();
  const snapshot = await state();
  await button("Continue").click();
  await button("Add field").click();
  await field("Field name 1").fill("quantity");
  await button("Remove field 1").click();
  const prompt = page.getByRole("dialog", { name: "Remove starter field?" });
  await prompt.getByText(/1 field.*salesOrder.*quantity/).waitFor();
  await button("Keep field", prompt).click();
  await page.evaluate(() => history.back());
  const leave = page.getByRole("dialog", { name: "Unsaved changes" });
  await button("Keep editing", leave).click();
  assert.equal(page.url(), route);
  assert.equal(await field("Field name 1").inputValue(), "quantity");
  await button("Add field").click();
  await field("Field name 2").fill("quantity");
  await button("Review service").click();
  assert.ok(
    await field("Field name 2").evaluate(
      (node) =>
        node.matches(":focus") && node.parentElement.nextElementSibling?.getAttribute("role") === "alert",
    ),
  );
  await capture("service-inline-validation");
  await button("Remove field 2").click();
  await button("Remove field", prompt).click();
  assert.equal(await field("Field name 2").count(), 0);
  await button("Review service").click();
  await page.evaluate(() => history.back());
  await button("Discard changes", leave).click();
  await create.waitFor();
  assert.deepEqual(await state(), snapshot);
  await page.goForward();
  await field("Service name").waitFor();
  assert.equal(await field("Service name").inputValue(), "");
  await page.reload();
  assert.equal(await field("Service name").inputValue(), "");
  assert.deepEqual(await state(), snapshot);
});

test("independent placement keeps runtime-specific databases, owner identity and all field types", async (t) => {
  const { page, base, form, button, pick, field, state, capture } = await setup(t);
  await page.goto(base + "?view=fields");
  await page.getByRole("button", { name: "Edit module", exact: true }).waitFor();
  await page.evaluate(() => {
    const d = JSON.parse(localStorage.getItem("kimepop.design.1"));
    d.database = "oracle";
    localStorage.setItem("kimepop.design.1", JSON.stringify(d));
  });
  const owner = "orders-" + "a".repeat(56);
  await page.goto(base + "?view=create-module");
  await field("Module name").fill("statement");
  await pick("Placement", "Independent service");
  await field("Service name").fill(owner);
  await pick("Service runtime", "Node.js");
  await form.getByRole("button", { name: /^Service database ·/ }).click();
  assert.deepEqual((await page.getByRole("option").allTextContents()).sort(), [
    "MongoDB",
    "MySQL",
    "PostgreSQL",
    "SQLite",
  ]);
  await page.getByRole("option", { name: "MySQL", exact: true }).click();
  await pick("Service runtime", "Go");
  await form.getByRole("button", { name: "Service database · Oracle", exact: true }).waitFor();
  await pick("Service runtime", "Node.js");
  await form.getByRole("button", { name: "Service database · MySQL", exact: true }).waitFor();
  await page.setViewportSize({ width: 1013, height: 790 });
  await capture("independent-module");
  const heights = await form
    .locator(".rc-pair")
    .evaluateAll((rows) =>
      rows.map((r) =>
        Array.from(r.querySelectorAll("input,button"), (e) => e.getBoundingClientRect().height),
      ),
    );
  for (const row of heights) assert.equal(new Set(row).size, 1);
  await button("Continue").click();
  await button("Add field").click();
  await field("Field name 1").fill("label");
  await button("Review module").click();
  await page.setViewportSize({ width: 320, height: 480 });
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await form.getByText(owner, { exact: true }).scrollIntoViewIfNeeded();
  await capture("long-owner-zoom");
  await button("Add module and service").click();
  await form.waitFor({ state: "hidden" });
  const d = await state();
  assert.equal(d.database, "oracle");
  assert.deepEqual(d.serviceProfiles, [{ runtime: "node", name: owner, database: "mysql" }]);
  assert.equal(d.modules.find((m) => m.name === "statement").service, owner);
  await button("Edit fields", page.locator("#module")).click();
  await page
    .locator("#module")
    .getByRole("button", { name: /^Type 1 ·/ })
    .press("Enter");
  assert.equal(await page.getByRole("option").count(), 42);
  await page.keyboard.press("Escape");
});

for (const [view, label, term, action, control] of [
  ["modules", "modules", "supplier", "Add module", "Module name"],
  ["service-list", "services", "inventory", "Create service", "Service name"],
])
  test("cancel returns to filtered " + label + " and restores keyboard focus", async (t) => {
    const { page, base, button, field, form } = await setup(t);
    await page.goto(base + "?view=" + view);
    const search = page.getByRole("textbox", { name: "Search " + label, exact: true });
    await search.fill(term);
    const add = button(action, page.locator("#module"));
    await add.press("Enter");
    await field(control).fill("example");
    await button("Collapse sidebar", page).click();
    await button("Expand sidebar", page).click();
    assert.equal(await field(control).inputValue(), "example");
    await button("Cancel").press("Enter");
    await button("Discard changes", page.getByRole("dialog")).click();
    await form.waitFor({ state: "hidden" });
    await search.waitFor();
    assert.equal(await search.inputValue(), term);
    await page.waitForFunction(
      (title) => document.activeElement?.getAttribute("aria-label") === title,
      action,
    );
    assert.ok(await add.evaluate((button) => button === document.activeElement));
  });

test("the short service form opens with the first input in reach at 200 percent text", async (t) => {
  const { page, base, field, capture } = await setup(t);
  await page.setViewportSize({ width: 320, height: 480 });
  await page.goto(base + "?view=create-service");
  const first = field("Service name");
  await first.waitFor();
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "200%";
    document.querySelector("#editor").scrollTo(0, 0);
  });
  await capture("first-input-zoom");
  const rect = await first.boundingBox();
  assert.ok(rect.y >= 0 && rect.y + rect.height <= 480, JSON.stringify(rect));
  await first.fill("billing");
  const typed = await first.boundingBox();
  assert.ok(typed.y + typed.height <= 480, JSON.stringify(typed));
  await field("First module").fill("invoice");
  assert.equal(await page.evaluate(() => scrollY), 0);
  assert.ok(await page.locator("#editor").evaluate((editor) => editor.scrollTop > 0));
});
