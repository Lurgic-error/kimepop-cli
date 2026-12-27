const { chromium } = require("playwright");
const test = require("node:test");
const assert = require("node:assert/strict");
const gui = require("../../gui/server");

test("domain designers save rules, guard invalid edits and preserve identity", async (t) => {
  const server = await gui({ port: "0", chooseFolder: null });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 920 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(4000);
  const base = "http://127.0.0.1:" + server.address().port + "/?module=product&view=";
  const btn = (name) => page.getByRole("button", { name, exact: true });
  const click = (name) => btn(name).click();
  const pick = async (name, value) => {
    await page.getByRole("button", { name: new RegExp("^" + name + " · ") }).click();
    await page.getByRole("option", { name: value, exact: true }).click();
  };
  const saved = async () =>
    page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")).modules[0]);
  await page.goto(base + "workflow");
  await click("Edit transitions from draft");
  await page.getByRole("checkbox", { name: "archived", exact: true }).uncheck({ force: true });
  await click("Save transitions");
  assert.deepEqual((await saved()).behavior.transitions.draft, ["active"]);
  await page.goto(base + "actions");
  await click("Add query");
  await page.getByLabel("Query name").fill("stages");
  await click("Review query");
  await click("Apply query");
  assert.equal((await saved()).behavior.customActions.stages.builtin, "workflow");
  await click("Edit module action stages");
  await page.getByLabel("GET path segment").fill("stage-options");
  await click("Review query");
  await click("Apply query");
  assert.equal((await saved()).behavior.customActions.stages.path, "stage-options");
  await click("Add query");
  await pick("Query result", "Transitions by stage");
  await page.getByLabel("Query name").fill("nextStages");
  await click("Review query");
  assert.match(await page.getByRole("dialog").last().innerText(), /stage=draft/);
  await click("Apply query");
  assert.equal((await saved()).behavior.customActions.nextStages.builtin, "transitions");
  await click("Add event");
  await page.getByLabel("Action name").fill("requestReview");
  await click("Review event");
  await click("Apply event");
  assert.equal((await saved()).behavior.customActions.requestReview.event, "REQUEST_REVIEW");
  await click("Add action");
  await page.getByLabel("Action name").fill("publish");
  await click("Add assignment");
  await pick("Target field 1", "stock · integer");
  await page.getByLabel("Input name 1").fill("units");
  await click("Save action");
  const contract = page.getByRole("dialog").last();
  assert.match(await contract.innerText(), /PATCH \/api\/v1\/products\/\{productId\}\/publish/);
  assert.match(await contract.innerText(), /"units": 1/);
  assert.match(await contract.innerText(), /internal\/modules\/product\/action_publish.go/);
  assert.match(await contract.innerText(), /OpenAPI/);
  assert.match(await contract.innerText(), /transaction/);
  await click("Apply action");
  assert.deepEqual((await saved()).behavior.customActions.publish.input, {
    units: { type: "integer", required: true },
  });
  assert.equal((await saved()).behavior.customActions.publish.set.stock, "input.units");
  assert.equal((await saved()).behavior.customActions.publish.to[0], "active");
  await page.goto(base + "indexes");
  await click("Add index");
  await click("Add column");
  await pick("Direction 2", "Descending");
  await page.getByRole("checkbox", { name: "Unique combination" }).check({ force: true });
  await click("Save index");
  assert.deepEqual((await saved()).behavior.indexes[0], {
    fields: { name: 1, sku: -1 },
    options: { unique: true },
  });
  await page.goto(base + "endpoints");
  await click("Edit endpoints");
  await page.getByLabel("Base path").fill("inventory");
  await page.getByRole("checkbox", { name: "Delete", exact: true }).uncheck({ force: true });
  await click("Review endpoints");
  await click("Apply endpoints");
  assert.equal((await saved()).behavior.basePath, "inventory");
  await click("Add record query");
  await page.getByLabel("Query name").fill("productLookup");
  await pick("Filter field 1", "sku · string");
  await page.getByLabel("Parameter 1").fill("productCode");
  await click("Add response field");
  await pick("Response field 2", "stock · integer");
  await page.getByLabel("Response key 2").fill("name");
  await click("Review record query");
  assert.match(await page.locator("dialog [role=alert]").innerText(), /unique/i);
  await page.getByLabel("Response key 2").fill("units");
  for (const [width, theme, scale] of [
    [320, "dark", 200],
    [768, "dark", 100],
    [1440, "light", 100],
  ]) {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    await page.setViewportSize({ width, height: 920 });
    await page.evaluate((n) => (document.documentElement.style.fontSize = n + "%"), scale);
    const drawer = page.getByRole("dialog", { name: "Add record query" });
    assert.ok(await drawer.evaluate((d) => d.scrollWidth <= d.clientWidth + 1));
    await page.getByLabel("Parameter 1").scrollIntoViewIfNeeded();
    if (process.env.KP_DOMAIN_EVIDENCE)
      await page.screenshot({ path: process.env.KP_DOMAIN_EVIDENCE + "/record-query-" + width + ".png" });
  }
  const peersQuery = page.locator(".query-pair").first().locator(".control > :is(button,input)");
  assert.equal(
    (await peersQuery.nth(0).boundingBox()).height,
    (await peersQuery.nth(1).boundingBox()).height,
  );
  await page.emulateMedia({ forcedColors: "active", reducedMotion: "reduce" });
  const trigger = page.getByRole("button", { name: /^Filter field 1 ·/ });
  await trigger.press("ArrowDown");
  await page.getByRole("listbox").waitFor();
  await page.keyboard.press("Escape");
  assert.ok(await trigger.evaluate((el) => el === document.activeElement));
  await page.emulateMedia({ forcedColors: "none", reducedMotion: "reduce" });
  await click("Review record query");
  const review = page.getByRole("dialog").last();
  assert.match(await review.innerText(), /product:read/);
  assert.match(await review.innerText(), /units ← stock/);
  await click("Apply record query");
  assert.deepEqual((await saved()).behavior.customActions.productLookup.projection, {
    filters: { productCode: "sku" },
    columns: { name: "name", units: "stock" },
    limit: 20,
  });
  await page.reload();
  await click("Inspect productLookup endpoint");
  assert.match(await page.getByRole("dialog").innerText(), /GET \/inventory\/product-lookup/);
  await page.keyboard.press("Escape");
  await page.goto(base + "actions");
  await click("Edit record query productLookup");
  await page.getByLabel("Result limit").fill("4");
  await click("Review record query");
  await click("Apply record query");
  assert.equal((await saved()).behavior.customActions.productLookup.projection.limit, 4);
  await page.goto(base + "endpoints");
  await click("Inspect stages endpoint");
  assert.match(await page.locator("dialog").innerText(), /GET \/inventory\/stage-options/);
  await page.keyboard.press("Escape");
  await click("Inspect nextStages endpoint");
  const stageDetails = page.getByRole("dialog", { name: "nextStages endpoint" });
  assert.match(await stageDetails.innerText(), /stage · enum/);
  assert.match(await stageDetails.innerText(), /stage=draft/);
  await pick("Example stage", "active");
  assert.match(await stageDetails.innerText(), /stage=active/);
  assert.match(await stageDetails.innerText(), /terminal/);
  await page.getByRole("button", { name: "Example stage · active" }).press("ArrowDown");
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  assert.match(await stageDetails.innerText(), /stage=archived/);
  for (const [width, theme, scale] of [
    [320, "dark", 200],
    [768, "light", 100],
    [1440, "light", 100],
  ]) {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    await page.setViewportSize({ width, height: 920 });
    await page.evaluate((n) => (document.documentElement.style.fontSize = n + "%"), scale);
    assert.ok(await stageDetails.evaluate((d) => d.scrollWidth <= d.clientWidth + 1));
    if (process.env.KP_DOMAIN_EVIDENCE)
      await page.screenshot({ path: process.env.KP_DOMAIN_EVIDENCE + "/transition-" + width + ".png" });
  }
  await page.keyboard.press("Escape");
  await click("Inspect requestReview endpoint");
  assert.match(await page.locator("dialog").innerText(), /180 characters/);
  await page.keyboard.press("Escape");
  await click("Inspect publish endpoint");
  const detail = page.getByRole("dialog", { name: "publish endpoint" });
  assert.match(await detail.innerText(), /units · integer/);
  assert.match(await detail.innerText(), /stock ← input.units/);
  await page.keyboard.press("Escape");
  await page.goto(base + "permissions");
  await click("Edit update permission");
  await page.getByLabel("Permission code").fill("*");
  await click("Review permission");
  assert.match(await page.locator("dialog [role=alert]").innerText(), /permission/);
  await page.getByLabel("Permission code").fill("inventory:edit");
  await click("Review permission");
  await click("Apply permission");
  assert.equal((await saved()).behavior.permissions.update, "inventory:edit");
  await page.goto(base + "formulas");
  await click("Add formula");
  await page.getByLabel("New field name").fill("stockValue");
  await click("Save formula");
  assert.ok((await saved()).behavior.computed.stockValue);
  await page.goto(base + "workflow");
  await click("Edit transitions from draft");
  await page.getByRole("checkbox", { name: "active", exact: true }).uncheck({ force: true });
  await click("Save transitions");
  assert.match(await page.locator("dialog [role=alert]").innerText(), /publish/);
  await page.keyboard.press("Escape");
  await click("Keep editing");
  assert.equal(await page.getByRole("checkbox", { name: "active", exact: true }).isChecked(), false);
  await click("Cancel");
  await click("Discard edits");
  await page.goto(base + "workflow");
  await page.getByRole("button", { name: "Module · product" }).click();
  await page.getByRole("option", { name: "category", exact: true }).click();
  await click("Add status");
  await page.getByLabel("Status name").fill("building");
  await page.evaluate(() => history.back());
  await click("Keep editing");
  assert.equal(new URL(page.url()).searchParams.get("module"), "category");
  assert.equal(await page.getByLabel("Status name").inputValue(), "building");
  await click("Cancel");
  await click("Discard edits");
  await page.goto(base + "actions");
  await click("Edit action publish");
  const assignment = page.locator(".domain-assignment");
  await assignment.scrollIntoViewIfNeeded();
  const peers = assignment.locator(".domain-grid .control > :is(button,input)");
  assert.equal(await peers.count(), 2);
  assert.equal((await peers.nth(0).boundingBox()).height, (await peers.nth(1).boundingBox()).height);
  if (process.env.KP_DOMAIN_EVIDENCE)
    await page.screenshot({ path: process.env.KP_DOMAIN_EVIDENCE + "/assignment-light.png" });
  await page.setViewportSize({ width: 320, height: 700 });
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await assignment.scrollIntoViewIfNeeded();
  assert.ok(await assignment.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  if (process.env.KP_DOMAIN_EVIDENCE)
    await page.screenshot({ path: process.env.KP_DOMAIN_EVIDENCE + "/assignment-dark.png" });
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1440, height: 920 });
  await page.goto(base + "actions");
  await page.getByRole("button", { name: "Module · product" }).click();
  await page.getByRole("option", { name: "category", exact: true }).click();
  await click("Add action");
  await page.getByLabel("Action name").fill("rename");
  await click("Add assignment");
  await page.getByLabel("Input name 1").fill("title");
  await click("Save action");
  await click("Apply action");
  const renamed = await page.evaluate(
    () => JSON.parse(localStorage.getItem("kimepop.design.1")).modules[1].behavior.customActions.rename,
  );
  assert.deepEqual(renamed.to, []);
  assert.deepEqual(renamed.input, { title: { type: "string", required: true } });
  await page.goto(base + "workflow&module=category");
  await page.getByText("Unknown or ambiguous module.").waitFor();
  for (const view of ["workflow", "actions", "indexes", "formulas", "endpoints", "permissions"]) {
    await page.goto(base + view);
    await page.locator(".domain-workbench").waitFor();
    for (const [width, theme, scale] of [
      [1440, "light", 100],
      [768, "dark", 100],
      [320, "dark", 200],
    ]) {
      await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate((scale) => (document.documentElement.style.fontSize = scale + "%"), scale);
      const overflow = await page.evaluate(
        () =>
          document.body.scrollWidth > innerWidth ||
          document.querySelector(".domain-workbench").scrollWidth >
            document.querySelector(".domain-workbench").clientWidth + 1,
      );
      assert.equal(overflow, false, view + " overflow at " + width);
      if (process.env.KP_DOMAIN_EVIDENCE)
        await page.screenshot({
          path: process.env.KP_DOMAIN_EVIDENCE + "/" + view + "-" + width + ".png",
          fullPage: true,
        });
    }
  }
  await page.goto(base + "formulas");
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await click("Add formula");
  const modal = page.locator("dialog.domain-form");
  assert.equal(await modal.evaluate((d) => d.scrollWidth <= d.clientWidth + 1), true);
  await page.getByRole("button", { name: /Operation ·/ }).press("ArrowDown");
  await page.getByRole("listbox").waitFor();
  await page.keyboard.press("Escape");
  assert.equal(
    await page.getByRole("button", { name: /Operation ·/ }).evaluate((b) => b === document.activeElement),
    true,
  );
  await click("Cancel");
  await page.emulateMedia({ forcedColors: "active", reducedMotion: "reduce" });
  await page.evaluate(() => (document.documentElement.style.fontSize = "100%"));
  await click("Add formula");
  if (process.env.KP_DOMAIN_EVIDENCE)
    await page.screenshot({ path: process.env.KP_DOMAIN_EVIDENCE + "/drawer-forced.png" });
  await click("Cancel");
  assert.deepEqual(errors, []);
});

