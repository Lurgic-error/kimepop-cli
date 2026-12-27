const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { browserType, fullTab } = require("./fixture-engine.cjs");
const btn = (root, name) => root.getByRole("button", { name, exact: true });
const shot = async (page, name) => {
  if (process.env.KP_EVIDENCE)
    await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "navigate-" + name + ".png") });
};
async function start(t, query, origin) {
  if (!origin) {
    const host = await require("../../gui/server")({ port: "0", chooseFolder: null });
    t.after(() => host.close());
    origin = "http://127.0.0.1:" + host.address().port;
  }
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const errors = [];
  const page = await browser.newPage({ viewport: { width: 1440, height: 940 }, reducedMotion: "reduce" });
  page.on("pageerror", (e) => errors.push(e.name));
  t.after(() => assert.deepEqual(errors, []));
  page.setDefaultTimeout(5500);
  await page.goto(origin + "/" + query);
  await page.locator("#editor h1").waitFor();
  return { page, editor: page.locator("#editor"), origin };
}

test("Schema and field editor keep the chosen module through reload and reject conflicting resource links", async (t) => {
  const { page, editor, origin } = await start(t, "?module=supplier");
  await btn(page.locator("#rail"), "Project schema").click();
  await btn(editor, "Fields").click();
  const heading = editor.getByRole("heading", { level: 1 });
  assert.equal((await heading.innerText()).trim(), "supplier");
  await page.reload();
  await heading.waitFor();
  assert.equal((await heading.innerText()).trim(), "supplier");
  for (const q of [
    "module=product&owner=identity",
    "view=fields&parent=product",
    "view=schema&module=product&owner=other",
  ]) {
    await page.goto(origin + "/?" + q);
    await heading.waitFor();
    assert.equal(await editor.getByRole("alert").count(), 1, q);
    assert.equal(await editor.locator("input:visible").count(), 0, q);
    await btn(editor, "Back to overview").click();
    await btn(editor, "View schema").waitFor();
  }
});

for (const view of ["fields", "schema", "service"]) {
  test("Project settings return to the exact service from " + view, async (t) => {
    const { page, editor, origin } = await start(t, "?view=overview");
    const { blank, moduleSpec, field, plan } = await import("../../gui/web/design.mjs");
    const { architectureFor } = await import("../../gui/web/project-model.mjs");
    const draft = { ...blank(), name: "orders" };
    draft.serviceProfiles = [{ name: "billing", runtime: "node", database: "sqlite" }];
    for (const owner of ["orders", "billing"]) {
      const invoice = moduleSpec("invoice");
      if (owner !== draft.name) invoice.service = owner;
      invoice.fields = [field(owner === "billing" ? "payer" : "recipient")];
      draft.modules.push(invoice);
    }
    draft.architecture = architectureFor(draft);
    plan(draft);
    const member = draft.architecture.services.find((s) => s.name === "billing").id;
    const query = view === "service" ? "owner=billing" : "module=invoice&memberId=" + member;
    await page.evaluate((d) => localStorage.setItem("kimepop.design.1", JSON.stringify(d)), draft);
    await page.goto(origin + "/?view=" + view + "&" + query);
    const rail = page.locator("#rail");
    await btn(rail, "Project settings").press("Enter");
    const apply = btn(editor, "Apply changes");
    await apply.waitFor();
    if (view === "schema") {
      await page.reload();
      await apply.waitFor();
    }
    if (view === "schema" || view === "service") {
      const width = view === "schema" ? 320 : 768;
      await page.setViewportSize({ width, height: 720 });
      await page.emulateMedia({ colorScheme: "dark" });
      if (width === 320) await page.evaluate(() => document.documentElement.style.fontSize = "200%");
    }
    await btn(editor, "Database · PostgreSQL").click();
    await page.getByRole("option", { name: "MySQL", exact: true }).click();
    assert.ok(await editor.evaluate((node) => node.scrollWidth <= node.clientWidth + 1));
    await shot(page, "settings-form-" + view);
    await apply.click();
    await shot(page, "settings-" + view);
    const params = new URL(page.url()).searchParams;
    assert.equal(params.get("view") || "fields", view);
    if (view === "service") {
      assert.equal(params.get("owner"), "billing");
    } else {
      assert.equal(params.get("module"), "invoice");
      assert.equal(params.get("memberId"), member);
    }
    await page.reload();
    await editor.getByRole("heading", { level: 1 }).waitFor();
    if (view === "schema") {
      await btn(editor, "Editor view · Schema").click();
      await page.getByRole("option", { name: "Fields", exact: true }).click();
    }
    if (view === "service") {
      await btn(editor, "View module invoice").click();
      await btn(editor, "Edit fields").click();
    }
    await btn(editor, "Add field").waitFor();
    assert.equal(new URL(page.url()).searchParams.get("memberId"), member);
    assert.equal(await editor.locator("tbody input").first().inputValue(), "payer");
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")));
    assert.equal(saved.database, "mysql");
    assert.deepEqual(saved.serviceProfiles, draft.serviceProfiles);
    assert.equal(saved.modules[0].fields[0].name, "recipient");
  });
}

