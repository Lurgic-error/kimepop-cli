const test = require("node:test");
const assert = require("node:assert/strict");
const { browserType } = require("./fixture-engine.cjs");
const gui = require("../../gui/server");
let readDesign, plan, field, lib;
test.before(async () => {
  lib = await import("../../gui/web/design.mjs");
  ({ readDesign, plan, field } = lib);
});

const button = (root, name) => root.getByRole("button", { name, exact: true });
async function setup(t, route, draft) {
  const host = await gui({ port: "0", chooseFolder: null });
  t.after(() => host.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 840 }, reducedMotion: "reduce" });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.name));
  t.after(() => assert.deepEqual(errors, []));
  page.setDefaultTimeout(5000);
  const base = "http://127.0.0.1:" + host.address().port + "/";
  if (draft) {
    plan(draft);
    await page.goto(base);
    await page.locator("#editor h1").waitFor();
    await page.evaluate((d) => localStorage.setItem("kimepop.design.1", JSON.stringify(d)), draft);
  }
  await page.goto(base + route);
  await page.locator("#editor h1").waitFor();
  return {
    page,
    editor: page.locator("#editor"),
    saved: async () => readDesign(await page.evaluate(() => localStorage.getItem("kimepop.design.1"))),
  };
}

for (const runtime of ["go", "node"]) {
  test(
    runtime +
      " protects indexed fields, formula inputs, assignment targets and number scopes from conflicting edits",
    async (t) => {
      const draft = await require("../domain-fixture.cjs")(runtime);
      const m = draft.modules[0];
      m.fields.push(
        { ...field("branch", "string", true), options: { updatable: false } },
        { ...field("serial", "sequence"), options: { scope: "branch", format: "{scope}-{number}" } },
      );
      const { page, editor, saved } = await setup(t, "?module=invoice", draft);
      const get = (name) => editor.getByLabel(name, { exact: true });
      await get("Field name 1").fill("newCode");
      assert.equal(await get("Field name 1").inputValue(), "code");
      const conflict = editor.locator(".rule-conflict");
      assert.match(await conflict.innerText(), /index/i);
      for (const [width, height, text] of [
        [320, 480, 200],
        [768, 880, 100],
        [1440, 850, 100],
      ]) {
        await page.setViewportSize({ width, height });
        await page.emulateMedia({
          colorScheme: runtime === "node" ? "dark" : "light",
          forcedColors: width === 768 ? "active" : "none",
        });
        await page.evaluate((percent) => (document.documentElement.style.fontSize = percent + "%"), text);
        await conflict.scrollIntoViewIfNeeded();
        assert.ok(
          await conflict.evaluate((issue) => {
            const rect = issue.getBoundingClientRect();
            const main = issue.closest("#editor");
            return (
              rect.left >= 0 &&
              rect.right <= innerWidth + 1 &&
              rect.height > 0 &&
              issue.scrollWidth <= issue.clientWidth + 1 &&
              main.scrollWidth <= main.clientWidth + 1
            );
          }),
          runtime + " conflict at " + width,
        );
      }
      await get("array 3").press("Space");
      assert.equal(await get("array 3").isChecked(), false);
      await button(editor, "Remove field 4").click();
      assert.equal(await page.getByRole("dialog").count(), 0);
      await get("required 12").press("Space");
      assert.equal(await get("required 12").isChecked(), true);
      await button(editor, "Type 2 · integer").click();
      await page.getByRole("option", { name: "text", exact: true }).click();
      await button(editor, "Type 2 · integer").waitFor();
      await button(editor, "Configure memo").click();
      const dialog = page.getByRole("dialog").last();
      await dialog.getByLabel("Create only", { exact: true }).press("Space");
      await button(dialog, "Apply settings").click();
      assert.match(await dialog.getByRole("alert").innerText(), /assignment|action|writ/i);
      await dialog.getByLabel("Create only", { exact: true }).press("Space");
      await dialog.getByLabel("Description", { exact: true }).fill("Dispatch memo");
      await button(dialog, "Apply settings").click();
      const expected = structuredClone(draft);
      expected.modules[0].fields.find((f) => f.name === "memo").options = { description: "Dispatch memo" };
      assert.deepEqual(await saved(), expected);
      await page.reload();
      await button(editor, "Configure memo").waitFor();
      assert.deepEqual(await saved(), expected);
      plan(await saved());
    },
  );
}