for (const runtime of process.env.KIMEPOP_GO ? ["go", "node"] : ["node"]) {
  test(runtime + " visual defaults and module rules survive ZIP, review and apply", async (t) => {
    const fs = require("node:fs"),
      os = require("node:os"),
      path = require("node:path");
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-designer-"));
    t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
    const root = path.join(tmp, "ledger");
    const server = await gui({ port: "0", chooseFolder: async () => root });
    t.after(() => server.close());
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("dialog", (dialog) => dialog.accept());
    const btn = (name) => page.getByRole("button", { name, exact: true });
    const click = (name) => btn(name).click();
    await page.goto("http://127.0.0.1:" + server.address().port + "/");
    const design = await require("../domain-fixture.cjs")(runtime);
    delete design.modules[0].fields[4].options;
    const { field } = await import("../../gui/web/design.mjs");
    design.modules[0].fields.push({ ...field("deposit", "money", true), arg: "12,2" });
    design.modules[0].behavior.customActions.byCode = {
      builtin: "records",
      target: "query",
      path: "by-code",
      method: "GET",
      permission: "invoice:summary",
      from: [],
      to: [],
      projection: { filters: { refCode: "code" }, columns: { totalUnits: "quantity" }, limit: 10 },
    };
    const chooser = page.waitForEvent("filechooser");
    await click("Open design");
    await (await chooser).setFiles({
      name: "ledger.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(design)),
    });
    await page.locator("dialog").getByRole("button", { name: "Open design", exact: true }).click();
    await click("Configure price");
    await page.getByLabel("Minimum", { exact: true }).fill("1.00");
    await page.getByLabel("Maximum", { exact: true }).fill("400.00");
    await page.getByLabel("Default value", { exact: true }).fill("3.25");
    await click("Apply settings");
    await click("Configure deposit");
    await page.getByLabel("Default amount").fill("8.01");
    await page.getByLabel("Currency code").fill("USD");
    await click("Apply settings");
    await click("Configure reference");
    assert.doesNotMatch(await page.locator("dialog").innerText(), /Generated once/);
    await click("Default value · No default");
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await click("Apply settings");
    assert.match(await page.locator("#preview").innerText(), /dynamicDefault/);
    const next = page.waitForEvent("download", { timeout: 15000 });
    await click("Generate project");
    const zip = require("fflate").unzipSync(fs.readFileSync(await (await next).path()));
    for (const [key, content] of Object.entries(zip)) {
      if (key.endsWith("/")) continue;
      const out = path.resolve(tmp, key);
      assert.ok(out.startsWith(root + path.sep));
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, content);
    }
    await click("Close");
    await click("Open project");
    await click("Choose folder…");
    await btn("Review changes").waitFor();
    const url = new URL(page.url());
    url.search = "?view=endpoints&module=invoice";
    await page.goto(url.toString());
    await click("Edit endpoints");
    await page.getByLabel("Base path").fill("ledger-v2");
    await click("Review endpoints");
    await click("Apply endpoints");
    await click("Edit record query byCode");
    await page.getByLabel("Response key 1").fill("count");
    await click("Review record query");
    await click("Apply record query");
    await click("Inspect reprioritize endpoint");
    assert.match(await page.getByRole("dialog").innerText(), /enum · low, normal, high/);
    await page.keyboard.press("Escape");
    await click("Inspect finalize endpoint");
    await page
      .getByRole("dialog", { name: "finalize endpoint" })
      .getByRole("button", { name: "Business actions", exact: true })
      .click();
    await click("Edit action escalate");
    await click("Fixed value 1 · high");
    await page.getByRole("option", { name: "normal", exact: true }).click();
    await click("Save action");
    assert.match(await page.getByRole("dialog").last().innerText(), /priority ← normal/);
    await click("Apply action");
    await click("Edit action reprioritize");
    await page.getByLabel("Input name 1").fill("severity");
    await click("Save action");
    await click("Apply action");
    await click("Edit action finalize");
    await page
      .getByLabel("Input name 1")
      .or(page.getByLabel("Input name 2"))
      .or(page.getByLabel("Input name 3"))
      .fill("confirmation");
    await click("Save action");
    await click("Apply action");
    async function applyReviewedSource() {
      // Both rounds run the source generator. Keep the same deadline for
      // each review and write while ordinary controls stay bounded at 8s.
      const calls = [];
      const observe = (response) => {
        const path = new URL(response.url()).pathname;
        if (["/review", "/apply"].includes(path) && response.request().method() === "POST")
          calls.push([path, response.status()]);
      };
      page.on("response", observe);
      try {
        await click("Review changes");
        await btn("Apply changes").click({ timeout: 35000 });
        await btn("Done").click({ timeout: 35000 });
        await page.waitForFunction(() => !document.querySelector("dialog[open]"));
        assert.deepEqual(calls, [["/review", 200], ["/apply", 200]]);
      } finally {
        page.off("response", observe);
      }
    }
    await applyReviewedSource();
    const cli =
      runtime === "go" ? [process.env.KIMEPOP_GO] : [process.execPath, require.resolve("../../bin/cli")];
    const mod = require("../../gui/project")(root, cli).read().design.modules[0];
    assert.equal(mod.behavior.basePath, "ledger-v2");
    assert.deepEqual(mod.fields.find((f) => f.name === "price").options, {
      minExact: "1.00",
      maxExact: "400.00",
      default: "3.25",
    });
    assert.deepEqual(mod.behavior.customActions.byCode.projection, {
      filters: { refCode: "code" },
      columns: { count: "quantity" },
      limit: 10,
    });
    assert.deepEqual(mod.behavior.customActions.escalate.set.priority, { literal: "normal" });
    assert.equal(mod.behavior.customActions.reprioritize.set.priority, "input.severity");
    assert.deepEqual(mod.behavior.customActions.reprioritize.input.severity.values, [
      "low",
      "normal",
      "high",
    ]);
    assert.equal(mod.behavior.customActions.finalize.set.memo, "input.confirmation");
    assert.deepEqual(mod.behavior.customActions.finalize.input, {
      confirmation: { type: "string", required: true },
    });
    assert.equal(mod.fields.find((f) => f.name === "reference").options.dynamicDefault, "uuid");
    assert.equal(mod.behavior.computed.total.op, "multiply");
    assert.deepEqual(mod.fields.find((f) => f.name === "deposit").options.default, {
      amount: "8.01",
      currency: "USD",
    });

    const go = runtime === "go";
    const dir = path.join(root, go ? "internal/modules/invoice" : "src/modules/invoice");
    const specPath = path.join(dir, go ? "invoice.spec.json" : "invoice.spec.js");
    const spec = go ? JSON.parse(fs.readFileSync(specPath, "utf8")) : require(specPath);
    spec.customActions.totals = {
      target: "query",
      permission: "invoice:totals",
      method: "GET",
      path: "totals",
    };
    fs.writeFileSync(
      specPath,
      (go ? "" : "module.exports = ") + JSON.stringify(spec, null, 2) + (go ? "\n" : ";\n"),
    );
    require("node:child_process").execFileSync(cli[0], [...cli.slice(1), "generate"], {
      cwd: root,
      stdio: "pipe",
    });
    const hook = path.join(dir, go ? "action_totals.go" : "actions/totals/totals.hook.js");
    fs.appendFileSync(hook, "\n// Local customization\n");
    const code = fs.readFileSync(hook, "utf8");
    const session = await gui({ port: "0", chooseFolder: async () => root });
    t.after(() => session.close());
    await page.goto("http://127.0.0.1:" + session.address().port + "/");
    await click("Open project");
    await click("Choose folder…");
    await btn("Review changes").waitFor();
    const here = new URL(page.url());
    here.search = "?view=endpoints&module=invoice";
    await page.goto(here.toString());
    await btn("Edit record query byCode").waitFor();
    if (go) await page.getByText("Implementation required · totals", { exact: true }).waitFor({timeout:4500});
    await click("Edit response for totals");
    await page.getByLabel("Field name 1").fill("count");
    await page.emulateMedia({ forcedColors: "active", reducedMotion: "reduce" });
    await btn("Field type 1 · string").press("ArrowDown");
    await page.getByRole("listbox").waitFor();
    await page.keyboard.press("Escape");
    assert.equal(await btn("Field type 1 · string").evaluate((b) => b === document.activeElement), true);
    if (process.env.KP_DOMAIN_EVIDENCE)
      await page.screenshot({ path: process.env.KP_DOMAIN_EVIDENCE + "/response-forced.png" });
    await page.emulateMedia({ forcedColors: "none", reducedMotion: "reduce" });
    await click("Field type 1 · string");
    await page.getByRole("option", { name: "integer", exact: true }).click();
    await page.getByRole("checkbox", { name: "Required 1", exact: true }).check({ force: true });
    await click("Add response field");
    await page.getByLabel("Field name 2").fill("count");
    await click("Review response");
    assert.match(await page.locator("dialog [role=alert]").innerText(), /unique/);
    await page.getByLabel("Field name 2").fill("label");
    await page.keyboard.press("Escape");
    await click("Keep editing");
    assert.equal(await page.getByLabel("Field name 2").inputValue(), "label");
    const modal = page.locator("dialog.domain-form");
    for (const [width, scheme, scale] of [
      [1440, "light", 100],
      [768, "dark", 100],
      [320, "dark", 200],
    ]) {
      await page.setViewportSize({ width, height: 850 });
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
      await page.evaluate((s) => (document.documentElement.style.fontSize = s + "%"), scale);
      await page.getByLabel("Field name 2").scrollIntoViewIfNeeded();
      assert.ok(await modal.evaluate((d) => d.scrollWidth <= d.clientWidth + 1));
      assert.ok(
        await modal.locator(".response-field").evaluateAll(
          (rows) =>
            rows.length === 2 &&
            rows.every((row) => {
              const controls = [...row.querySelectorAll("input[type=text],button,.box")];
              return (
                controls.length === 4 &&
                controls.every((a) =>
                  controls.every(
                    (b) =>
                      a.getBoundingClientRect().top !== b.getBoundingClientRect().top ||
                      a.offsetHeight === b.offsetHeight,
                  ),
                )
              );
            }),
        ),
        "Response controls align at " + width,
      );
      if (process.env.KP_DOMAIN_EVIDENCE)
        await page.screenshot({ path: process.env.KP_DOMAIN_EVIDENCE + "/response-" + width + ".png" });
    }
    await click("Review response");
    assert.match(await page.getByRole("dialog").last().innerText(), /invoice:totals/);
    await click("Apply response");
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => (document.documentElement.style.fontSize = "100%"));
    await applyReviewedSource();
    const refreshed = require("../../gui/project")(root, cli).read().design.modules[0];
    assert.deepEqual(refreshed.handlerResponses.totals, {
      method: "GET",
      permission: "invoice:totals",
      path: "totals",
      output: { count: { type: "integer", required: true }, label: { type: "string" } },
    });
    assert.equal(fs.readFileSync(hook, "utf8"), code);
    assert.deepEqual(errors, []);
  });
}