const savedDesign = (page) => page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")));

async function primarySettings(t, draft, name) {
  const { page, editor, origin } = await start(t, "?view=overview");
  const { plan } = await import("../../gui/web/design.mjs");
  plan(draft);
  const member = draft.architecture.services[0].id;
  await page.evaluate((d) => localStorage.setItem("kimepop.design.1", JSON.stringify(d)), draft);
  await page.goto(origin + "/?module=" + draft.modules[0].name + "&memberId=" + member);
  await btn(editor, "Add field").waitFor();
  await btn(page.locator("#rail"), "Project settings").click();
  await editor.getByLabel("Project name", { exact: true }).fill(name);
  return { page, editor, member, apply: btn(editor, "Apply changes") };
}

test("Project settings rename preserves the primary service and its selected field identities", async (t) => {
  const { blank, moduleSpec, field, plan } = await import("../../gui/web/design.mjs");
  const { architectureFor } = await import("../../gui/web/project-model.mjs");
  const draft = { ...blank(), name: "orders", modules: [
    { ...moduleSpec("invoice"), fields: [field("recipient")] },
    { ...moduleSpec("invoice"), service: "billing", fields: [field("payer")] },
  ] };
  const graph = architectureFor(draft);
  draft.architecture = graph;
  Object.assign(graph.services[0], { x: 653, y: 251, owner: "Orders team", unit: "order-server" });
  const { page, editor, member, apply } = await primarySettings(t, draft, "purchases");
  await apply.press("Enter");
  await shot(page, "settings-rename");
  const saved = await savedDesign(page);
  assert.equal(saved.name, "purchases");
  assert.equal(saved.architecture.services[0].id, member);
  assert.deepEqual(saved.architecture.services[0], { ...graph.services[0], name: "purchases", label: "purchases" });
  assert.deepEqual(saved.architecture.services[1], graph.services[1]);
  assert.deepEqual(saved.architecture.resources[0], { ...graph.resources[0], service: "purchases" });
  assert.deepEqual(saved.architecture.resources[1], graph.resources[1]);
  assert.deepEqual(saved.architecture.project, { ...graph.project, name: "purchases" });
  plan(saved);
  await page.reload();
  await btn(editor, "Add field").waitFor();
  assert.equal(new URL(page.url()).searchParams.get("memberId"), member);
  assert.equal(await editor.locator("tbody input").first().inputValue(), "recipient");
});

