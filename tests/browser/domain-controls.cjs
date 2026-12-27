// Real browser journeys through the designer, draft persistence and generation.
// Seed only the initial, synthetic draft. No click handler or response is replaced.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { browserType, fullTab } = require("./fixture-engine.cjs");
const gui = require("../../gui/server");

async function designer(t, initial) {
  const server = await gui({ port: "0", chooseFolder: null });
  t.after(() => server.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 1440, height: 920 },
    colorScheme: "light",
    reducedMotion: "reduce",
  });
  const faults = [];
  page.on("pageerror", (e) => faults.push(e.name));
  t.after(() => assert.deepEqual(faults, []));
  page.setDefaultTimeout(7500);
  if (process.env.KP_AXE) await page.addInitScript({ path: process.env.KP_AXE });
  const origin = "http://127.0.0.1:" + server.address().port;
  await page.addInitScript((d) => {
    if (!localStorage.getItem("kimepop.design.1"))
      localStorage.setItem("kimepop.design.1", JSON.stringify(d));
  }, initial);
  const visit = async (view, mod = initial.modules[0].name) => {
    await page.goto(origin + "/?view=" + view + "&module=" + encodeURIComponent(mod));
    await page.locator(".domain-workbench").waitFor();
  };
  const b = (name, scope = page) => scope.getByRole("button", { name, exact: true });
  const label = (name, scope = page) => scope.getByLabel(name, { exact: true });
  const d = (name) => page.getByRole("dialog", { name, exact: true });
  const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")));
  const view = async (width, theme = "light", doubled = false) => {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    await page.setViewportSize({ width, height: width === 320 ? 715 : 900 });
    await page.evaluate(
      (double) => (document.documentElement.style.fontSize = double ? "32px" : ""),
      doubled,
    );
  };
  const check = async (scope, name) => {
    await scope.waitFor({ state: "visible" });
    const metrics = await scope.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      const buttons = [
        ...el.querySelectorAll(":scope > footer button, :scope > form > footer button"),
      ].filter((b) => b.getClientRects().length);
      return {
        clipped: rect.left < -1 || rect.right > innerWidth + 1 || el.scrollWidth > el.clientWidth + 1,
        horizontal: [...el.querySelectorAll(".body,footer,.actions")]
          .filter((n) => n.clientWidth && n.scrollWidth > n.clientWidth + 1)
          .map((n) => n.className),
        checks: [...el.querySelectorAll(".domain-checks")].filter((group) => group.clientWidth).map((group) => {
          const frame = getComputedStyle(group);
          const cells = [...group.querySelectorAll(":scope > .box")].filter((cell) => cell.clientWidth);
          return frame.borderWidth === "1px" && frame.padding === "0px" && frame.gap === "1px" &&
            cells.every((cell) => {
              const style = getComputedStyle(cell);
              return style.borderWidth === "0px" && style.backgroundColor !== frame.backgroundColor;
            });
        }),
        heights: [...new Set(buttons.map((b) => b.offsetHeight))],
        footerVisible: buttons.every(
          (b) => b.getBoundingClientRect().top >= 0 && b.getBoundingClientRect().bottom <= innerHeight,
        ),
      };
    });
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "controls-" + name + ".png") });
    assert.equal(metrics.clipped, false, name + " fits the viewport");
    assert.deepEqual(metrics.horizontal, [], name + " avoids horizontal overflow");
    assert.ok(metrics.checks.every(Boolean), name + " checkbox groups need one perimeter and single dividers");
    assert.ok(metrics.heights.length <= 1, name + " footer buttons share one height");
    assert.ok(metrics.footerVisible, name + " review actions stay in the viewport");
    if (process.env.KP_AXE) {
      const violations = await scope.evaluate(async (el) =>
        (
          await window.axe.run(el, {
            runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
          })
        ).violations.map((v) => [v.id, v.nodes.map((n) => n.target)]),
      );
      assert.deepEqual(violations, [], name);
    }
  };
  return { page, origin, visit, b, label, d, saved, view, check };
}

