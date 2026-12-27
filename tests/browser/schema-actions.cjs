const test = require("node:test");
const assert = require("node:assert/strict");
const { editor } = require("./fixture-editor.cjs");
const { assertFieldLabel } = require("../fixtures/inspector-label.cjs");

async function setup(t, runtime, initialize) {
  const helpers = await import("../../gui/web/design.mjs");
  const design = helpers.starter();
  Object.assign(design, { runtime, database: "sqlite", nodeDatabase: "sqlite" });
  initialize?.(design, helpers);
  const ctx = await editor(t, design, { prefix: "canvas-" + runtime });
  const { page, main, open } = ctx;
  const b = (name, scope = page) => scope.getByRole("button", { name, exact: true });
  const pick = async (label, name, scope = page) => {
    const trigger = scope.getByRole("button", { name: new RegExp("^" + label + " · ") });
    await trigger.press("Enter");
    await page.getByRole("option", { name, exact: true }).press("Enter");
  };
  const module = async (name) =>
    page.evaluate(
      (name) => JSON.parse(localStorage.getItem("kimepop.design.1")).modules.find((m) => m.name === name),
      name,
    );
  const panel = main.locator(".schema-panel");
  const inline = main.locator(".schema-inline");
  const modal = page.getByRole("dialog").last();
  const field = async (m, f) => (await module(m)).fields.find((v) => v.name === f);
  const settings = (path) => b("Configure " + path).press("Enter");
  await open("schema");
  await b("Add field to product").waitFor();
  return { ...ctx, b, pick, panel, inline, modal, module, field, settings };
}