test("Project settings rename reviews versioned delivery changes and preserves a cancelled edit", async (t) => {
  const { pilot } = await import("../../examples/regulatory/design.mjs");
  const { plan } = await import("../../gui/web/design.mjs");
  const draft = pilot();
  const graph = draft.architecture;
  graph.services[0].label = "Intake";
  const first = graph.integrations[0];
  // Keep the dependent delivery first so the result cannot depend on order.
  graph.integrations.unshift({
    ...first, id: "receipt-follow-up", source: first.target, sourceModule: "receipt",
    target: "alerts", afterDelivery: first.id + "@1", topic: "receipt.created",
  });
  graph.requirements.push({
    id: "intake-v1", service: draft.name, module: draft.modules[0].name,
    operation: "create", workflow: "", rule: "", test: "", owner: "Review team", criteria: "Record a draft",
  });
  const { page, editor, apply } = await primarySettings(t, draft, "intake");
  const review = page.getByRole("dialog", { name: "Review service rename" });
  const original = await savedDesign(page);
  await apply.click();
  await shot(page, "settings-contracts");
  assert.equal(await review.count(), 1);
  assert.equal(await review.locator("footer button").evaluateAll(
    (buttons) => new Set(buttons.map(b => b.getBoundingClientRect().height)).size), 1);
  assert.ok(await review.locator("dl > div").evaluateAll(rows => rows.every(row => {
    const [term, value] = Array.from(row.children, el => el.getBoundingClientRect());
    return Math.abs(term.y + term.height / 2 - value.y - value.height / 2) <= 1;
  })));
  for (const link of graph.integrations) assert.ok((await review.innerText()).includes(link.id));
  await page.keyboard.press("Escape");
  await review.waitFor({ state: "hidden" });
  assert.equal(await apply.evaluate(node => document.activeElement === node), true);
  assert.deepEqual(await savedDesign(page), original);
  assert.equal(await editor.locator("#pf-name").inputValue(), "intake");
  await apply.click();
  await btn(review, "Cancel").press("Enter");
  assert.deepEqual(await savedDesign(page), original);
  await page.setViewportSize({ width: 768, height: 620 });
  await page.emulateMedia({ forcedColors: "active" });
  await apply.press("Enter");
  await btn(review, "Close").click();
  await review.waitFor({ state: "hidden" });
  assert.deepEqual(await savedDesign(page), original);
  await page.setViewportSize({ width: 320, height: 700 });
  await page.emulateMedia({ colorScheme: "dark", forcedColors: "none" });
  await page.evaluate(() => document.documentElement.style.fontSize = "200%");
  await apply.click();
  await shot(page, "settings-contracts-narrow");
  assert.ok(await review.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  assert.equal(await review.evaluate((el) => el.scrollTop), 0);
  assert.ok(await review.locator("p").evaluate((p) => {
    const top = p.getBoundingClientRect().top;
    return top >= 0 && top < innerHeight;
  }));
  for (const control of ["Cancel", "Rename service"]) {
    assert.ok(await btn(review, control).evaluate((el) => {
      const box = el.getBoundingClientRect();
      return box.top >= 0 && box.bottom <= innerHeight;
    }));
  }
  const scrolling = review.getByRole("region", { name: "Contract changes" });
  await scrolling.press("End");
  await page.waitForFunction(() => document.querySelector("dialog[open] .rename-preview")?.scrollTop > 0);
  await shot(page, "settings-contracts-scrolled");
  await btn(review, "Rename service").click();
  await btn(editor, "Add field").waitFor();
  await page.reload();
  await btn(editor, "Add field").waitFor();
  const saved = await savedDesign(page);
  assert.equal(saved.name, "intake");
  assert.equal(saved.architecture.requirements[0].service, saved.name);
  assert.deepEqual(saved.architecture.project, graph.project);
  assert.deepEqual(saved.architecture.services[0], { ...graph.services[0], name: saved.name, unit: saved.name });
  const [dependent, ...links] = graph.integrations;
  assert.deepEqual(saved.architecture.integrations, [
    { ...dependent, afterDelivery: first.id + "@2", version: 2 },
    ...links.map((l) => ({ ...l, source: saved.name, version: l.version + 1 })),
  ]);
  plan(saved);
});

test("Project settings rename never reassigns reviewed files to a different contract version", async (t) => {
  const { pilot } = await import("../../examples/regulatory/design.mjs");
  const draft = pilot();
  const link = draft.architecture.integrations[0];
  draft.architecture.requirements.push({
    id: "reviewed-access", service: link.target, module: link.targetModule, operation: "create",
    workflow: "", rule: "", test: "", owner: "Review team", criteria: "Store access receipts",
    implementation: {
      kind: "integration", dependency: "integration:" + link.id + "@1",
      files: [{ path: "internal/integration/receive.go", sha256: "a".repeat(64) }],
    },
  });
  const { page, editor, apply } = await primarySettings(t, draft, "intake");
  const original = await savedDesign(page);
  await apply.click();
  await shot(page, "settings-binding");
  assert.match(await editor.getByRole("alert").innerText(), /reviewed-access/);
  assert.deepEqual(await savedDesign(page), original);
  assert.equal(await editor.locator("#pf-name").inputValue(), "intake");
  await editor.locator("#pf-name").fill(draft.name);
  assert.equal(await editor.getByRole("alert").count(), 0);
  await apply.click();
  await btn(editor, "Add field").waitFor();
  assert.deepEqual((await savedDesign(page)).architecture, original.architecture);
});

test("Opening a saved design clears old module and service links and refuses incompatible identity placements", async (t) => {
  const { page, editor } = await start(t, "?view=service&owner=inventory-api");
  const draft = await page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")));
  const open = (data) =>
    page
      .locator("#upload")
      .setInputFiles({
        name: "next.kimepop.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(data)),
      });
  await open({ ...draft, name: "shipping" });
  await btn(page.getByRole("dialog"), "Open design").click();
  assert.equal(new URL(page.url()).searchParams.has("owner"), false);
  await page.reload();
  await btn(editor, "Add field").first().waitFor();
  await open({ ...draft, name: "identity", iam: "standalone" });
  await page.getByRole("dialog", { name: "Cannot open design" }).waitFor();
  assert.match(await page.getByRole("dialog").innerText(), /reserves the name identity/);
  await page.keyboard.press("Escape");
  assert.equal(
    await page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")).name),
    "shipping",
  );
  await btn(page.locator("#rail"), "Overview").click();
  assert.equal(await editor.locator("h1").innerText(), "shipping");
});

test(
  "Choosing a real folder never discards work until the developer agrees, including a late chooser result",
  { timeout: 85000 },
  async (t) => {
    const { origin } = await require("../workspace-fixture.cjs")(t, "node");
    const { page, editor } = await start(t, "?view=new-project", origin);
    const field = editor.getByLabel("Project name", { exact: true });
    await field.fill("alpha");
    const folder = async () => {
      await btn(page, /^Switch project · .+/).click();
      await btn(page.locator(".project-picker"), "Open project").click();
      await btn(page.getByRole("dialog"), "Choose folder…").click();
    };
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    let arrived;
    const delayed = new Promise((resolve) => {
      arrived = resolve;
    });
    await page.route(
      "**/choose",
      async (route) => {
        const response = await route.fetch();
        arrived();
        await gate;
        await route.fulfill({ response });
      },
      { times: 1 },
    );
    await folder();
    await delayed;
    const received = page.waitForResponse((r) => r.url() === origin + "/choose");
    try {
      await page.keyboard.press("Escape");
    } finally {
      release();
    }
    await received;
    await field.fill("bravo");
    assert.equal(await page.getByRole("dialog").count(), 0);
    await folder();
    await btn(page, "Keep editing").click();
    assert.equal(await field.inputValue(), "bravo");
    await field.fill("charlie");
    await folder();
    await btn(page, "Discard changes").click();
    await page.locator("body.service-workspace").waitFor();
    await editor.locator("h1").waitFor();
    assert.ok(new URL(page.url()).hash.startsWith("#project="));
    assert.equal((await editor.getByRole("button", { name: /catalog/ }).count()) > 0, true);
  },
);

test("A long project list uses one scroller and keeps the focused name and actions in reach at high text zoom", async (t) => {
  const { page } = await start(t, "?view=overview");
  const switcher = btn(page, /^Switch project · .+/),
    menu = page.locator(".project-picker");
  await page.evaluate(() => {
    const sample = JSON.parse(localStorage.getItem("kimepop.design.1"));
    for (let i = 1; i <= 11; i++)
      localStorage.setItem(
        "kimepop.service." + crypto.randomUUID(),
        JSON.stringify({ ...sample, name: "a-very-long-title-for-a-project-to-view-in-the-picker-" + i }),
      );
  });
  const inBounds = async (selector) =>
    page.locator(selector).evaluate((el) => {
      const { width, height, left, right, top, bottom } = el.getBoundingClientRect();
      const menu = document.querySelector(".project-picker");
      const bounds = menu.getBoundingClientRect();
      const visible = { left: bounds.left, top: bounds.top, right: bounds.right, bottom: bounds.bottom };
      let scrollers = 0;
      for (let n = el.parentElement; n && n !== document.body; n = n.parentElement) {
        if (
          n.scrollHeight > n.clientHeight + 1 &&
          ["auto", "scroll"].includes(getComputedStyle(n).overflowY)
        ) {
          scrollers++;
          const rect = n.getBoundingClientRect();
          visible.top = Math.max(rect.top, visible.top);
          visible.bottom = Math.min(rect.bottom, visible.bottom);
        }
      }
      return {
        scrollers,
        fit:
          width > 0 &&
          height > 0 &&
          left >= visible.left - 1 &&
          right <= visible.right + 1 &&
          top >= visible.top - 1 &&
          bottom <= visible.bottom + 1,
        excess: menu.scrollWidth - menu.clientWidth,
      };
    });
  for (const [width, height, scale, theme] of [
    [320, 480, 2, "dark"],
    [768, 700, 1, "light"],
    [1440, 940, 1, "dark"],
  ]) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: theme });
    await page.evaluate((f) => (document.documentElement.style.fontSize = f * 100 + "%"), scale);
    await switcher.focus();
    await page.keyboard.press("ArrowDown");
    await menu.getByLabel("Search projects").waitFor();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("End");
    await page.waitForFunction(
      () => document.activeElement === document.querySelector('.project-picker [role="option"]:last-child'),
    );
    await shot(page, "list-" + width);
    assert.deepEqual(await inBounds(".project-picker :focus"), { scrollers: 1, fit: true, excess: 0 });
    await page.keyboard.press("Home");
    assert.equal(await menu.locator(":focus").getAttribute("aria-selected"), "true");
    for (const name of ["All projects", "New project", "Open project"]) {
      await page.keyboard.press(fullTab);
      await page.waitForFunction((n) => document.activeElement.getAttribute("aria-label") === n, name);
      assert.equal((await inBounds(".project-picker :focus")).fit, true, name);
    }
    await page.keyboard.press("Escape");
    assert.equal(
      await switcher.evaluate(
        (x) => document.activeElement === x && x.getAttribute("aria-expanded") === "false",
      ),
      true,
    );
    await switcher.click();
    await menu.getByLabel("Search projects").fill("no matching name");
    await menu.getByText("No matching projects.").waitFor();
    await page.keyboard.press("Escape");
    const trigger = btn(page, "Project navigation");
    if (await trigger.isVisible()) {
      await trigger.click();
      const nav = page.getByRole("dialog", { name: "Project builder" });
      await btn(nav, "Guide").scrollIntoViewIfNeeded();
      await shot(page, "navigation-" + width);
      assert.equal(await nav.evaluate((x) => x.scrollWidth <= x.clientWidth + 1), true);
      await page.keyboard.press("Escape");
      assert.equal(await trigger.evaluate((x) => document.activeElement === x), true);
    }
  }
});