test(
  "Go storage review preserves the owner, mapped columns and relational choice across reload",
  { timeout: 120000 },
  async (t) => {
    const { blank, moduleSpec, field, plan } = await import("../../gui/web/design.mjs");
    const depot = moduleSpec("depot");
    depot.fields = [field("label", "string", true), field("region", "integer")];
    const sale = moduleSpec("sale");
    sale.fields = [field("units", "integer", true)];
    const seed = { ...blank(), name: "warehouse", modules: [depot, sale] };
    const { page, visit, b, label, d, saved, view, check } = await designer(t, seed);
    await visit("indexes");
    const store = page.locator(".domain-workbench");
    await b("Map existing table").press("Enter");
    let edit = d("Map existing table");
    const fill = async (name, value) => label(name, edit).fill(value);
    for (const [name, value] of [
      ["Source schema", "archive"],
      ["Source table", "stores"],
      ["Primary key column", "key"],
      ["Version column", "revision"],
      ["Column for label", "caption"],
      ["Column for region", "caption"],
    ])
      await fill(name, value);
    await check(edit, "mapping");
    await b("Review mapping", edit).click();
    const error = edit.locator('p[role="alert"]');
    assert.ok(await error.innerText());
    assert.equal((await saved()).modules[0].behavior, undefined);
    await fill("Column for region", "zone");
    assert.equal(await error.textContent(), "");
    await page.keyboard.press("Escape");
    await b("Keep editing", d("Discard edits?")).press("Enter");
    assert.equal(await label("Column for region", edit).inputValue(), "zone");
    await b("Review mapping", edit).click();
    const review = d("Review mapping");
    await check(review, "mapping-review");
    assert.match(await review.innerText(), /archive\.stores/);
    await b("Cancel", review).press("Enter");
    assert.equal(await label("Version column", edit).inputValue(), "revision");
    await b("Review mapping", edit).press("Enter");
    await b("Use mapping", review).click();
    await b("Edit mapping").waitFor();
    await page.reload();
    await b("Edit mapping").waitFor();
    const mapping = {
      schema: "archive",
      table: "stores",
      id: "key",
      version: "revision",
      columns: { label: "caption", region: "zone" },
    };
    const current = (await saved()).modules[0].behavior;
    assert.deepEqual(current.existingTable, mapping);
    assert.deepEqual(current.actions, ["list", "find"]);
    assert.equal(current.bulk, false);
    assert.ok(!(await saved()).modules[1].behavior);
    await view(320, "dark", true);
    await b("Edit mapping").click();
    await edit.waitFor();
    await check(edit, "mapping-narrow");
    await fill("Source table", "stations");
    await b("Review mapping", edit).press("Enter");
    await check(review, "mapping-review-narrow");
    await b("Use mapping", review).press("Enter");
    await store.getByText("archive.stations", { exact: true }).waitFor();
    mapping.table = "stations";
    assert.deepEqual((await saved()).modules[0].behavior.existingTable, mapping);

    await visit("indexes", "sale");
    await view(768, "dark");
    await b("Change storage").click();
    const change = d("Change storage");
    const toggle = change.getByRole("checkbox", { name: "Use relational storage" });
    await toggle.check();
    await check(change, "storage");
    await b("Review storage", change).click();
    await check(d("Review storage"), "storage-review");
    await b("Apply storage").click();
    await store.getByText("Relational", { exact: true }).waitFor();
    await page.reload();
    await store.getByText("Relational", { exact: true }).waitFor();
    await b("Change storage").click();
    assert.equal(await toggle.isChecked(), true);
    await toggle.uncheck();
    await b("Cancel", change).click();
    await b("Discard edits", d("Discard edits?")).click();
    const result = await saved();
    assert.equal(result.modules[1].behavior.storage, "relational");
    assert.deepEqual(result.modules[0].behavior.existingTable, mapping);
    assert.equal(plan(result).runtime, "go");
    for (const [runtime, database] of [
      ["go", "sqlite"],
      ["node", "postgres"],
    ]) {
      const invalid = structuredClone(result);
      Object.assign(invalid, { runtime, database, nodeDatabase: database });
      assert.throws(() => plan(invalid), /PostgreSQL|mapped|mapping|existing table/i);
    }
  },
);

