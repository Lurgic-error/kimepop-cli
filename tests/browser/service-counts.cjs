const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const gui = require("../../gui/server");

async function consolePage(t, project) {
  const host = await gui({ port: "0", chooseFolder: project ? async () => project : null });
  t.after(() => host.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ reducedMotion: "reduce" });
  page.setDefaultTimeout(6500);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.name));
  t.after(() => assert.deepEqual(errors, []));
  const base = "http://127.0.0.1:" + host.address().port + "/";
  const button = (name) => page.getByRole("button", { name, exact: true });
  return { page, base, button };
}

test("a shared module name keeps its service identity through ownership, detail and field editing", async (t) => {
  const design = (await import("../../examples/regulatory/design.mjs")).pilot();
  const { page, base, button } = await consolePage(t);
  await page.addInitScript((d) => localStorage.setItem("kimepop.design.1", JSON.stringify(d)), design);
  for (const owner of ["entitlements", "releases", "alerts"]) {
    const id = design.architecture.services.find((s) => s.name === owner).id;
    await page.goto(base + "?view=services");
    const total = owner === "entitlements" ? "2 modules" : "1 module";
    await button(total + " in " + owner).click();
    await button("View module receipt").click();
    await button("Edit fields").waitFor();
    assert.equal(new URL(page.url()).searchParams.get("memberId"), id);
    await button("Edit fields").click();
    await button("Add field").waitFor();
    const params = new URL(page.url()).searchParams;
    assert.equal(params.get("module"), "receipt");
    assert.equal(params.get("memberId"), id);
  }
});

async function fieldOwners(t) {
  const { blank, moduleSpec, field, plan } = await import("../../gui/web/design.mjs");
  const { architectureFor } = await import("../../gui/web/project-model.mjs");
  const design = { ...blank(), name: "ledger" };
  design.serviceProfiles = [{ name: "billing", runtime: "node", database: "mysql" }];
  for (const service of [undefined, "billing"]) {
    const invoice = moduleSpec("invoice");
    if (service) invoice.service = service;
    invoice.fields = [
      { ...field("meta", "object"), properties: [field("code")] },
      { ...field("serial", "sequence"), options: { format: (service ? "B" : "L") + "-{number}" } },
    ];
    design.modules.push(invoice);
  }
  design.architecture = architectureFor(design);
  plan(design);
  const { page, base, button } = await consolePage(t);
  const owner = (name) => design.architecture.services.find((s) => s.name === name).id;
  await page.addInitScript((draft) => {
    if (!localStorage.getItem("kimepop.design.1"))
      localStorage.setItem("kimepop.design.1", JSON.stringify(draft));
  }, design);
  const capture = async (name) => {
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "field-owners-" + name + ".png") });
  };
  return { page, base, button, owner, capture, design };
}