test("Back to the default field editor restores the initial module and forward restores the next one", async (t) => {
  const { page, editor } = await start(t, "?view=fields");
  const title = () => editor.locator("h1").innerText();
  assert.equal(await title(), "product");
  await btn(page.locator("#rail"), "supplier").click();
  assert.equal(await title(), "supplier");
  await page.goBack();
  assert.equal(await title(), "product");
  assert.equal(await btn(page.locator("#rail"), "product").getAttribute("aria-current"), "page");
  await page.goForward();
  assert.equal(await title(), "supplier");
});
test("An incompatible saved identity layout keeps a working project directory and offers a repair", async (t) => {
  const { page, editor } = await start(t, "?view=overview");
  await page.evaluate(() => {
    const key = "kimepop.design.1";
    localStorage.setItem(
      key,
      JSON.stringify({ ...JSON.parse(localStorage.getItem(key)), name: "identity", iam: "standalone" }),
    );
  });
  await page.reload();
  const warning = editor.getByRole("alert").first();
  await warning.waitFor();
  assert.match(await warning.innerText(), /reserves the name identity/);
  await btn(editor, "All projects").click();
  await editor.getByRole("heading", { name: "Available projects" }).waitFor();
  await page.goBack();
  await btn(editor, "Edit project settings").click();
  const name = editor.getByLabel("Project name");
  assert.equal(await name.inputValue(), "identity");
  await name.fill("storefront");
  await btn(editor, "Apply changes").click();
  await editor.getByRole("heading", { name: "storefront", level: 1 }).waitFor();
  await page.reload();
  await btn(editor, "View service identity").waitFor();
});