async function pick(page, scope, name, value) {
  const trigger = scope.getByRole("button", { name: new RegExp("^" + name + " · ") });
  await trigger.press("Enter");
  await page.getByRole("option", { name: value, exact: true }).click();
  await scope.getByRole("button", { name: name + " · " + value, exact: true }).waitFor();
}

test(
  "Go portal preview respects its role, keeps unsaved fields and persists reviewed columns",
  { timeout: 120000 },
  async (t) => {
    const { pilot } = await import("../../examples/regulatory/design.mjs");
    const { plan } = await import("../../gui/web/design.mjs");
    const original = pilot();
    const { page, visit, b, label, d, saved, view, check } = await designer(t, original);
    await visit("endpoints");
    await b("Design portal").click();
    const edit = d("Design portal");
    await label("Publish register", edit).uncheck();
    await label("Publish register", edit).check();
    await label("Application name", edit).fill("Records office");
    await label("Register title", edit).fill("Open requests");
    await label("Show register dashboard", edit).check();
    await label("Allow register administration", edit).check();
    await label("rate", edit).uncheck();
    await label("withdraw · submitted → withdrawn", edit).uncheck();
    await check(edit, "register");
    const open = b("Preview portal", edit);
    await open.press("Enter");
    const preview = d("Portal preview");
    await check(preview, "reader");
    const sample = preview.locator(".portal-sample");
    await sample.getByText("Read-only preview", { exact: true }).waitFor();
    await sample.getByText("Records office", { exact: true }).waitFor();
    assert.equal(await sample.getByText("rate", { exact: true }).count(), 0);
    assert.equal(await sample.getByText("amount", { exact: true }).count(), 1);
    assert.equal(await sample.getByText(/Available with permission/).count(), 0);
    await view(768, "dark");
    await pick(page, preview, "Preview role", "Operator");
    const allowed = await sample.getByText(/Available with permission/).innerText();
    assert.match(allowed, /submit/);
    assert.doesNotMatch(allowed, /withdraw/);
    await check(preview, "operator");
    await pick(page, preview, "Preview role", "Register administrator");
    await sample.getByText(/No business actions granted/).waitFor();
    await view(320, "dark", true);
    await b("Close preview", preview).focus();
    await check(preview, "administrator-320");
    await b("Close preview", preview).press("Enter");
    assert.ok(await open.evaluate((el) => el === document.activeElement));
    assert.equal(await label("Register title", edit).inputValue(), "Open requests");
    assert.equal((await saved()).modules[0].behavior.portal.title, "Data requests");
    await b("Review portal", edit).click();
    const review = d("Review portal");
    await check(review, "register-review");
    assert.match(await review.innerText(), /Records office/);
    await b("Apply portal", review).click();
    await b("Design portal").waitFor();
    await page.reload();
    await b("Design portal").click();
    assert.ok(await label("Show register dashboard", edit).isChecked());
    assert.equal(await label("rate", edit).isChecked(), false);
    const updated = await saved(),
      changes = updated.modules[0].behavior.portal;
    assert.deepEqual(changes, {
      ...original.modules[0].behavior.portal,
      title: "Open requests",
      application: "Records office",
      dashboard: true,
      administration: true,
      columns: original.modules[0].behavior.portal.columns.filter((n) => n !== "rate"),
      commands: original.modules[0].behavior.portal.commands.filter((n) => n !== "withdraw"),
    });
    assert.equal(plan(updated).runtime, "go");
  },
);