test("document index designers support ordered query keys and persist a unique design", async (t) => {
  const server = await gui({ port: "0", chooseFolder: null });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(3000);
  const url = "http://127.0.0.1:" + server.address().port + "/?view=indexes&module=product";
  await page.goto(url);
  const btn = (name) => page.getByRole("button", { name, exact: true });
  for (const [runtime, database, width, scale] of [
    ["go", "mysql", 768, 100],
    ["go", "mongodb", 320, 200],
    ["node", "postgres", 1440, 100],
    ["go", "oracle", 768, 100],
    ["go", "sqlserver", 768, 100],
  ]) {
    const design = (await import("../../gui/web/design.mjs")).starter();
    Object.assign(design, { runtime, database, nodeDatabase: runtime === "node" ? database : "mongodb" });
    await page.evaluate((d) => localStorage.setItem("kimepop.design.1", JSON.stringify(d)), design);
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme: width === 768 ? "light" : "dark", reducedMotion: "reduce" });
    await page.reload();
    await page.evaluate((scale) => (document.documentElement.style.fontSize = scale + "%"), scale);
    if (["oracle", "sqlserver"].includes(database)) {
      await page.getByText(/field uniqueness only/).waitFor();
      assert.equal(await btn("Add index").count(), 0);
      continue;
    }
    await btn("Add index").click();
    await btn("Add column").click();
    const modal = page.locator("dialog.domain-form");
    await page.getByRole("button", { name: /^Direction 2 · / }).click();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.getByRole("checkbox", { name: "Unique combination" }).check({ force: true });
    assert.ok(
      await modal
        .locator(".domain-column")
        .evaluateAll(
          (rows) =>
            rows.length === 2 &&
            rows.every((row) =>
              [...row.querySelectorAll("button")].every((a) =>
                [...row.querySelectorAll("button")].every(
                  (b) =>
                    a.getBoundingClientRect().top !== b.getBoundingClientRect().top ||
                    a.offsetHeight === b.offsetHeight,
                ),
              ),
            ),
        ),
      "matching picker and remove heights at " + width,
    );
    assert.ok(await modal.evaluate((d) => d.scrollWidth <= d.clientWidth + 1));
    if (process.env.KP_DOMAIN_EVIDENCE)
      await page.screenshot({ path: process.env.KP_DOMAIN_EVIDENCE + "/combination-" + width + ".png" });
    await btn("Save index").click();
    await page.reload();
    await btn("Edit index name, sku").click();
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")));
    assert.deepEqual(saved.modules[0].behavior.indexes, [
      { fields: { name: 1, sku: -1 }, options: { unique: true } },
    ]);
    await btn("Cancel").click();
    await btn("Remove index name, sku").click();
    assert.match(await page.locator("dialog").innerText(), /product.*name, sku/);
    await btn("Remove index").click();
    const after = await page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")));
    assert.deepEqual(after.modules[0].behavior.indexes, []);
  }
});