test("The field editor's compact table rules never hide headings or move cells in neighboring tables", async (t) => {
  const { page } = await start(t, "?module=product");
  for (const width of [320, 580, 768, 1440]) {
    await page.setViewportSize({ width, height: 710 });
    const results = await page.evaluate(() => {
      const item = document.querySelector('table[aria-label="Module fields"]');
      const probe = document.createElement("table");
      probe.innerHTML =
        "<thead><tr><th scope='col'>Status</th><th scope='col'>Date</th></tr></thead><tbody><tr><td>Active</td><td>—</td></tr></tbody>";
      item.after(probe);
      const style = (node) => getComputedStyle(node);
      const result = {
        head: style(probe.tHead).clipPath,
        row: style(probe.tBodies[0].rows[0]).display,
        last: style(probe.tBodies[0].rows[0].lastChild).gridColumnStart,
        field: style(item.tBodies[0].rows[0]).display,
      };
      probe.remove();
      return result;
    });
    assert.deepEqual(results, {
      head: "none",
      row: "table-row",
      last: "auto",
      field: width <= 620 ? "grid" : "table-row",
    });
  }
});

test("Project settings block incompatible storage changes for inherited services and preserve independent profiles", async (t) => {
  const { page, editor, origin } = await start(t, "?view=overview");
  const key = "kimepop.design.1";
  const draft = await page.evaluate((k) => JSON.parse(localStorage.getItem(k)), key);
  const supplier = draft.modules.find((m) => m.name === "supplier");
  supplier.service = "shipping";
  supplier.fields[0].type = "encrypted";
  for (const independent of [false, true]) {
    if (independent) draft.serviceProfiles = [{ name: "shipping", runtime: "go", database: "sqlite" }];
    await page.evaluate(({ key, draft }) => localStorage.setItem(key, JSON.stringify(draft)), { key, draft });
    await page.goto(origin + "/?view=project-settings");
    await btn(editor, "Database · PostgreSQL").click();
    await page.getByRole("option", { name: "SQL Server", exact: true }).click();
    await btn(editor, "Apply changes").click();
    const saved = await page.evaluate((k) => JSON.parse(localStorage.getItem(k)), key);
    if (!independent) {
      assert.equal(saved.database, "postgres");
      assert.match(await editor.innerText(), /encrypted/i);
      await btn(editor, "Database · SQL Server").waitFor();
      await btn(editor, "Cancel").click();
      await btn(page, "Discard changes").click();
    } else {
      await btn(editor, "View schema").waitFor();
      assert.equal(saved.database, "sqlserver");
      assert.deepEqual(saved.serviceProfiles, draft.serviceProfiles);
    }
  }
});