for (const runtime of ["go", "node"]) {
  test(runtime + " schema applies only the remaining conditions and validator after removal", async (t) => {
    const { page, b, pick, modal, field, settings, snapshot, narrow } = await setup(t, runtime, (d) => {
      d.modules[1].fields.find((f) => f.name === "visible").required = true;
    });
    await settings("category.code");
    await pick("Validator", "Uppercase code", modal);
    const disclosure = modal.locator(".field-conditions summary");
    await disclosure.press("Enter");
    const add = b("Add condition", modal);
    await add.click();
    await pick("Rule 1", "Visible when", modal);
    await pick("Field 1", "visible", modal);
    await pick("Value 1", "True", modal);
    await add.click();
    await b("Apply settings", modal).click();
    const error = modal.getByRole("alert", { includeHidden: true });
    await error.filter({ hasText: /choose a field/i }).waitFor();
    assert.equal(await b("Field 2 · Choose field", modal).getAttribute("aria-invalid"), "true");
    await pick("Validator", "Lowercase slug", modal);
    assert.match(
      await error.textContent(),
      /choose a field/i,
      "Changing an unrelated validator must leave the outstanding condition warning visible",
    );
    await pick("Validator", "Uppercase code", modal);
    await narrow();
    await b("Remove condition 2", modal).press("Enter");
    await snapshot("condition");
    assert.equal(await error.textContent(), "", "Removing an invalid condition clears the error");
    assert.equal(await modal.locator('[aria-invalid="true"]').count(), 0);
    assert.equal(
      await b("Rule 1 · Visible when", modal).evaluate((el) => document.activeElement === el),
      true,
    );
    assert.equal(
      await modal.getByText("Include code in responses only when visible is True.", { exact: true }).count(),
      1,
    );
    await b("Apply settings", modal).press("Enter");
    await page.reload();
    await b("Edit category.code").waitFor();
    const saved = await field("category", "code");
    assert.equal(saved.options.pattern, "^[A-Z0-9_-]+$");
    assert.deepEqual(saved.options.visibleWhen, { visible: true });
    assert.equal(saved.options.requiredWhen, undefined);
    await settings("category.code");
    await b("Remove condition 1", modal).click();
    assert.ok(await b("Add condition", modal).evaluate((node) => node === document.activeElement));
    await b("Apply settings", modal).click();
    assert.deepEqual((await field("category", "code")).options, { pattern: saved.options.pattern });
    await b("Undo").press("Enter");
    assert.deepEqual((await field("category", "code")).options, saved.options);
  });

  test(
    runtime + " relationship retargeting protects the chosen statuses and rejects an unavailable value",
    async (t) => {
      const { page, b, pick, modal, field, settings, snapshot } = await setup(t, runtime, (d, { field }) => {
        d.modules[1].statuses = ["open", "closed"];
        d.modules[2].statuses = ["open", "active"];
        d.modules[0].fields.push({
          ...field("partner", "ref"),
          arg: "category",
          options: { status: ["closed"] },
        });
      });
      await settings("product.partner");
      await pick("Allowed statuses", "open", modal);
      const requirements = b("Link requirements", modal);
      await requirements.click();
      await page.keyboard.press("Escape");
      await b("Keep editing").press("Enter");
      await pick("Related module", "supplier", modal);
      await b("Apply settings", modal).press("Enter");
      const error = modal.getByRole("alert", { includeHidden: true });
      await error.filter({ hasText: /unavailable statuses include closed/i }).waitFor();
      assert.equal((await field("product", "partner")).arg, "category");
      assert.equal(await requirements.getAttribute("aria-expanded"), "true");
      await page.setViewportSize({ width: 768, height: 812 });
      await page.emulateMedia({ colorScheme: "dark" });
      await snapshot("invalid-status");
      await b("Remove allowed status closed", modal).press("Enter");
      assert.equal(await error.textContent(), "");
      await pick("Allowed statuses", "active", modal);
      await b("Apply settings", modal).click();
      await page.reload();
      await b("Edit product.partner").waitFor();
      const saved = await field("product", "partner");
      assert.equal(saved.arg, "supplier");
      assert.deepEqual(saved.options.status, ["open", "active"]);
      await settings("product.partner");
      await b("Remove allowed status active", modal).press("Enter");
      await b("Link requirements", modal).press("Enter");
      await page.keyboard.press("Escape");
      await b("Discard changes").press("Enter");
      assert.deepEqual(await field("product", "partner"), saved);
    },
  );

  test(
    runtime +
      " first field, decimal and enum edits, related choices and downward order persist on the canvas",
    async (t) => {
      const { page, inline, b, pick, field, module, snapshot } = await setup(
        t,
        runtime,
        (d, { moduleSpec }) => d.modules.push(moduleSpec("shipment")),
      );
      const name = inline.getByLabel("Field name", { exact: true });
      await b("Add first field").press("Enter");
      await name.fill("cost");
      await pick("Type for shipment", "decimal", inline);
      await inline.getByLabel("Precision", { exact: true }).fill("4");
      await inline.getByLabel("Scale", { exact: true }).fill("5");
      assert.equal(await b("Done", inline).isDisabled(), true);
      await inline.getByLabel("Precision", { exact: true }).fill("12");
      await inline.getByLabel("Scale", { exact: true }).fill("2");
      assert.equal(await inline.getByRole("alert", { includeHidden: true }).textContent(), "");
      await b("Done", inline).press("Enter");
      assert.equal((await field("shipment", "cost")).arg, "12,2");
      await b("Add field to shipment").click();
      await name.fill("zone");
      await pick("Type for shipment", "enum", inline);
      await inline.getByLabel("Enum values", { exact: true }).fill("coast, lake, upland");
      await b("Done", inline).click();
      assert.equal((await field("shipment", "zone")).arg, "coast,lake,upland");
      await b("Add field to shipment").click();
      await name.fill("source");
      await pick("Type for shipment", "polymorphicRef", inline);
      for (const owner of ["category", "supplier", "product"]) {
        const input = inline.getByRole("checkbox", { name: owner, exact: true });
        if ((await input.isChecked()) !== (owner !== "product")) await input.press("Space");
      }
      await snapshot("related");
      await b("Done", inline).press("Enter");
      assert.deepEqual((await field("shipment", "source")).arg.split(",").sort(), ["category", "supplier"]);
      await b("Edit shipment.cost").click();
      await b("Move shipment.cost down").press("Enter");
      await b("Done", inline).press("Enter");
      const names = async () => (await module("shipment")).fields.map((f) => f.name);
      const changed = ["zone", "cost", "source"];
      assert.deepEqual(await names(), changed);
      await b("Undo").press("Enter");
      assert.deepEqual(await names(), ["cost", "zone", "source"]);
      await b("Redo").click();
      await page.reload();
      await b("Edit shipment.cost").waitFor();
      assert.deepEqual(await names(), changed);
    },
  );
}