test(
  "Go release configuration rejects an invalid delegation timeout and reviews the named access stages",
  { timeout: 120000 },
  async (t) => {
    const { pilot } = await import("../../examples/regulatory/design.mjs");
    const { plan } = await import("../../gui/web/design.mjs");
    const original = pilot();
    const { page, visit, b, label, d, saved, view, check } = await designer(t, original);
    await visit("endpoints");
    await b("Configure release").click();
    const edit = d("Configure release");
    const protect = label("Restrict downloads to the record creator", edit);
    await protect.uncheck();
    await protect.check();
    await pick(page, edit, "Approval status", "held");
    await pick(page, edit, "Granted status", "revoked");
    await pick(page, edit, "Approval status", "approved");
    await pick(page, edit, "Granted status", "granted");
    const timeout = label("Lookup timeout in milliseconds", edit);
    await timeout.fill("99");
    await b("Review release", edit).press("Enter");
    const error = edit.getByRole("alert").filter({ hasText: /100.*5000/ });
    await error.waitFor();
    await timeout.fill("1900");
    assert.equal(await error.count(), 0);
    await view(320, "light", true);
    await check(edit, "release-320");
    await b("Review release", edit).press("Enter");
    const review = d("Review release");
    await check(review, "release-check-320");
    assert.match(await review.innerText(), /approved.*granted/);
    assert.match(await review.innerText(), /1900 ms/);
    await b("Apply release", review).press("Enter");
    await b("Configure release").waitFor();
    await page.reload();
    await b("Configure release").click();
    assert.equal(await timeout.inputValue(), "1900");
    const update = await saved();
    assert.equal(plan(update).runtime, "go");
    assert.deepEqual(update.modules[0].behavior.release.delegation, {
      ...original.modules[0].behavior.release.delegation,
      timeoutMs: 1900,
    });
  },
);

for (const runtime of ["go", "node"])
  test(
    runtime + " calculation order reflects saved precision, operands, and removed tiers after reopening",
    { timeout: 120000 },
    async (t) => {
      const { sample } = require("../fixtures/workflow-service.cjs");
      const { applyTerms } = require("../fixtures/rate-formulas.cjs");
      const { plan } = await import("../../gui/web/design.mjs");
      const seed = await sample(runtime);
      applyTerms(seed.modules[0]);
      const { page, visit, b, label, d, saved, view, check } = await designer(t, seed);
      await visit("formulas");
      await b("Edit formula fee").click();
      const edit = page.locator("dialog.domain-form[open]");
      assert.equal(await label("Minimum 2", edit).inputValue(), "20.00");
      await b("Add tier", edit).click();
      const third = label("Minimum 3", edit);
      await third.fill("12.50");
      await label("Rate 3 in basis points", edit).fill("260");
      await b("Save formula", edit).click();
      await edit.getByText(/increasing minimums/).waitFor();
      await b("Remove tier 3", edit).press("Enter");
      assert.equal(await third.count(), 0);
      assert.equal(await edit.getByText(/increasing minimums/).count(), 0);
      assert.equal(await label("Rate 2 in basis points", edit).inputValue(), "750");
      await view(768, "dark");
      await check(edit, runtime + "-tiers");
      await b("Save formula", edit).click();
      await b("Add formula").click();
      const form = d("Add formula");
      await pick(page, form, "Operation", "Add");
      await pick(page, form, "Operand 1", "fee");
      await pick(page, form, "Operand 2", "cost");
      await label("New field name", form).fill("totalCharge");
      await label("Precision", form).fill("24");
      await label("Decimal places", form).fill("3");
      await view(320, "dark", true);
      await check(form, runtime + "-precision");
      await b("Save formula", form).press("Enter");
      await b("Edit formula totalCharge").waitFor();
      await page.reload();
      await view(320, "light", true);
      await b("Calculation order").press("Enter");
      const order = d("Calculation order");
      await check(order, runtime + "-order");
      const content = order.getByRole("region", { name: "Calculation order details" });
      await content.press("End");
      await page.waitForFunction(
        () => document.querySelector("dialog.domain-drawer[open] .body")?.scrollTop > 0,
      );
      await view(1440);
      assert.equal(
        await b("Done", order).evaluate((button) => {
          const container = button.parentElement;
          const css = getComputedStyle(container);
          return (
            Math.abs(
              button.offsetWidth -
                container.clientWidth +
                parseFloat(css.paddingLeft) +
                parseFloat(css.paddingRight),
            ) < 2
          );
        }),
        true,
        "Only action spans the footer",
      );
      const reviewed = await order.innerText();
      assert.match(reviewed, /fee, cost → totalCharge/);
      assert.match(reviewed, /totalCharge · decimal \(24,3\)/);
      assert.ok(reviewed.indexOf("→ fee") < reviewed.indexOf("→ totalCharge"));
      await b("Done", order).press("Enter");
      await order.waitFor({ state: "hidden" });
      const latest = await saved();
      const { computed } = latest.modules[0].behavior;
      assert.equal(computed.fee.version, 2);
      assert.deepEqual(computed.fee.rate.bands, seed.modules[0].behavior.computed.fee.rate.bands);
      assert.deepEqual(computed.totalCharge.args, ["fee", "cost"]);
      assert.equal(plan(latest).runtime, runtime);
    },
  );