test("Details and configuration keep a large module in scope and restore the chosen tool", async (t) => {
  const { page, editor, origin } = await start(t, "?view=module&module=product");
  await page.evaluate(() => {
    const key = "kimepop.design.1";
    const d = JSON.parse(localStorage.getItem(key));
    const fields = d.modules[0].fields;
    while (fields.length < 64) fields.push({ ...fields[0], name: "item" + fields.length });
    localStorage.setItem(key, JSON.stringify(d));
  });
  await page.reload();
  await btn(editor, "Edit field item63").waitFor();
  assert.equal(await editor.locator(".symbol").count(), 64);
  for (const [type, glyph] of [
    ["string", "Aa"],
    ["number", "#"],
    ["integer", "Z"],
    ["text", "¶"],
  ])
    assert.equal(
      await editor
        .locator(".symbol." + type)
        .first()
        .evaluate((el) => getComputedStyle(el, "::before").content.slice(1, -1)),
      glyph,
    );
  const group = editor.getByRole("group", { name: "Module view" });
  const configure = btn(group, "Configure"),
    details = btn(group, "Details");
  assert.equal(await details.getAttribute("aria-pressed"), "true");
  assert.ok(await configure.evaluate((el) => el.getBoundingClientRect().bottom <= window.innerHeight));
  await details.press("ArrowRight");
  assert.equal(await configure.getAttribute("aria-pressed"), "true");
  assert.ok(await configure.evaluate((x) => document.activeElement === x));
  const url = new URL(page.url());
  assert.equal(url.searchParams.get("view"), "module-config");
  assert.equal(url.searchParams.get("module"), "product");
  await shot(page, "module-config");
  await page.reload();
  for (const [name, id] of [
    ["Field settings", "field-rules"],
    ["Numbering", "numbering"],
    ["Workflows", "workflow"],
    ["Indexes", "indexes"],
    ["Computed fields", "formulas"],
    ["Business actions", "actions"],
    ["API endpoints", "endpoints"],
    ["Module permissions", "permissions"],
  ]) {
    const tool = btn(editor, name);
    await tool.click();
    const target = new URL(page.url()).searchParams;
    assert.equal(target.get("view"), id);
    assert.equal(target.get("module"), "product");
    await page.waitForFunction(
      () =>
        document.querySelector("#module")?.innerText.trim() &&
        !document.querySelector("#module")?.innerText.includes("Opening "),
    );
    assert.doesNotMatch(
      await editor.innerText(),
      /could not|unavailable|ambiguous module|unknown page/i,
      name,
    );
    await page.goBack();
    await tool.and(page.locator(":focus")).waitFor();
  }
  await configure.press("Home");
  await btn(editor, "Edit field sku").click();
  await btn(editor, "Configure module").click();
  await btn(editor, "Module permissions").waitFor();
  assert.equal(new URL(page.url()).searchParams.get("module"), "product");
  for (const q of [
    "",
    "&module=",
    "&module=product&module=product",
    "&module=product&owner=inventory-api",
    "&module=missing",
  ]) {
    await page.goto(origin + "/?view=module-config" + q);
    await editor.getByRole("alert").first().waitFor();
    assert.equal(await btn(editor, "Module permissions").count(), 0);
  }
});

test("Every field type has a legible icon and an accessible type in module details", async (t) => {
  const { page, editor } = await start(t, "?view=module&module=product");
  await page.evaluate(async () => {
    const { field, types } = await import("/design.mjs");
    const k = "kimepop.design.1";
    const d = JSON.parse(localStorage.getItem(k));
    d.modules[0].fields = types.map((type) => ({
      ...field("example" + type, type),
      ...(type === "object" ? { properties: [] } : {}),
    }));
    localStorage.setItem(k, JSON.stringify(d));
  });
  for (const [width, text, theme] of [
    [1440, 200, "light"],
    [768, 100, "dark"],
    [320, 200, "dark"],
  ]) {
    await page.setViewportSize({ width, height: 680 });
    await page.emulateMedia({ colorScheme: theme });
    await page.reload();
    await editor.locator(".symbol.country").waitFor({ state: "attached" });
    await page.evaluate((p) => (document.documentElement.style.fontSize = p + "%"), text);
    const result = await editor.locator(".symbol").evaluateAll((symbols) => ({
      count: symbols.length,
      broken: symbols.flatMap((node) => {
        const icon = node.querySelector("path");
        const type = node.classList[1];
        return !node.clientWidth ||
          node.scrollWidth > node.clientWidth + 1 ||
          node.scrollHeight > node.clientHeight + 1 ||
          ((!node.dataset.glyph || getComputedStyle(node, "::before").content === "none") &&
            (!icon || !icon.getAttribute("d") || icon.getAttribute("d") === "undefined")) ||
          node.closest("button").scrollWidth > node.closest("button").clientWidth + 1
          ? [type]
          : [];
      }),
    }));
    assert.deepEqual(
      result,
      { count: 42, broken: [] },
      "field symbols at " + width + "px " + JSON.stringify(result),
    );
    const country = btn(editor, "Edit field examplecountry");
    await country.scrollIntoViewIfNeeded();
    assert.match(await country.ariaSnapshot(), /country/);
    assert.match(
      await country.evaluate(
        (e) => document.getElementById(e.getAttribute("aria-describedby"))?.innerText || "",
      ),
      /^country/,
    );
    await shot(page, "field-types-" + width);
  }
});