for (const runtime of ["go", "node"]) {
  test(
    runtime + " the first link target and both service choices stay scoped through validation and switching",
    async (t) => {
      const { page, panel, b, pick, module, modal, snapshot, narrow } = await setup(
        t,
        runtime,
        (d, { moduleSpec, field }) => {
          for (const name of ["depot", "region", "channel"])
            d.modules.push({
              ...moduleSpec(name),
              service: "fulfilment",
              fields: [field("title", "string", true)],
            });
          d.modules.push({
            ...moduleSpec("auditor"),
            service: "reporting",
            fields: [field("title", "string", true)],
          });
        },
      );
      await b("Add module", panel).click();
      await modal.getByLabel("Module name", { exact: true }).fill("assignment");
      await b("Standard", modal).press("ArrowRight");
      assert.equal(await b("Link module", modal).getAttribute("aria-pressed"), "true");
      await pick("Service", "reporting", modal);
      await b("Create module", modal).press("Enter");
      await modal
        .getByRole("alert")
        .filter({ hasText: /same service/ })
        .waitFor();
      await pick("Service", "fulfilment", modal);
      assert.equal(await modal.locator('[role="alert"]').textContent(), "");
      await b("First module · depot", modal).click();
      assert.equal(await page.getByRole("option", { name: "product", exact: true }).count(), 0);
      await page.getByRole("option", { name: "region", exact: true }).press("Enter");
      assert.equal(await b("Second module · depot", modal).count(), 1);
      await pick("Second module", "channel", modal);
      await pick("Service", "inventory-api", modal);
      await pick("Service", "fulfilment", modal);
      assert.equal(await b("First module · region", modal).count(), 1);
      assert.equal(await b("Second module · channel", modal).count(), 1);
      await narrow();
      await b("Module type · Link module", modal).waitFor();
      await snapshot("link");
      const geometry = await modal.evaluate((d) => {
        const bounds = (el) => el.getBoundingClientRect();
        const height = (selector) => Array.from(d.querySelectorAll(selector), (el) => bounds(el).height);
        const fixture = bounds(d);
        return {
          visible:
            bounds(d.querySelector("header")).top >= fixture.top &&
            bounds(d.querySelector("footer")).bottom <= fixture.bottom + 1,
          modes: height(".views button").filter(Boolean),
          actions: height("footer button"),
          clipped: [...d.querySelectorAll("button,input")]
            .filter(
              (e) =>
                e.clientWidth && (e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1),
            )
            .map((e) => e.getAttribute("aria-label") || e.innerText),
        };
      });
      assert.deepEqual(geometry.clipped, [], "The service, module names and review controls must fit");
      assert.equal(geometry.actions[0], geometry.actions[1], "Create and Cancel should be equally tall");
      assert.equal(geometry.modes.length, 1, "One visible module type picker");
      assert.ok(geometry.visible, "The field list scrolls between the title and the action row");
      await b("Create module", modal).press("Enter");
      await page.reload();
      await b("Open assignment fields").waitFor();
      const saved = await module("assignment");
      assert.equal(saved.service, "fulfilment");
      assert.deepEqual(
        saved.fields.map((f) => f.arg),
        ["region", "channel"],
      );
      for (const f of saved.fields) {
        assert.equal(f.required, true);
        assert.equal(f.options.updatable, false);
        assert.equal(f.options.authorizeLink, true);
        assert.equal(f.options.onArchive, "restrict");
      }
      assert.deepEqual(saved.behavior.indexes, [
        { fields: { region: 1, channel: 1 }, options: { unique: true } },
      ]);
    },
  );

  test(runtime + " keyboard trace aligns both endpoints and confirms only the reviewed target", async (t) => {
    const { page, pick, b, field, snapshot, modal } = await setup(t, runtime, (d, { field }) => {
      d.modules[0].fields.push({ ...field("categoryId", "ref"), arg: "category" });
      d.modules.push({ ...d.modules[1], service: "private", name: "internalTag" });
    });
    const first = await field("product", "categoryId");
    await pick("Trace relationship", "product.categoryId → category");
    const pickPorts = async () => {
      await pick("Tail", "Bottom");
      await pick("Arrowhead", "Top");
      await page.getByRole("slider", { name: "Arrowhead position" }).press("ArrowRight");
      await page.getByRole("slider", { name: "Tail position" }).press("ArrowLeft");
    };
    await pickPorts();
    const positions = async () => {
      assert.equal(await b("Tail · Bottom").count(), 1);
      assert.equal(await b("Arrowhead · Top").count(), 1);
      for (const [title, value] of [
        ["Tail", "45"],
        ["Arrowhead", "55"],
      ]) {
        assert.equal(await page.getByRole("slider", { name: title + " position" }).inputValue(), value);
      }
      await page.waitForFunction(
        () => {
          const route = document.querySelector(".connections g.selected path[data-link]");
          const a = document.querySelector('article[aria-label="product"]')?.getBoundingClientRect();
          const z = document.querySelector('article[aria-label="category"]')?.getBoundingClientRect();
          if (!a || !z || !route) return false;
          const start = route.getPointAtLength(0).matrixTransform(route.getScreenCTM());
          const end = route.getPointAtLength(route.getTotalLength()).matrixTransform(route.getScreenCTM());
          return (
            Math.abs(start.y - a.bottom) < 2 &&
            Math.abs(start.x - a.left - 0.45 * a.width) < 2 &&
            Math.abs(end.y - z.top) < 2 &&
            Math.abs(end.x - z.left - 0.55 * z.width) < 2
          );
        },
        null,
        { timeout: 3000 },
      );
    };
    await snapshot("ports");
    await positions();
    await page.reload();
    await b("Arrowhead · Top").waitFor();
    await positions();
    await b("Change endpoint").press("Enter");
    assert.equal(await page.getByRole("option", { name: /internalTag/ }).count(), 0);
    await page.getByRole("option", { name: "Arrowhead · supplier", exact: true }).press("Enter");
    assert.match(
      await modal.innerText(),
      /product.categoryId → category becomes product.categoryId → supplier/,
    );
    await b("Cancel", modal).press("Enter");
    assert.deepEqual(await field("product", "categoryId"), first);
    assert.equal(
      await b("Change endpoint").count(),
      1,
      "A cancelled change must not retain the proposed endpoint",
    );
    assert.ok(await b("Change endpoint").evaluate((button) => button === document.activeElement));
    await b("Change endpoint").press("Enter");
    assert.equal(await page.getByRole("option", { selected: true }).count(), 0);
    assert.equal(await page.getByRole("option", { name: "Change endpoint" }).count(), 0);
    await page.getByRole("option", { name: "Arrowhead · supplier", exact: true }).press("Enter");
    const ref = modal.getByLabel("Reference name", { exact: true });
    await ref.fill("name");
    await b("Change endpoint", modal).click();
    await modal
      .getByRole("alert")
      .filter({ hasText: /duplicate/i })
      .waitFor();
    assert.deepEqual(await field("product", "categoryId"), first);
    await ref.fill("supplierId");
    await b("Change endpoint", modal).press("Enter");
    assert.equal((await field("product", "supplierId")).arg, "supplier");
    assert.equal(await field("product", "categoryId"), undefined);
    await b("Undo").press("Enter");
    assert.deepEqual(await field("product", "categoryId"), first);
    await b("Redo").press("Enter");
    await page.reload();
    await b("Edit product.supplierId").waitFor();
    assert.equal((await field("product", "supplierId")).arg, "supplier");
  });
}