async function invoiceControls(t, runtime) {
  const design = await require("../domain-fixture.cjs")(runtime);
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
  return designer(t, design);
}

for (const runtime of ["go", "node"]) {
  test(
    runtime + " permissions open the named route and action, then restore the originating control",
    async (t) => {
      const design = await require("../domain-fixture.cjs")(runtime);
      design.modules[0].behavior.exportFields = ["code"];
      const { page, origin, visit, b, d, saved, view, check } = await designer(t, design);
      await visit("permissions");
      const main = page.locator("main");
      const original = await saved();
      const back = async (name) => {
        await page.goBack();
        await page.waitForURL((u) => u.searchParams.get("view") === "permissions");
        await b(name, main).waitFor();
        await page.waitForFunction((label) => {
          const target = document.activeElement;
          return (target?.getAttribute("aria-label") || target?.textContent?.trim()) === label;
        }, name);
      };
      const route = "View CSV export route";
      await b(route, main).press("Enter");
      await page.locator(".domain-endpoints").waitFor();
      await page.waitForFunction(() => document.activeElement?.matches(".domain-endpoints li"));
      assert.match(await page.locator("li:focus").innerText(), /\/bills\/export/);
      await check(page.locator("li:focus"), "route-from-permission-" + runtime);
      await back(route);
      await view(768, "dark");
      const command = "View action amend";
      await b(command, main).click();
      await page.locator(".domain-actions").waitFor();
      const target = b("Edit action amend", main);
      await target.waitFor();
      await page.waitForFunction(
        () => document.activeElement?.getAttribute("aria-label") === "Edit action amend",
      );
      await check(main.locator("li[data-operation=amend]"), "action-from-permission-" + runtime);
      await page.keyboard.press("Enter");
      await d("Edit action").waitFor();
      assert.equal(await d("Edit action").getByLabel("Required permission").inputValue(), "invoice:amend");
      await page.keyboard.press("Escape");
      await d("Edit action").waitFor({ state: "hidden" });
      await back(command);
      await b("API endpoints", main).click();
      await page.locator(".domain-endpoints").waitFor();
      await back("API endpoints");
      await b("Roles & permissions", main).press("Enter");
      await page.waitForURL((u) => u.searchParams.get("view") === "roles");
      await back("Roles & permissions");
      await b("Fields", page.locator(".domain-toolbar")).click();
      await main.getByLabel("Field name 1", { exact: true }).waitFor();
      assert.equal(new URL(page.url()).searchParams.get("module"), "invoice");
      const url = origin + "/?view=actions&module=invoice&focusOperation=";
      for (const key of ["", "missing", "amend&focusOperation=finalize"]) {
        await page.goto(url + key);
        await main.getByText(/This operation is unavailable/).waitFor();
        assert.equal(await main.locator("li[data-operation]:focus-within").count(), 0);
      }
      await page.goto(url + "stageOptions");
      await page.waitForFunction(
        () => document.activeElement?.getAttribute("aria-label") === "Edit module action stageOptions",
      );
      await view(320, "dark", true);
      const trigger = b("Edit module action stageOptions", main);
      await trigger.scrollIntoViewIfNeeded();
      await check(main.locator("li[data-operation=stageOptions]"), "action-direct-narrow-" + runtime);
      await trigger.click();
      await page.locator("dialog[open]").waitFor();
      await page.keyboard.press("Escape");
      assert.deepEqual(await saved(), original);
    },
  );

  test(runtime + " empty business pages return to the right module or its first field", async (t) => {
    const { blank, moduleSpec } = await import("../../gui/web/design.mjs");
    const draft = { ...blank(), name: "dispatch", runtime, modules: [moduleSpec("ticket")] };
    const { page, visit, b, saved } = await designer(t, draft);
    await visit("actions");
    await b("Edit workflow").click();
    await page.locator(".domain-workflow").waitFor();
    assert.equal(new URL(page.url()).searchParams.get("module"), "ticket");
    await visit("formulas");
    await b("Edit fields").press("Enter");
    await page.waitForURL((u) => u.searchParams.get("module") === "ticket" && !u.searchParams.has("view"));
    await b("Add field", page.locator("main")).first().waitFor();
    assert.equal((await saved()).modules[0].fields.length, 0);
    await page.evaluate(() => {
      const data = JSON.parse(localStorage.getItem("kimepop.design.1"));
      data.modules = [];
      localStorage.setItem("kimepop.design.1", JSON.stringify(data));
    });
    await page.goto(new URL("/?view=permissions", page.url()).href);
    await b("Open fields").press("Enter");
    await page.waitForURL((u) => !u.searchParams.has("module") && u.searchParams.get("view") === "fields");
    assert.equal((await saved()).modules.length, 0);
  });
}