test("starter module respects the 256-field declaration budget and reloads at capacity", async (t) => {
  const { editor, page, saved } = await setup(t, "?view=create-module");
  await editor.getByLabel("Module name", { exact: true }).fill("inventory");
  await button(editor, "Continue").click();
  await button(editor, "Add field").waitFor();
  await editor.locator(".resource-create").evaluate((form) => {
    for (let n = 0; n < 256; n++) {
      if(form.querySelector("#rc-add").disabled)throw Error("Stopped before field "+(n+1));
      form.querySelector("#rc-add").click();
      const input = form.querySelector("#rc-field-" + n);
      input.value = "code" + n;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
  });
  assert.ok(await button(editor, "Add field").isDisabled());
  await button(editor, "Review module").click();
  await button(editor, "Add module").click();
  await button(editor, "Edit fields").waitFor();
  await page.reload();
  await button(editor, "Edit fields").waitFor();
  const fields=(await saved()).modules.at(-1).fields;
  assert.equal(fields.length,256);
  assert.equal(fields[255].name,"code255");
});
test("a nested object has 64 direct properties and shares the module declaration budget",()=>{
  const properties=Array.from({length:63},(_,i)=>field("key"+i));
  const fields=[{...field("profile","object"),properties}];
  assert.ok(lib.canAddField(fields,properties));
  properties.push(field("key63"));
  assert.ok(!lib.canAddField(fields,properties));
  assert.ok(lib.canAddField(fields));
  fields.push(...Array.from({length:191},(_,i)=>field("item"+i)));
  assert.ok(!lib.canAddField(fields));
});

for (const destination of ["go", "node"]) {
  test(
    destination + " nested relationships follow a reviewed family move into another service",
    { timeout: 95000 },
    async (t) => {
      const { moduleSpec, blank } = lib;
      const { unzipSync, strFromU8 } = require("fflate");
      const fs = require("node:fs");
      const d = {
        ...blank(),
        name: "shop",
        runtime: destination === "go" ? "node" : "go",
        database: "sqlite",
        nodeDatabase: "sqlite",
        serviceProfiles: [{ name: "billing", runtime: destination, database: "sqlite" }],
        modules: [
          moduleSpec("order"),
          { ...moduleSpec("order/line"), fields: [field("item")] },
          {
            ...moduleSpec("order/link"),
            fields: [
              { ...field("target", "ref"), arg: "order/line" },
              { ...field("source", "polymorphicRef"), arg: "order,order/line" },
            ],
          },
          { ...moduleSpec("payment"), service: "billing" },
          moduleSpec("product"),
        ],
      };
      const { page, editor, saved } = await setup(t, "?view=module&module=order", d);
      await button(editor, "Edit module").click();
      const dialog = page.getByRole("dialog").last();
      await dialog.getByLabel("Module name").fill("item");
      await dialog.getByRole("button", { name: /^Placement/ }).click();
      await page.getByRole("option", { name: "Module in billing", exact: true }).click();
      await button(dialog, "Apply changes").click();
      assert.match(await dialog.getByRole("alert").innerText(), /item\/line/);
      assert.deepEqual(await saved(), d);
      await dialog.getByLabel("Module name").fill("purchase");
      await button(dialog, "Apply changes").click();
      await button(editor, "billing").waitFor();
      await page.reload();
      await button(editor, "billing").waitFor();
      const linked = (await saved()).modules.find((m) => m.name === "purchase/link");
      assert.equal(linked.service, "billing");
      assert.deepEqual(
        linked.fields.map((f) => f.arg),
        ["purchase/line", "purchase,purchase/line"],
      );
      const generated = page.waitForEvent("download", { timeout: 55000 });
      await button(page.locator("#top"), "Generate project").click();
      const archive = unzipSync(fs.readFileSync(await (await generated).path()));
      const services = JSON.parse(strFromU8(archive["shop/services.json"])).services;
      const target = services.find((s) => s.name === "billing");
      assert.equal(target.runtime, destination);
      assert.deepEqual(target.owns.sort(), ["payment", "purchase", "purchase/line", "purchase/link"]);
      assert.deepEqual(services.find((s) => s.name === "shop").owns, ["product"]);
      const refSpec = Object.keys(archive).find(
        (s) =>
          s.startsWith("shop/services/billing/") && s.includes("/purchase/link/") && s.includes(".spec."),
      );
      assert.ok(refSpec);
      assert.match(strFromU8(archive[refSpec]), /purchase\/line/);
    },
  );
}

test("a final status cannot invalidate a module exposing only the change-status operation", async (t) => {
  const { starter } = lib;
  const d = starter();
  d.modules[0].statuses = ["draft"];
  d.modules[0].behavior = { actions: ["changeStatus"] };
  const { page, editor, saved } = await setup(t, "?module=product", d);
  await button(editor, "Remove status draft").click();
  assert.equal(await page.getByRole("dialog").count(), 0);
  assert.match(await page.locator("#notice").innerText(), /operation|endpoint/i);
  assert.deepEqual(await saved(), d);
});

test("adding valid enum values by keyboard keeps a published action's literal intact", async (t) => {
  const d = await require("../domain-fixture.cjs")();
  // Only the literal is published here. The separately typed action input
  // requires an exact match with the enum list and must block any additions.
  delete d.modules[0].behavior.customActions.reprioritize;
  const field = d.modules[0].fields.findIndex((f) => f.name === "priority");
  const { editor, saved } = await setup(t, "?module=invoice", d);
  const input = editor.getByLabel("Enum values " + (field + 1), { exact: true });
  await input.selectText();
  await input.press("ArrowRight");
  await input.pressSequentially(",urgent");
  assert.equal((await saved()).modules[0].fields[field].arg, "low,normal,high,urgent");
  await input.fill("low,normal,urgent");
  assert.equal((await saved()).modules[0].fields[field].arg, "low,normal,high,urgent");
});

test("the profile editor rejects a database that cannot protect an owned child field", async (t) => {
  const { starter, moduleSpec } = lib;
  const d = starter();
  d.modules.push(
    { ...moduleSpec("invoice"), service: "billing" },
    { ...moduleSpec("invoice/line"), service: "billing", fields: [field("token", "encrypted")] },
  );
  d.serviceProfiles = [{ name: "billing", runtime: "go", database: "sqlite" }];
  const { page, editor, saved } = await setup(t, "?view=service&owner=billing", d);
  await button(editor, "Configure service").click();
  const dialog = page.getByRole("dialog").last();
  await button(dialog, "Service database · SQLite").click();
  await page.getByRole("option", { name: "Oracle", exact: true }).click();
  await button(dialog, "Save service").click();
  assert.ok(await dialog.isVisible());
  assert.match(await dialog.getByRole("alert").innerText(), /invoice\/line.*encrypted/);
  assert.deepEqual(await saved(), d);
  await button(dialog, "Service database · Oracle").click();
  await page.getByRole("option", { name: "MySQL", exact: true }).click();
  await button(dialog, "Save service").click();
  assert.equal((await saved()).serviceProfiles[0].database, "mysql");
});

test("a primary project rename cannot merge an inherited service or bypass its child restrictions", async (t) => {
  const { starter, moduleSpec } = lib;
  const d = starter();
  d.modules.push(
    { ...moduleSpec("invoice"), service: "billing" },
    { ...moduleSpec("invoice/line"), service: "billing", fields: [field("token", "encrypted")] },
  );
  const { page, editor, saved } = await setup(t, "?view=project-settings", d);
  const name = editor.getByLabel("Project name", { exact: true });
  await name.fill("billing");
  await button(editor, "Apply changes").click();
  assert.ok(await name.isVisible());
  assert.match(await editor.getByRole("alert").innerText(), /service/i);
  await name.fill("warehouse");
  await button(editor, "Database · PostgreSQL").click();
  await page.getByRole("option", { name: "Oracle", exact: true }).click();
  await button(editor, "Apply changes").click();
  assert.ok(await name.isVisible());
  assert.match(await editor.getByRole("alert").innerText(), /invoice\/line.*encrypted/);
  assert.deepEqual(await saved(), d);
});

test("an ordinary module cannot become IAM-managed by editing its domain", async (t) => {
  const { starter } = lib;
  const d = starter();
  const { page, editor, saved } = await setup(t, "?view=module&module=product", d);
  await button(editor, "Edit module").click();
  const dialog = page.getByRole("dialog").last();
  await dialog.getByLabel("Domain (optional)").fill("iam");
  await button(dialog, "Apply changes").click();
  assert.ok(await dialog.isVisible());
  assert.match(await dialog.getByRole("alert").innerText(), /IAM/);
  assert.deepEqual(await saved(), d);
});

test("a rejected runtime switch preserves selected runtime and standalone issuer in the Fields editor", async (t) => {
  const { starter } = lib;
  const d = {
    ...starter(),
    runtime: "node",
    database: "sqlserver",
    nodeDatabase: "sqlite",
    iam: "standalone",
    iamRuntime: "go",
  };
  d.modules[1].fields.push(field("token", "encrypted"));
  const { page, editor, saved } = await setup(t, "?module=product", d);
  await button(editor, "Node.js").press("ArrowLeft");
  assert.equal(await button(editor, "Node.js").getAttribute("aria-pressed"), "true");
  assert.match(await page.locator("#notice").innerText(), /category.*encrypted/);
  assert.deepEqual(await saved(), d);
  await page.reload();
  await button(editor, "Node.js").waitFor();
  assert.equal(await button(editor, "Node.js").getAttribute("aria-pressed"), "true");
});

for (const runtime of ["go", "node"]) {
  test(
    runtime +
      " workspace validates secondary endpoints using their own service without changing issuer ownership",
    { timeout: 90000 },
    async (t) => {
      const { starter, moduleSpec } = lib;
      const { unzipSync, strFromU8 } = require("fflate");
      const fs = require("node:fs");
      const secondary = runtime === "go" ? "node" : "go";
      const d = {
        ...starter(),
        runtime,
        database: "sqlite",
        nodeDatabase: "sqlite",
        iam: "standalone",
        iamRuntime: secondary,
        iamDatabase: "sqlite",
        serviceProfiles: [{ name: "vendors", runtime: secondary, database: "sqlite" }],
      };
      const [product, , supplier] = d.modules;
      product.behavior = { basePath: "directory", ...(runtime === "go" ? { auditTrail: true } : {}) };
      supplier.service = "vendors";
      // A separate service's model name is still available to an external
      // ID in this service. A ref would require shared ownership instead.
      const nodeModule = runtime === "node" ? product : supplier;
      nodeModule.fields.push({
        ...field("legacyKey", "objectId"),
        arg: runtime === "node" ? "Supplier" : "Product",
      });
      d.modules.push({ ...moduleSpec("warehouse"), service: "vendors", behavior: { basePath: "depots" } });
      const { page, editor, saved } = await setup(t, "?view=endpoints&module=supplier", d);
      const dialog = page.getByRole("dialog").last();
      const review = async (value) => {
        await dialog.getByLabel("Base path", { exact: true }).fill(value);
        await button(dialog, "Review endpoints").click();
      };
      await button(editor, "Edit endpoints").click();
      const audit = dialog.getByLabel("Enable record history", { exact: true });
      assert.equal(await audit.count(), secondary === "go" ? 1 : 0);
      if (secondary === "go") await audit.press("Space");
      await review("suppliers-api");
      assert.ok(await button(dialog, "Apply endpoints").isVisible(), await dialog.innerText());
      await button(dialog, "Apply endpoints").click();
      const before = await saved();
      assert.equal(before.modules[2].behavior.basePath, "suppliers-api");
      assert.equal(before.modules[2].behavior.auditTrail, secondary === "go" ? true : undefined);
      await button(editor, "Edit endpoints").click();
      await review("depots");
      assert.match(await dialog.getByRole("alert").innerText(), /already uses this path/);
      assert.deepEqual(await saved(), before);
      await review("directory");
      await button(dialog, "Apply endpoints").click();
      await page.reload();
      await button(editor, "Edit endpoints").waitFor();
      const after = await saved();
      assert.equal(after.runtime, runtime);
      assert.equal(after.iamRuntime, secondary);
      assert.deepEqual(after.modules[0], product);
      assert.equal(after.modules[2].behavior.basePath, "directory");
      const generated = page.waitForEvent("download", { timeout: 60000 });
      await button(page.locator("#top"), "Generate project").click();
      const zip = unzipSync(fs.readFileSync(await (await generated).path()));
      const prefix = "inventory-api/services/";
      for (const [service, name, driver] of [
        ["inventory-api", "product", runtime],
        ["vendors", "supplier", secondary],
      ]) {
        const docs =
          prefix + service + "/" + (driver === "go" ? "" : "src/modules/" + name + "/") + "docs/API.md";
        assert.match(strFromU8(zip[docs]), /\/directory\b/);
        if (driver === "node") {
          const source = prefix + service + "/src/modules/" + name + "/" + name + ".spec.js";
          assert.match(strFromU8(zip[source]), /legacyKey/);
        }
      }
      const services = JSON.parse(strFromU8(zip["inventory-api/services.json"])).services;
      assert.equal(services.find((s) => s.identity).runtime, secondary);
      assert.equal(services.find((s) => s.name === "vendors").runtime, secondary);
    },
  );
}

test("moving an explicit API path between services cannot overwrite an existing route", async (t) => {
  const { starter } = lib;
  const d = starter();
  d.modules[0].behavior = { basePath: "support" };
  d.modules[2].behavior = { basePath: "support" };
  d.modules[2].service = "vendors";
  const { page, editor, saved } = await setup(t, "?view=module&module=supplier", d);
  await button(editor, "Edit module").click();
  const dialog = page.getByRole("dialog").last();
  await button(dialog, "Placement · Module in vendors").click();
  await page.getByRole("option", { name: "Module in inventory-api", exact: true }).click();
  await button(dialog, "Apply changes").click();
  assert.ok(await dialog.isVisible());
  assert.match(await dialog.getByRole("alert").innerText(), /already uses this path/);
  assert.deepEqual(await saved(), d);
});

test("nested endpoints are scoped to their parent and don't block edits on incomplete sibling services", async (t) => {
  const { starter, moduleSpec } = lib;
  const d = {
    ...starter(),
    iam: "standalone",
    iamRuntime: "node",
    serviceProfiles: [{ name: "orders", runtime: "node", database: "sqlite" }],
  };
  const service = "orders";
  d.modules.push(
    { ...moduleSpec("order"), service },
    {
      ...moduleSpec("order/line"),
      service,
      behavior: { basePath: "items" },
      statuses: ["draft", "active", "archived"],
    },
    { ...moduleSpec("order/batch"), service, behavior: { basePath: "groups" } },
    { ...moduleSpec("purchase"), service },
    { ...moduleSpec("purchase/contact"), service, behavior: { basePath: "items" } },
  );
  const { page, editor, saved } = await setup(t, "?view=workflow&module=order%2Fline", d);
  d.modules[0].fields.push(field());
  await page.evaluate((d) => localStorage.setItem("kimepop.design.1", JSON.stringify(d)), d);
  await page.reload();
  await button(editor, "Edit transitions from draft").click();
  await page.getByRole("checkbox", { name: "archived", exact: true }).uncheck({ force: true });
  await button(page, "Save transitions").click();
  const before = await saved();
  assert.deepEqual(before.modules[0], d.modules[0]);
  assert.deepEqual(before.modules[4].behavior.transitions.draft, ["active"]);
  await page.goto(new URL("?view=endpoints&module=order%2Fline", page.url()).href);
  await button(editor, "Edit endpoints").click();
  const dialog = page.getByRole("dialog").last();
  await dialog.getByLabel("Base path", { exact: true }).fill("groups");
  await button(dialog, "Review endpoints").click();
  const conflict = await dialog.getByRole("alert").innerText();
  assert.match(conflict, /already uses this path/);
  assert.match(conflict, /order\/batch/);
  assert.deepEqual(await saved(), before);
  const conflicted = structuredClone(before);
  conflicted.modules[0].fields.pop();
  conflicted.modules[4].behavior.basePath = "groups";
  assert.throws(() => plan(conflicted), /already uses this path/);
});

test("Node rejects external IDs addressed to a nested model in the same service", () => {
  const { starter, moduleSpec, checkPlacement } = lib;
  const draft = starter();
  draft.serviceProfiles = [{ name: "vendors", runtime: "node", database: "mongodb" }];
  draft.modules[2].service = "vendors";
  draft.modules.push({ ...moduleSpec("supplier/contact"), service: "vendors" });
  const external = { ...field("external", "objectId"), arg: "Contact" };
  draft.modules[2].fields.push({ ...field("contactInfo", "object"), properties: [external] });
  assert.throws(() => plan(draft), /Use ref/);
  external.arg = "Supplier";
  assert.throws(() => plan(draft), /Use ref/);
  external.arg = "ThirdParty";
  assert.doesNotThrow(() => plan(draft));
  const incoming = { ...moduleSpec("thirdParty"), service: "vendors" };
  assert.throws(() => checkPlacement(draft, null, incoming), /external/);
  assert.throws(() => checkPlacement(draft, draft.modules[0], incoming), /external/);
  assert.doesNotThrow(() => checkPlacement(draft, null, moduleSpec("thirdParty")));
  draft.modules[2].fields.push({ ...field("local", "ref"), arg: "product" });
  assert.throws(() => plan(draft), /service boundaries/);
});

for (const runtime of ["go", "node"]) {
  test(
    runtime +
      " module configuration keeps its owning service, database and module on the page, Back and reload",
    async (t) => {
      const { starter } = lib;
      const secondary = runtime === "go" ? "node" : "go";
      const draft = {
        ...starter(),
        runtime,
        database: "sqlite",
        nodeDatabase: "sqlite",
        serviceProfiles: [{ name: "vendors", runtime: secondary, database: "mysql" }],
      };
      draft.modules[2].service = "vendors";
      const { page, editor } = await setup(t, "?view=module-config&module=supplier", draft);
      const link = async (title) => button(editor, title).click();
      const summary = page.locator("#heading .summary");
      const vendor = async () => {
        assert.match(await summary.innerText(), /vendors/);
        assert.match(await summary.innerText(), /MySQL/);
        assert.doesNotMatch(await summary.innerText(), /SQLite/);
        assert.match(await page.title(), /supplier/);
        assert.equal(new URL(page.url()).searchParams.get("module"), "supplier");
      };
      for (const title of [
        "Field settings",
        "Numbering",
        "Computed fields",
        "Workflows",
        "Indexes",
        "API endpoints",
        "Business actions",
        "Module permissions",
      ]) {
        await link(title);
        await vendor();
        await page.goBack();
        await button(editor, title).waitFor();
      }
      await link("Workflows");
      await summary.click();
      await page.getByRole("dialog", { name: "Configure vendors" }).waitFor();
      await page.keyboard.press("Escape");
      await page.locator(".domain-toolbar .picker").click();
      await page.getByRole("option", { name: "product", exact: true }).click();
      assert.match(await summary.innerText(), /SQLite/);
      assert.doesNotMatch(await summary.innerText(), /vendors/);
      await page.goBack();
      await vendor();
      await page.reload();
      await vendor();
      await page.locator("#rail").getByRole("button", { name: "Console", exact: true }).click();
      await button(editor, "Workflows").click();
      await vendor();
      await page.reload();
      await vendor();
      const wrong = new URL(page.url());
      wrong.searchParams.set("owner", "unrelated");
      await page.goto(wrong.href);
      await editor
        .getByRole("alert")
        .filter({ hasText: /ambiguous|unavailable/i })
        .waitFor();
      assert.equal(await editor.locator(".domain-toolbar").count(), 0);
    },
  );
}

test("The console has one tool search and the project-wide field list identifies its full service scope", async (t) => {
  const { starter } = lib;
  const draft = starter();
  draft.modules[2].service = "vendors";
  draft.serviceProfiles = [{ name: "vendors", database: "mysql", runtime: "node" }];
  const { page, editor } = await setup(t, "?view=console", draft);
  await editor.getByPlaceholder("Find a tool").waitFor();
  assert.equal(await editor.getByRole("button", { name: "Find tool", exact: true }).count(), 0);
  await editor.locator('[data-view="field-rules"]').click();
  assert.match(await editor.locator("#heading .summary").innerText(), /All services/);
  assert.equal(new URL(page.url()).searchParams.has("module"), false);
  await page.keyboard.press("Control+k");
  await page.getByRole("dialog").getByLabel("Search tools").waitFor();
});