for (const runtime of process.env.KIMEPOP_GUI_TEST_GO ? ["go", "node"] : ["node"]) {
  test(
    runtime +
      " schema in an older shell keeps read-only inspection, revisions and connection routes available",
    async (t) => {
      const { page, main, project, initial, visit, current, snapshot, narrow } =
        await require("./fixture-editor.cjs").sourceEditor(t, runtime, {
          fields: "label:string!,weight:integer,trackingNumber:string",
        });
      let missing = 0,
        writes = 0;
      // Older local hosts reject assets outside their release's static allowlist.
      // Only the inspector assets are unavailable. Every project operation reaches the real host.
      if (runtime === "go") await page.route("**/inspector.css", (r) => r.fulfill({ status: 404, body: "" }));
      await page.route("**/inspector.js", (r) => {
        missing++;
        return r.fulfill({ status: 404, body: "" });
      });
      page.on("request", (r) => {
        if (["/apply", "/fields/apply", "/fields/commit"].includes(new URL(r.url()).pathname)) writes++;
      });
      const b = (name, scope = page) => scope.getByRole("button", { name, exact: true });
      const currentDialog = page.locator("dialog[open]").last();
      const start = async () => {
        await visit("schema&module=shipment");
        await b("Edit shipment.label").waitFor();
      };
      const inspect = async (target = "shipment.label") => {
        const search = main.getByLabel("Search schema", { exact: true });
        await search.fill(target);
        await search.press("Enter");
        await b("Inspect selection").press("Enter");
        await currentDialog.locator(".inspect-content").waitFor();
        assert.ok((await currentDialog.innerText()).includes(target));
      };
      await start();
      assert.ok(missing > 0);
      await inspect("shipment");
      await b("Definition", currentDialog).press("End");
      assert.equal(await b("Changes", currentDialog).getAttribute("aria-pressed"), "true");
      const saved = (await currentDialog.locator(".inspect-content").innerText()).split("\nDraft\n")[0];
      assert.match(saved, /"name": "shipment"/, "Module review needs the entire saved module before editing");
      await page.keyboard.press("Escape");
      await inspect();
      for (const [label, expected] of [
        ["References", /No matching/],
        ["Indexes and API", /shipment/],
        ["CLI declaration", /shipment\.label[\s\S]*label:string![\s\S]*generate/],
        ["Changes", /Saved source/],
        ["Definition", /"name": "label"/],
      ]) {
        await b(label, currentDialog).press("Enter");
        assert.match(await currentDialog.locator(".inspect-content").innerText(), expected);
      }
      await b("Open fields", currentDialog).click();
      assert.equal(await main.getByLabel("Field name 1", { exact: true }).inputValue(), "label");
      await start();
      await inspect();
      await b("Configure connection", currentDialog).click();
      await page.waitForURL((u) => u.searchParams.get("view") === "connections");
      await main.getByText("Database connections", { exact: true }).first().waitFor();
      await start();
      await inspect();
      const plan = page.waitForResponse((r) => r.url().endsWith("/fields/revision"), { timeout: 30000 });
      await b("Prepare offline revision", currentDialog).press("Enter");
      const response = await plan;
      assert.equal(response.status(), 200);
      assert.equal(response.request().postDataJSON().fileOnly, true);
      assert.equal((await response.json()).kind, "source");
      await page.keyboard.press("Escape");
      await currentDialog.waitFor({ state: "hidden" });
      await inspect();
      await b("Edit settings", currentDialog).click();
      await currentDialog.getByLabel("Description", { exact: true }).fill("Public shipment label");
      await b("Apply settings", currentDialog).click();
      await inspect();
      await b("Changes", currentDialog).click();
      assert.match(
        await currentDialog.locator(".inspect-content").innerText(),
        /Draft[\s\S]*Public shipment label/,
      );
      await narrow();
      await snapshot("older");
      await assertFieldLabel(currentDialog.locator(".schema-identity strong"), "shipment", "label");
      const fit = await currentDialog.evaluate((d) => {
        const sample = d.querySelector(".inspect-content");
        return {
          first: sample.getBoundingClientRect().top < window.innerHeight - 52,
          duplicate: /fielddesk\s*\/\s*fielddesk/.test(d.innerText),
        };
      });
      assert.deepEqual(
        fit,
        { first: true, duplicate: false },
        "Show the selected field and comparison on the first screen without repeating its owner",
      );
      await b("Inspect · Changes", currentDialog).press("Enter");
      await page.keyboard.press("Escape");
      assert.ok(await b("Inspect · Changes", currentDialog).evaluate((el) => el === document.activeElement));
      await b("Inspect · Changes", currentDialog).press("Enter");
      await page.getByRole("option", { name: "Definition", exact: true }).press("Enter");
      assert.match(await currentDialog.locator(".inspect-content").innerText(), /Public shipment label/);
      await b("Inspect · Definition", currentDialog).press("Enter");
      await page.getByRole("option", { name: "Changes", exact: true }).press("Enter");
      assert.equal(await currentDialog.evaluate((d) => d.scrollWidth <= d.clientWidth + 1), true);
      await b("Review files and SQL", currentDialog).press("Enter");
      await b("Apply changes", currentDialog).waitFor({ timeout: 60000 });
      assert.match(await currentDialog.locator(".files").innerText(), /shipment\.spec\./);
      await b("Cancel", currentDialog).click();
      assert.equal(current().get("view"), "schema");
      await inspect("shipment.trackingNumber");
      await snapshot("older-long");
      await assertFieldLabel(currentDialog.locator(".schema-identity strong"), "shipment", "trackingNumber");
      await page.keyboard.press("Escape");
      await page.setViewportSize({ width: 1440, height: 952 });
      await page.evaluate(() => (document.documentElement.style.fontSize = "100%"));
      await inspect("shipment");
      await b("Changes", currentDialog).press("Enter");
      const [before, after] = (await currentDialog.locator(".inspect-content").innerText()).split(
        "\nDraft\n",
      );
      assert.match(before, /"name": "shipment"/);
      assert.doesNotMatch(before, /Public shipment label/);
      assert.match(after, /Public shipment label/);
      assert.equal(project.read().revision, initial.revision);
      assert.equal(writes, 0);
    },
  );
}