for (const runtime of ["go", "node"]) {
  test(
    runtime + " named query preview, filter removal and confirmed deletion preserve unrelated actions",
    { timeout: 120000 },
    async (t) => {
      const { page, visit, b, d, view, saved, check } = await invoiceControls(t, runtime);
      await visit("endpoints");
      const actions = async () => (await saved()).modules[0].behavior.customActions;
      const original = await actions();
      await b("Edit record query byCode").click();
      const edit = d("Edit record query");
      await b("Add filter", edit).click();
      await b("Remove filter field 2", edit).press("Enter");
      await b("Add response field", edit).click();
      await b("Remove response field 2", edit).click();
      await b("Review record query", edit).click();
      await b("Apply record query").click();
      await b("Inspect byCode endpoint").click();
      const preview = d("byCode endpoint");
      await view(320, "dark", true);
      await check(preview, runtime + "-query");
      assert.match(await preview.innerText(), /refCode/);
      assert.match(await preview.innerText(), /totalUnits/);
      await b("Close preview", preview).press("Enter");
      assert.deepEqual(await actions(), original);
      await b("Remove record query byCode").press("Enter");
      const confirm = d("Remove record query?");
      await check(confirm, runtime + "-remove-query");
      const summary = await confirm.innerText();
      assert.match(summary, /1 query/);
      assert.match(summary, /byCode/);
      await b("Cancel", confirm).click();
      assert.deepEqual(await actions(), original);
      await b("Remove record query byCode").click();
      await b("Remove record query", confirm).press("Enter");
      await b("Inspect byCode endpoint").waitFor({ state: "detached" });
      await page.reload();
      await b("Inspect finalize endpoint").waitFor();
      delete original.byCode;
      assert.deepEqual(await actions(), original);
    },
  );

  test(
    runtime + " assignments and module events expose only the reviewed values on their saved endpoints",
    { timeout: 120000 },
    async (t) => {
      const { page, visit, b, d, label, view, saved, check } = await invoiceControls(t, runtime);
      const { plan } = await import("../../gui/web/design.mjs");
      await visit("endpoints");
      await b("Business actions").click();
      await b("Edit action finalize").click();
      const edit = d("Edit action");
      await pick(page, edit, "Method", "POST");
      await pick(page, edit, "Value source 2", "Required input");
      await pick(page, edit, "Value source 2", "Fixed value");
      await pick(page, edit, "Fixed value 2", "False");
      await b("Remove assignment 3", edit).click();
      await label("Required permission", edit).fill("invoice:complete");
      await label("Event", edit).fill("INVOICE_COMPLETED");
      await label("Path segment", edit).fill("complete");
      assert.ok(
        await label("draft", edit).evaluate(
          (el) => el.closest(".domain-checks").clientHeight >= el.parentElement.offsetHeight,
        ),
        "Starting statuses remain visible below the action heading",
      );
      await label("draft", edit).uncheck();
      await label("draft", edit).check();
      // Changing the destination must also replace the valid starting states.
      await pick(page, edit, "Move to", "paid");
      assert.ok(await b("Move to · paid", edit).evaluate((el) => el === document.activeElement));
      assert.equal(await label("draft", edit).count(), 0);
      assert.ok(await label("ready", edit).isChecked());
      await view(320, "light", true);
      await check(edit, runtime + "-assignment");
      await b("Save action", edit).press("Enter");
      const review = d("Save action");
      await check(review, runtime + "-action");
      const summary = await review.innerText();
      assert.match(summary, /From ready → paid/);
      assert.deepEqual((await saved()).modules[0].behavior.customActions.finalize.to, ["ready"]);
      assert.match(summary, /checked ← false/i);
      assert.match(summary, /checkedAt/);
      assert.match(summary, /invoice:complete/);
      await b("Apply action", review).click();
      await view(768, "dark");
      await b("Edit module action requestReview").click();
      const event = d("Edit collection event");
      await label("Event", event).fill("REVIEW_QUEUED");
      await label("Required permission", event).fill("invoice:queue");
      await b("Review event", event).click();
      await b("Apply event").click();
      await page.reload();
      await b("Edit module action requestReview").waitFor();
      const design = await saved();
      const { finalize, requestReview } = design.modules[0].behavior.customActions;
      assert.deepEqual(finalize.from, ["ready"]);
      assert.deepEqual(finalize.to, ["paid"]);
      assert.deepEqual(finalize.set, { memo: "input.note", checked: false });
      assert.equal(finalize.method, "POST");
      assert.equal(finalize.path, "complete");
      assert.equal(finalize.permission, "invoice:complete");
      assert.equal(finalize.event, "INVOICE_COMPLETED");
      assert.equal(requestReview.permission, "invoice:queue");
      assert.equal(requestReview.event, "REVIEW_QUEUED");
      assert.equal(plan(design).runtime, runtime);
      await visit("endpoints");
      await view(320, "dark", true);
      await b("Inspect finalize endpoint").click();
      const endpoint = d("finalize endpoint");
      await check(endpoint, runtime + "-inspect-action");
      const text = await endpoint.innerText();
      assert.match(text, /invoice:complete/);
      assert.match(text, /INVOICE_COMPLETED/);
      assert.doesNotMatch(text, /checkedAt/);
      await b("Business actions", endpoint).press("Enter");
      await b("Edit action finalize").waitFor();
    },
  );
}