test("Guide offers real starting points without losing a draft, focus or the current project", async (t) => {
  const { page, editor } = await start(t, "?view=overview");
  const guide = btn(page.locator("#rail"), "Guide");
  const drawer = page.getByRole("dialog", { name: "Project builder guide" });
  const frame = () =>
    drawer.evaluate((d) => [
      d.offsetHeight === window.innerHeight,
      Math.abs(d.getBoundingClientRect().right - window.innerWidth) < 1,
      d.scrollWidth <= d.clientWidth + 1,
    ]);
  await guide.press("Enter");
  assert.deepEqual(await frame(), [true, true, true]);
  await shot(page, "guide");
  await page.keyboard.press("Escape");
  assert.ok(await guide.evaluate((el) => document.activeElement === el));
  await guide.click();
  await btn(drawer, "New project").click();
  const name = editor.getByLabel("Project name");
  await name.fill("learning-api");
  await guide.click();
  await btn(drawer, "Schema designer").click();
  await btn(page, "Keep editing").click();
  assert.equal(await name.inputValue(), "learning-api");
  await guide.click();
  await btn(drawer, "Set up IAM").click();
  await btn(page, "Discard changes").click();
  await btn(editor, "Embedded").waitFor();
  assert.equal(new URL(page.url()).searchParams.get("view"), "services");
  await page.setViewportSize({ width: 320, height: 480 });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  const nav = btn(page, "Project navigation");
  await nav.click();
  await btn(page.getByRole("dialog"), "Guide").click();
  await drawer.waitFor();
  assert.deepEqual(await frame(), [true, true, true]);
  await btn(drawer, "Service examples").scrollIntoViewIfNeeded();
  await shot(page, "guide-small");
  await page.keyboard.press("Escape");
  assert.ok(await nav.evaluate((el) => document.activeElement === el));
  await nav.click();
  await btn(page.getByRole("dialog"), "Guide").click();
  await btn(drawer, "Add module").click();
  await editor.getByLabel("Module name", { exact: true }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get("view"), "create-module");
});

test("Guide gives commands for the selected service and workflow at each width", async (t) => {
  const { page } = await start(t, "?view=fields&module=product");
  const guide = btn(page.locator("#rail"), "Guide");
  const drawer = page.getByRole("dialog", { name: "Project builder guide" });
  const toggle = drawer.locator("summary").filter({ hasText: "Inspect a generated service" });
  for (const [width, cli] of [
    [1440, "kimepop-go"],
    [768, "kimepop"],
    [320, "kimepop"],
  ]) {
    if (width === 768) await btn(page, "Node.js").click();
    await page.setViewportSize({ width, height: width === 320 ? 480 : 860 });
    await page.emulateMedia({
      colorScheme: width === 1440 ? "light" : "dark",
      forcedColors: width === 768 ? "active" : "none",
    });
    if (width === 320) await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
    const nav = btn(page, "Project navigation");
    const compact = await nav.isVisible();
    if (compact) {
      await nav.click();
      await btn(page.getByRole("dialog"), "Guide").click();
    } else await guide.press("Enter");
    await toggle.waitFor();
    if (width === 768) await toggle.click();
    else await toggle.press("Enter");
    const codes = drawer.locator("details[open] code");
    await codes.last().scrollIntoViewIfNeeded();
    const actual = await codes.allTextContents();
    await shot(page, "inspection-" + width);
    assert.deepEqual(
      actual,
      ["inspect", "validate", "graph --dot", "routes", "permissions matrix", "permissions explain --help", "workflow show product"].map(
        (command) => cli + " " + command,
      ),
    );
    const hint = drawer.locator("details[open] .key-help > div").filter({ hasText: "permissions explain" });
    assert.match(await hint.innerText(), /synthetic actor and record facts/i);
    assert.match(await hint.innerText(), /live access/i);
    await hint.scrollIntoViewIfNeeded();
    await shot(page, "inspection-permissions-" + width);
    const overflow = await drawer.evaluate((d) => {
      const box = d.getBoundingClientRect();
      return [d, ...d.querySelectorAll("details[open], details[open] *")].filter(el => {
        // Firefox reports a zero clientWidth for inline code. Measure every
        // wrapped fragment and check scroll limits on the enclosing blocks.
        if (el.clientWidth && el.scrollWidth > el.clientWidth + 1) return true;
        return [...el.getClientRects()].some(r => r.left < box.left - 1 || r.right > box.right + 1);
      }).map(el => el.tagName);
    });
    assert.deepEqual(overflow, [], "Elements outside the guide at " + width + "px");
    await page.keyboard.press("Escape");
    assert.ok(await (compact ? nav : guide).evaluate((el) => document.activeElement === el));
  }
});