test("field catalogues follow the selected service through configuration, reload and Back", async (t) => {
  const { page, base, button, owner, capture } = await fieldOwners(t);
  const query = (name) => new URL(page.url()).searchParams.get(name);
  const editor = page.locator("#editor");
  const link = (name) => editor.getByRole("button", { name, exact: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const service of ["billing", "ledger"]) {
    const id = owner(service);
    await page.goto(base + "?view=module-config&module=invoice&memberId=" + id);
    await link("Field settings").press("Enter");
    await editor.locator(".catalog-field-rules, .console-page > [role=alert]").first().waitFor();
    assert.equal(query("memberId"), id);
    await capture(service);
    assert.equal(await editor.locator(".catalog-field-rules").count(), 1, await editor.innerText());
    assert.ok((await editor.locator(".catalog-field-rules").innerText()).includes("invoice · " + service));
    await button("Configure invoice.meta.code").waitFor();
    await link("Numbering").click();
    await button("Numbering for invoice.serial").waitFor();
    await page.reload();
    await button("Numbering for invoice.serial").waitFor();
    assert.equal(query("memberId"), id);
    assert.ok((await editor.locator(".catalog-numbering").innerText()).includes("invoice · " + service));
    assert.equal(
      await editor.locator("tbody code").innerText(),
      service === "ledger" ? "L-{number}" : "B-{number}",
    );
    await page.goBack();
    await button("Configure invoice.meta.code").waitFor();
    assert.equal(query("memberId"), id);
    await page.goBack();
    await link("Numbering").click();
    await button("Numbering for invoice.serial").waitFor();
    assert.equal(query("memberId"), id);
  }
});

test("project-wide field catalogues distinguish repeated modules and preserve the edited owner", async (t) => {
  const { page, base, button, owner, capture } = await fieldOwners(t);
  await page.goto(base + "?view=field-rules");
  await page.locator(".catalog-field-rules tbody").waitFor();
  await capture("all");
  const edit = button("Configure invoice.meta.code · billing");
  assert.equal(await edit.count(), 1, "Choose the nested billing field without guessing by row position");
  await button("Configure invoice.meta.code · ledger").waitFor();
  const search = page.getByLabel("Search Fields and properties");
  await search.fill("billing");
  assert.equal(await page.locator(".catalog-field-rules tbody tr").count(), 3);
  await search.press("Escape");
  await page.setViewportSize({ width: 320, height: 700 });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await edit.scrollIntoViewIfNeeded();
  await capture("narrow");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.ok(await edit.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await button("Edit fields").click();
  await capture("choose");
  assert.ok(await button("Choose invoice · billing").evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await button("Choose invoice · billing").press("Enter");
  await button("Add field").waitFor();
  assert.equal(new URL(page.url()).searchParams.get("memberId"), owner("billing"));
  await page.goBack();
  await page.setViewportSize({ width: 768, height: 880 });
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
  await edit.click();
  await page.getByLabel("Minimum length", { exact: true }).fill("7");
  await button("Apply settings").press("Enter");
  await page
    .locator("tr")
    .filter({ has: edit })
    .getByText(/Min length 7/)
    .waitFor();
  await edit.click();
  await button("Edit field").click();
  assert.equal(await page.getByLabel("Field name 1", { exact: true }).inputValue(), "code");
  assert.equal(new URL(page.url()).searchParams.get("memberId"), owner("billing"));
  await page.goBack();
  await page.waitForFunction(
    () => document.activeElement?.getAttribute("aria-label") === "Configure invoice.meta.code · billing",
  );
  await page.reload();
  await page
    .locator("tr")
    .filter({ has: edit })
    .getByText(/Min length 7/)
    .waitFor();
  const main = page.locator("tr").filter({ has: button("Configure invoice.meta.code · ledger") });
  assert.doesNotMatch(await main.innerText(), /Min length/);
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")));
  const ledger = saved.modules.find((m) => !m.service);
  const billing = saved.modules.find((m) => m.service === "billing");
  assert.deepEqual(
    ledger.fields.map((f) => f.name),
    ["meta", "serial"],
  );
  assert.equal(ledger.fields[0].properties[0].options, undefined);
  assert.equal(billing.fields[0].properties[0].options.minLength, 7);
});

test("field catalogue numbering keeps each service's sequence and architecture IDs after reload", async (t) => {
  const { page, base, button, capture, design } = await fieldOwners(t);
  await page.setViewportSize({ width: 768, height: 880 });
  await page.emulateMedia({ forcedColors: "active" });
  await page.goto(base + "?view=numbering");
  const dialog = page.getByRole("dialog");
  const format = page.getByLabel("Number format", { exact: true });
  const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")));
  for (const service of ["billing", "ledger"]) {
    const before = await saved();
    await button("Add sequence").click();
    await button("Choose invoice · " + service).press("Enter");
    const name = page.getByLabel("Sequence name", { exact: true });
    await name.fill("serial");
    await format.fill(service + "-{number}");
    await button("Apply numbering").click();
    await dialog.getByText(/Duplicate field name/).waitFor();
    await name.fill("batch");
    assert.equal(await dialog.locator("[role=alert]").textContent(), "");
    await button("Apply numbering").press("Enter");
    if (await dialog.count()) await capture("blocked");
    const errors = await dialog.getByRole("alert").allTextContents();
    assert.equal(await dialog.count(), 0, errors.join(" "));
    const batch = button("Numbering for invoice.batch · " + service);
    await batch.waitFor();
    await page.reload();
    await batch.click();
    const target = "invoice · " + service + " / batch";
    assert.equal(await dialog.locator(".number-field").innerText(), target);
    assert.equal(await format.inputValue(), service + "-{number}");
    await format.fill(service + "-edited-{number}");
    await button("Cancel").click();
    await page.getByText("Unsaved changes to " + target + " will be lost.", { exact: true }).waitFor();
    await button("Keep editing").click();
    assert.equal(await format.inputValue(), service + "-edited-{number}");
    assert.equal(await dialog.locator(".number-field").innerText(), target);
    await button("Apply numbering").click();
    await batch.waitFor();
    await page.reload();
    await batch.waitFor();
    const after = await saved();
    const own = (m) => (m.service || design.name) === service;
    assert.deepEqual(
      after.modules.find((m) => !own(m)),
      before.modules.find((m) => !own(m)),
    );
    const fields = after.modules.find(own).fields;
    assert.equal(fields.find((f) => f.name === "batch").options.format, service + "-edited-{number}");
    const resource = after.architecture.resources.find(own);
    assert.ok(resource.fields.batch);
    delete resource.fields.batch;
    assert.deepEqual(after.architecture, before.architecture);
  }
  await capture("numbering");
});

test("a missing or conflicting field catalogue target never opens a sibling's fields", async (t) => {
  const { page, base, button, owner } = await fieldOwners(t);
  const id = owner("billing");
  for (const view of ["field-rules", "numbering"])
    for (const suffix of [
      "module=",
      "module=invoice",
      "module=invoice&module=invoice&memberId=" + id,
      "module=invoice&memberId=" + id + "&memberId=" + id,
      "module=invoice&memberId=unknown",
      "module=invoice&memberId=" + id + "&owner=ledger",
      "memberId=" + id,
    ]) {
      await page.goto(base + "?view=" + view + "&" + suffix);
      await page.locator("#editor [role=alert], .field-catalog").first().waitFor();
      assert.equal(await page.locator(".field-catalog").count(), 0, view + " · " + suffix);
      await page.locator("#editor [role=alert]").first().waitFor();
    }
  await button("All modules").click();
  await button("Numbering for invoice.serial · ledger").waitFor();
  assert.equal(new URL(page.url()).searchParams.has("memberId"), false);
});

for (const runtime of ["go", "node"]) {
  test(runtime + " service ownership stays compact and opens a searchable, scoped module list", async (t) => {
    const { starter } = await import("../../gui/web/design.mjs");
    const draft = { ...starter(), runtime, iam: "standalone" };
    const add = (name, service) => draft.modules.push({ ...draft.modules[2], name, service });
    for (let i = 1; i <= 37; i++) add("invoiceRow" + i, "billing");
    add("shipment", "shipping");
    const { page, base, button } = await consolePage(t);
    await page.addInitScript((design) => {
      if (!localStorage.getItem("kimepop.design.1"))
        localStorage.setItem("kimepop.design.1", JSON.stringify(design));
    }, draft);
    const row = (name) => page.locator(".service-row").filter({ has: page.getByText(name, { exact: true }) });
    const billing = row("billing");
    await page.goto(base + "?view=services");
    await billing.waitFor();
    const heights = [];
    for (const width of [1440, 768, 320]) {
      await page.setViewportSize({ width, height: width === 320 ? 700 : 840 });
      await page.emulateMedia({ colorScheme: width === 1440 ? "light" : "dark" });
      await page.evaluate((n) => (document.documentElement.style.fontSize = n === 320 ? "200%" : ""), width);
      await billing.evaluate((e) => e.scrollIntoView({ block: "center" }));
      if (process.env.KP_EVIDENCE)
        await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, runtime + "-" + width + ".png") });
      // Use the same CSS pixel measurement as the controls. Firefox subtracts
      // fractional viewport coordinates when returning a bounding box.
      heights.push(
        await Promise.all([billing, row("shipping")].map((r) => r.evaluate((e) => e.offsetHeight))),
      );
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      for (const service of ["shipping", "billing"]) {
        const controls = await row(service)
          .getByRole("button")
          .evaluateAll((buttons) => buttons.map((b) => [b.offsetHeight, b.scrollWidth <= b.clientWidth + 1]));
        assert.equal(new Set(controls.map(([h]) => h)).size, 1);
        assert.ok(controls.every(([, fits]) => fits));
      }
      if (width > 320) {
        const positions = await Promise.all(
          ["billing", "shipping"].map(async (name) => (await button("Configure " + name).boundingBox()).x),
        );
        assert.equal(positions[0], positions[1]);
      }
    }
    t.diagnostic("Row heights for 37 and 1 modules at 1440, 768 and 320px " + JSON.stringify(heights));
    assert.equal(await billing.getByRole("button", { name: /^invoiceRow/ }).count(), 0);
    for (const [many, one] of heights) assert.equal(many, one);
    await button("Configure billing").waitFor();
    await button("1 module in shipping").waitFor();
    await button("3 modules in inventory-api").waitFor();
    await button("0 modules in identity").click();
    await button("Service architecture").waitFor();
    await page.goBack();
    await page.waitForFunction(
      () => document.activeElement.getAttribute("aria-label") === "0 modules in identity",
    );
    const modules = button("37 modules in billing");
    await modules.focus();
    await modules.evaluate((e) => e.scrollIntoView({ block: "center" }));
    const prior = await page.locator("#editor").evaluate((e) => e.scrollTop);
    await page.keyboard.press("Enter");
    const search = page.getByLabel("Search modules", { exact: true });
    await search.waitFor();
    assert.equal(new URL(page.url()).searchParams.get("owner"), "billing");
    await search.fill("shipment");
    await page.getByText("No modules match this search.").waitFor();
    await search.fill("invoiceRow37");
    await button("View module invoiceRow37").scrollIntoViewIfNeeded();
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, runtime + "-filter.png") });
    await button("View module invoiceRow37").click();
    await button("Edit fields").waitFor();
    assert.equal(new URL(page.url()).searchParams.get("module"), "invoiceRow37");
    await page.goBack();
    assert.equal(await search.inputValue(), "invoiceRow37");
    await page.goBack();
    await modules.waitFor();
    await page.waitForFunction(
      () => document.activeElement.getAttribute("aria-label") === "37 modules in billing",
    );
    assert.ok(Math.abs((await page.locator("#editor").evaluate((e) => e.scrollTop)) - prior) < 2);
    if (browserType.name() === "chromium") {
      await page.setViewportSize({ width: 768, height: 820 });
      await page.emulateMedia({ forcedColors: "active" });
      await page.evaluate(() => (document.documentElement.style.fontSize = ""));
      await billing.evaluate((e) => e.scrollIntoView({ block: "center" }));
      if (process.env.KP_EVIDENCE)
        await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, runtime + "-forced.png") });
      assert.ok(
        await billing.evaluate(
          (e) => getComputedStyle(e).backgroundColor !== getComputedStyle(e.parentElement).backgroundColor,
        ),
        "the one-pixel row gap must remain visible with system colors",
      );
      await button("1 module in shipping").click();
      await button("View module shipment").waitFor();
      assert.equal(await button("View module invoiceRow37").count(), 0);
    }
    await page.goto(base + "?view=service&owner=billing&owner=shipping");
    await page.getByRole("heading", { name: "Item unavailable" }).waitFor();
    assert.equal(await button("View module shipment").count(), 0);
  });

  test(
    runtime + " existing service opens editable modules and keeps managed IAM fields protected",
    async (t) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-ownership-"));
      const prior = process.env.KIMEPOP_GUI_HOME;
      process.env.KIMEPOP_GUI_HOME = path.join(dir, "state");
      t.after(() => {
        if (prior === undefined) delete process.env.KIMEPOP_GUI_HOME;
        else process.env.KIMEPOP_GUI_HOME = prior;
        fs.rmSync(dir, { recursive: true, force: true });
      });
      const [engine, ...baseArgs] =
        runtime === "go"
          ? [process.env.KIMEPOP_GO || "kimepop-go"]
          : [process.execPath, require.resolve("../../bin/cli")];
      const cli = (cwd, ...args) => execFileSync(engine, [...baseArgs, ...args], { cwd, stdio: "pipe" });
      const project = path.join(dir, "inventory");
      cli(dir, "new", "inventory", "--db", "sqlite");
      cli(project, "m", "product", "-f", "name:string!");
      cli(project, "add-iam");
      const { page, base, button } = await consolePage(t, project);
      await page.goto(base);
      await button("Open project").last().click();
      await button("Choose folder…").click({ timeout: 60000 });
      await button("Review changes").waitFor({ timeout: 60000 });
      await page.goto(base + "?view=services" + new URL(page.url()).hash);
      await button("4 modules in inventory").waitFor({ timeout: 60000 });
      if (process.env.KP_EVIDENCE)
        await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, runtime + "-existing.png") });
      assert.match(await page.locator(".service-row").innerText(), /Users, roles & sessions/);
      await button("4 modules in inventory").click();
      await button("View module users").click();
      await button("Manage users").waitFor();
      assert.equal(await button("Edit fields").count(), 0);
      await page.goBack();
      await button("View module product").click();
      await button("Edit fields").click();
      await button("Add field").waitFor();
      assert.equal(new URL(page.url()).searchParams.get("module"), "product");
    },
  );
}