for (const runtime of process.env.KIMEPOP_GUI_TEST_GO ? ["node", "go"] : ["node"]) {
  test(
    runtime + " inspect CLI shows the selected existing field separately from safe regeneration",
    async (t) => {
      const { page, initial, project, visit, snapshot } = await require("./fixture-editor.cjs").sourceEditor(
        t,
        runtime,
      );
      // Capture the clipboard boundary without replacing the developer's clipboard.
      await page.addInitScript(() => {
        const outputs = [];
        Object.defineProperty(window, "savedExcerpts", { value: outputs });
        Object.defineProperty(navigator, "clipboard", {
          value: { writeText: async (content) => outputs.push(content) },
        });
      });
      await visit("schema&module=shipment");
      const b = (name, scope = page) => scope.getByRole("button", { name, exact: true });
      const select = async (term) => {
        const search = page.getByLabel("Search schema", { exact: true });
        await search.fill(term);
        await search.press("Enter");
        await b("Inspect selection").click();
        const dialog = page.getByRole("dialog", { name: "Inspect selection" });
        await b("CLI declaration", dialog).click();
        await snapshot(term === "shipment" ? "module" : "field");
        return dialog;
      };
      const dialog = await select("shipment.label");
      assert.match(
        await dialog.innerText(),
        /label:string!/,
        "An existing selection needs its own field declaration",
      );
      assert.doesNotMatch(await dialog.innerText(), /weight:integer/);
      const commands = runtime === "go" ? "kimepop-go generate" : "kimepop generate";
      assert.equal(await dialog.locator('pre[aria-label="CLI preview"]').textContent(), commands);
      assert.equal(await b("Copy CLI preview", dialog).count(), 1);
      await b("Copy CLI preview", dialog).click();
      await b("Copy field declaration", dialog).press("Enter");
      assert.deepEqual(await page.evaluate(() => window.savedExcerpts), [commands, "label:string!"]);
      await page.keyboard.press("Escape");
      await select("shipment");
      assert.equal(
        await dialog.locator('pre[aria-label="Module fields"]').textContent(),
        "label:string!,weight:integer",
      );
      await b("Copy module fields", dialog).click();
      assert.deepEqual(await page.evaluate(() => window.savedExcerpts), [
        commands,
        "label:string!",
        "label:string!,weight:integer",
      ]);
      assert.equal(project.read().revision, initial.revision);
    },
  );
}