test("Guide follows a long independently configured service name without borrowing the main runtime", async (t) => {
  const { page, origin } = await start(t, "?view=overview");
  const owner = "shipping" + "x".repeat(48);
  await page.evaluate((name) => {
    const key = "kimepop.design.1";
    const draft = JSON.parse(localStorage.getItem(key));
    draft.modules.find((m) => m.name === "supplier").service = name;
    draft.serviceProfiles = [{ name, runtime: "node", database: "sqlite" }];
    localStorage.setItem(key, JSON.stringify(draft));
  }, owner);
  await page.setViewportSize({ width: 320, height: 512 });
  await page.goto(origin + "/?view=fields&module=supplier");
  await page.locator("#editor h1").waitFor();
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await btn(page, "Project navigation").click();
  await btn(page.getByRole("dialog"), "Guide").click();
  const dialog = page.getByRole("dialog", { name: "Project builder guide" });
  await dialog.locator("summary").filter({ hasText: "Inspect a generated service" }).click();
  const details = dialog.locator("details[open]");
  assert.equal(await details.locator("strong").innerText(), owner);
  assert.equal(await details.locator("code").first().innerText(), "kimepop inspect");
  assert.deepEqual(await details.locator("code").allTextContents(), [
    "kimepop inspect", "kimepop validate", "kimepop graph --dot", "kimepop routes",
    "kimepop permissions matrix", "kimepop permissions explain --help",
  ]);
  await details.locator("strong").scrollIntoViewIfNeeded();
  await shot(page, "inspection-owner");
  assert.ok(await details.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
});

test("Search connects common first-run tasks to the matching tool or project page", async (t) => {
  const { page, editor } = await start(t, "?view=overview");
  for (const [text, view] of [
    ["create administrator", "users"],
    ["start server", "server"],
    ["see records", "records"],
    ["create module", "create-module"],
    ["new service", "create-service"],
    ["API docs", "docs"],
    ["project configuration", "project-settings"],
    ["configuration product", "module-config"],
  ]) {
    await page.keyboard.press("Control+k");
    const input = page.getByLabel("Search tools");
    await input.fill(text);
    await input.press("Enter");
    assert.equal(new URL(page.url()).searchParams.get("view"), view, text);
    await editor.locator("h1").first().waitFor();
  }
});

test(
  "Guide points a workspace to its members and an opened service to first administrator setup",
  { timeout: 95000 },
  async (t) => {
    const { request, read, pick, origin } = await require("../workspace-fixture.cjs")(
      t,
      "node",
      "standalone",
    );
    const { page, editor } = await start(t, "?view=workspace#project=" + (await pick()), origin);
    const guide = btn(page.locator("#rail"), "Guide");
    const drawer = page.getByRole("dialog", { name: "Project builder guide" });
    await guide.click();
    await btn(drawer, "Find service").click();
    await page.waitForFunction(() => document.activeElement.getAttribute("aria-label") === "Find services");
    const { session } = await request("/service", { name: "identity", revision: (await read()).revision });
    await page.goto(origin + "/?view=overview#project=" + session);
    await guide.click();
    await shot(page, "guide-folder");
    await btn(drawer, "Set up project").click();
    await editor.getByRole("heading", { level: 1, name: "Set up project" }).waitFor();
    assert.equal(new URL(page.url()).searchParams.get("view"), "setup");
    assert.ok(new URL(page.url()).hash === "#project=" + session);
    await page.keyboard.press("Control+k");
    await page.getByLabel("Search tools").fill("first administrator");
    await page.keyboard.press("Enter");
    assert.equal(new URL(page.url()).searchParams.get("view"), "setup");
    assert.equal((await read()).services.length, 3);
  },
);