for (const runtime of ["go", "node"])
  test(
    runtime + " scheduled grants and field protection distinguish preview from saved access",
    { timeout: 120000 },
    async (t) => {
      const { sample } = require("../fixtures/workflow-service.cjs");
      const seed = await sample(runtime);
      const { plan, field } = await import("../../gui/web/design.mjs");
      seed.modules[0].fields.push(field("memo", "string"), field("district", "string"));
      const { page, visit, b, d, label, view, saved, check } = await designer(t, seed);
      await visit("permissions");
      await b("Add access rule").click();
      const edit = d("Add access rule");
      for (const [k, v] of [
        ["Rule name", "review"],
        ["Required role", "reviewer"],
        ["Effective from", "2025-01-01T00:00:00Z"],
        ["Effective until", "2027-01-01T00:00:00Z"],
      ])
        await label(k, edit).fill(v);
      await label("Find, list and lookup", edit).check();
      await label("Update", edit).check();
      await b("Review rule", edit).click();
      await b("Apply rule").click();
      await b("Restrict field").click();
      const restrict = d("Restrict field");
      await pick(page, restrict, "Field", "memo");
      await pick(page, restrict, "Without read permission", "Omit field");
      await label("Field read permission", restrict).fill("claim:viewMemo");
      await label("Field write permission", restrict).fill("claim:editMemo");
      await view(768, "light");
      await check(restrict, runtime + "-field-access");
      await b("Review field access", restrict).click();
      await b("Apply field access").click();
      await page.reload();
      await view(320, "dark", true);
      await b("Preview access").click();
      const preview = d("Preview access");
      const time = label("Test time in UTC", preview);
      const result = preview.getByRole("status");
      await label("Synthetic grants", preview).fill("role:reviewer");
      await pick(page, preview, "Operation", "Update");
      async function decision(value, expected) {
        await time.fill(value);
        assert.equal(await result.textContent(), "");
        const checkAccess = b("Check access", preview);
        await checkAccess.press("Enter");
        assert.equal(await result.textContent(), expected);
        const visible = await result.evaluate((el) => {
          const body = el.closest(".body").getBoundingClientRect();
          const box = el.getBoundingClientRect();
          return box.top >= Math.max(0, body.top) - 1 && box.bottom <= Math.min(innerHeight, body.bottom) + 1;
        });
        assert.ok(visible, "the preview decision must be visible above the footer without scrolling");
        assert.ok(await checkAccess.evaluate((el) => document.activeElement === el));
      }
      await decision("2026-05-01", "Enter the test time in UTC.");
      await decision("2024-12-31T23:59:59Z", "Deny · No matching rule");
      await decision("2025-01-01T00:00:00Z", "Allow · review");
      await decision("2027-01-01T00:00:00Z", "Deny · No matching rule");
      require("../../scripts/acceptance/control-receipt.cjs").confirm("access-preview-reset");
      await check(preview, runtime + "-preview-scope");
      await view(1440, "light");
      await decision("2025-01-01T00:00:00Z", "Allow · review");
      await check(preview, runtime + "-preview-wide");
      await view(768, "light");
      await page.emulateMedia({ forcedColors: "active", reducedMotion: "reduce" });
      await time.press(fullTab);
      const creator = label("Created this record", preview);
      assert.ok(
        await creator.evaluate((el) => {
          const cell = el.closest(".box");
          const style = getComputedStyle(cell);
          const width = parseFloat(style.outlineWidth);
          return document.activeElement === el && width >= 2 && parseFloat(style.outlineOffset) <= -width;
        }),
        "the focused checkbox needs a visible outline inside the clipped group",
      );
      await decision("2024-12-31T23:59:59Z", "Deny · No matching rule");
      await check(preview, runtime + "-preview-contrast");
      await b("Done", preview).press("Enter");
      await preview.waitFor({ state: "hidden" });
      assert.ok(await b("Preview access").evaluate((el) => el === document.activeElement));
      const next = await saved();
      assert.deepEqual(next.modules[0].behavior.contextPolicy.fields, {
        memo: { read: "claim:viewMemo", write: "claim:editMemo" },
      });
      assert.ok(!JSON.stringify(next).includes("role:reviewer"));
      assert.equal(plan(next).runtime, runtime);
    },
  );

test("Go record access changes keep the creator boundary explicit", { timeout: 120000 }, async (t) => {
  const { blank, moduleSpec, field, plan } = await import("../../gui/web/design.mjs");
  const m = moduleSpec("lease");
  m.fields = [field("district", "string", true)];
  m.behavior = { actions: ["list", "find", "create"] };
  const { page, visit, b, d, saved, view, check } = await designer(t, {
    ...blank(),
    name: "rental",
    modules: [m],
  });
  await visit("permissions");
  await b("Edit record access").click();
  const edit = d("Edit record access");
  await pick(page, edit, "Record access policy", "Shared register");
  assert.match(await edit.innerText(), /Records without a creator stay inaccessible/);
  await b("Review access", edit).click();
  await b("Apply access").click();
  await page.reload();
  await b("Edit record access").click();
  await pick(page, edit, "Record access policy", "Creator only");
  await view(320, "light", true);
  await check(edit, "creator-boundary");
  await b("Review access", edit).press("Enter");
  await b("Apply access").press("Enter");
  await page.reload();
  await b("Edit record access").waitFor();
  const next = await saved();
  assert.equal(next.modules[0].behavior.recordScope, "creator");
  assert.equal(plan(next).runtime, "go");
});
