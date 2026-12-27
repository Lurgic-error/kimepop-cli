const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const gui = require("../../gui/server");
const shot = async (page, name) => {
  if (process.env.KP_EVIDENCE)
    await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "shell-" + name + ".png") });
};
const btn = (root, name) => root.getByRole("button", { name, exact: true });
const route = (page) => new URL(page.url()).searchParams;
async function start(t, query = "") {
  const host = await gui({ port: "0", chooseFolder: null });
  t.after(() => host.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 940 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(5500);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.name));
  t.after(() => assert.deepEqual(errors, []));
  const base = "http://127.0.0.1:" + host.address().port + "/";
  await page.goto(base + query);
  await page.locator("#editor h1").waitFor();
  return { page, base, rail: page.locator("#rail"), editor: page.locator("#editor") };
}

test("Only main scrolls, even with many modules, high text zoom and a short viewport", async (t) => {
  const { page, base, rail, editor } = await start(t, "?module=product");
  await page.evaluate(() => {
    const key = "kimepop.design.1";
    const d = JSON.parse(localStorage.getItem(key));
    while (d.modules.length < 24)
      d.modules.push({ ...d.modules[0], name: "inventory_item_" + d.modules.length });
    for (let i = 1; i < 24; i++) d.modules[0].fields.push({ ...d.modules[0].fields[0], name: "field_" + i });
    localStorage.setItem(key, JSON.stringify(d));
  });
  const issues = [];
  for (const [width, height, zoom, theme] of [
    [1440, 940, 1, "light"],
    [1024, 700, 1, "dark"],
    [920, 488, 1, "light"],
    [768, 740, 1, "dark"],
    [320, 480, 2, "dark"],
    [320, 680, 2, "forced"],
  ]) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({
      colorScheme: theme === "dark" ? "dark" : "light",
      forcedColors: theme === "forced" ? "active" : "none",
    });
    await page.goto(base + "?module=product");
    await page.locator("#module tbody").first().waitFor();
    await page.evaluate((scale) => (document.documentElement.style.fontSize = scale * 100 + "%"), zoom);
    const s = await page.evaluate(async () => {
      const tick = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      await tick();
      const doc = document.documentElement,
        main = document.querySelector("#editor"),
        top = document.querySelector("#top"),
        side = document.querySelector("#rail");
      const rect = (el) =>
        Array.from(["x", "y", "width", "height"], (k) => Math.round(el.getBoundingClientRect()[k]));
      const initial = [rect(top), rect(side)];
      main.scrollTop = 520;
      side.scrollTop = 500;
      window.scrollTo(200, 400);
      await tick();
      return {
        initial,
        after: [rect(top), rect(side)],
        document: [scrollX, scrollY, doc.scrollWidth - innerWidth, doc.scrollHeight - innerHeight],
        rail: [side.scrollLeft, side.scrollTop],
        over: side.offsetWidth
          ? Math.max(side.scrollHeight - side.clientHeight, side.scrollWidth - side.clientWidth)
          : 0,
        main: main.scrollTop,
        excess: main.scrollWidth - main.clientWidth,
        height: main.clientHeight,
      };
    });
    await shot(page, width + "-" + theme);
    if (
      s.main < 300 ||
      s.height < height / 2 ||
      s.excess > 1 ||
      s.over > 1 ||
      s.rail.some(Boolean) ||
      s.document.some((n) => Math.abs(n) > 1) ||
      JSON.stringify(s.initial) !== JSON.stringify(s.after)
    )
      issues.push({ width, height, theme, ...s });
    if (!(await rail.isVisible())) assert.ok(await btn(page, "Project navigation").isVisible());
    await editor.focus();
    await page.keyboard.press("End");
    await page.waitForTimeout(240);
    if (!(await editor.evaluate((m) => m.scrollTop + m.clientHeight >= m.scrollHeight - 2)))
      issues.push({ width, height, keyboard: "End" });
  }
  assert.deepEqual(issues, []);
});

test("First visit leads to a project overview with navigable services, modules and a return path", async (t) => {
  const { page, base, editor, rail } = await start(t);
  await shot(page, "overview");
  assert.equal(route(page).get("view"), "overview");
  assert.equal(await editor.locator("h1").first().innerText(), "inventory-api");
  await btn(rail, "Services").click();
  await btn(editor, "View service inventory-api").click();
  assert.equal(route(page).get("owner"), "inventory-api");
  await btn(editor, "View module product").click();
  assert.equal(route(page).get("module"), "product");
  assert.equal(route(page).get("view"), "module");
  await btn(editor, "Edit fields").click();
  assert.equal(await page.getByLabel("Field name 1", { exact: true }).inputValue(), "name");
  await page.goBack();
  await btn(editor, "Edit fields").waitFor();
  await page.goBack();
  await btn(editor, "View module product").waitFor();
  await btn(rail, "Modules").click();
  const filter = editor.getByRole("textbox", { name: "Search modules" });
  await filter.fill("sup");
  assert.equal(await editor.getByRole("button", { name: /^View module / }).count(), 1);
  await btn(editor, "View module supplier").click();
  await page.goBack();
  await filter.waitFor();
  assert.equal(await filter.inputValue(), "sup");
  await btn(editor, "View module supplier").and(page.locator(":focus")).waitFor();
  for (const q of [
    "view=module",
    "view=module&module=absent",
    "view=module&module=product&module=supplier",
    "view=service&owner=absent",
    "view=service&owner=inventory-api&owner=inventory-api",
  ]) {
    await page.goto(base + "?" + q);
    await editor.getByRole("alert").first().waitFor();
    assert.equal(await btn(editor, "Edit fields").count(), 0);
  }
});

test("New projects are separate, switchable browser drafts. Settings and form navigation keep the intended project", async (t) => {
  const { page, rail, editor } = await start(t);
  const original = () => page.evaluate(() => localStorage.getItem("kimepop.design.1"));
  const before = await original();
  const next = btn(editor, "Continue");
  const picker = async (name, option) => {
    await editor.getByRole("button", { name: new RegExp("^" + name + " · ") }).click();
    await page.getByRole("option", { name: option, exact: true }).click();
  };
  const name = editor.getByRole("textbox", { name: "Project name", exact: true });
  await btn(page, "New project").click();
  assert.equal(route(page).get("view"), "new-project");
  await name.fill("3 bad");
  await next.click();
  await editor.getByRole("alert").first().waitFor();
  await name.fill("dispatch-api");
  await btn(editor, "Node.js").click();
  await picker("Database", "MySQL");
  await shot(page, "project-details");
  await next.click();
  await btn(editor, "Standalone").click();
  await picker("IAM runtime", "Go");
  await picker("IAM database", "PostgreSQL");
  await shot(page, "project-identity");
  assert.ok(
    await editor.locator(".pf-identity").evaluate((e) => e.clientHeight < 84),
    "Identity control should be one compact row",
  );
  await btn(editor, "Back").click();
  assert.equal(await name.inputValue(), "dispatch-api");
  await page.goBack();
  await btn(page, "Keep editing").click();
  assert.equal(route(page).get("view"), "new-project");
  await next.click();
  await next.click();
  await editor.getByText("PostgreSQL", { exact: true }).waitFor();
  await shot(page, "project-review");
  await btn(editor, "Create project").click();
  await editor.getByRole("heading", { name: "dispatch-api", exact: true }).waitFor();
  const id = route(page).get("service");
  assert.match(id, /^[a-f0-9-]{36}$/);
  const current = () => page.evaluate((id) => JSON.parse(localStorage.getItem("kimepop.service." + id)), id);
  assert.equal((await current()).name, "dispatch-api");
  assert.equal((await current()).iam, "standalone");
  assert.equal((await current()).iamRuntime, "go");
  assert.equal((await current()).iamDatabase, "postgres");
  assert.equal((await current()).nodeDatabase, "mysql");
  assert.equal(await original(), before);
  const sw = btn(page, /^Switch project · .+/);
  await sw.press("Enter");
  const list = page.getByRole("listbox", { name: "Projects" });
  assert.equal(await list.getByRole("option").count(), 2);
  await shot(page, "picker");
  await page.keyboard.press("Escape");
  assert.ok(await sw.evaluate((b) => b === document.activeElement));
  await btn(rail, "Project settings").click();
  await name.fill("dispatch-admin");
  await sw.click();
  await list.getByRole("option", { name: /^inventory-api ·/ }).click();
  await btn(page, "Keep editing").click();
  assert.equal(await name.inputValue(), "dispatch-admin");
  assert.equal(route(page).get("service"), id);
  await btn(editor, "Apply changes").click();
  await editor.getByRole("heading", { name: "dispatch-admin", exact: true }).waitFor();
  assert.equal((await current()).name, "dispatch-admin");
  await sw.click();
  await list.getByRole("option", { name: /^inventory-api ·/ }).click();
  await editor.getByRole("heading", { name: "inventory-api", exact: true }).waitFor();
  assert.equal(route(page).get("service"), null);
  assert.equal(await original(), before);
  await sw.click();
  await btn(page, "All projects").click();
  await shot(page, "projects");
  await editor.getByRole("textbox", { name: "Search projects" }).fill("dispatch");
  await editor.getByRole("button", { name: /^dispatch-admin ·/ }).click();
  await editor.getByRole("heading", { name: "dispatch-admin", exact: true }).waitFor();
  assert.equal(route(page).get("service"), id);
});

test(
  "Switching between open folders at the same route really changes the active project and keeps capabilities out of drafts",
  { timeout: 90000 },
  async (t) => {
    const { request, read, origin } = await require("../workspace-fixture.cjs")(t, "node");
    const src = await read();
    const sessions = [];
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 920 } });
    page.setDefaultTimeout(6000);
    const panel = page.locator("#editor");
    const active = (name) => panel.getByRole("heading", { name, exact: true }).waitFor();
    for (const name of ["catalog", "vendors"]) {
      const { session } = await request("/service", { name, revision: src.revision });
      sessions.push(session);
      await page.goto(origin + "/?edit=" + name + "&view=overview#project=" + session);
      await active(name);
    }
    for (const [n, i] of [
      ["catalog", 0],
      ["vendors", 1],
      ["catalog", 0],
    ]) {
      await btn(page, /^Switch project · .+/).click();
      const response = page.waitForResponse((r) => r.url() === origin + "/project").catch(() => null);
      await page.getByRole("option", { name: n + " · Project folder", exact: true }).click();
      await active(n);
      const observed = await response;
      assert.ok(observed?.request().headers()["x-kimepop-session"] === sessions[i]);
      assert.ok(new URL(page.url()).hash === "#project=" + sessions[i]);
      const saved = await page.evaluate(() => JSON.stringify(localStorage));
      assert.ok(sessions.every((key) => !saved.includes(key)));
      assert.ok(sessions.every((key) => !page.url().split("#")[0].includes(key)));
    }
    const isolated = await browser.newPage();
    await isolated.goto(origin);
    await btn(isolated, /^Switch project · .+/).click();
    assert.equal(await isolated.getByRole("option", { name: /Project folder/ }).count(), 0);
  },
);
test("Renaming a module updates the open detail, child URLs and references, and removing it returns to the list", async (t) => {
  const { page, base, editor } = await start(t, "?view=module&module=product");
  const read = () => page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")));
  await page.evaluate(() => {
    const key = "kimepop.design.1",
      data = JSON.parse(localStorage.getItem(key));
    const parent = data.modules[0];
    data.modules.push({ ...parent, name: "product/line" });
    data.modules[1].fields.push({ ...parent.fields[0], type: "ref", arg: "product/line", name: "item" });
    localStorage.setItem(key, JSON.stringify(data));
  });
  await page.reload();
  await btn(editor, "Edit module").click();
  const dialog = page.getByRole("dialog").last();
  await dialog.getByLabel("Module name").fill("order");
  await btn(dialog, "Apply changes").click();
  assert.equal(route(page).get("module"), "order");
  assert.equal(await editor.locator("h1").innerText(), "order");
  const d = await read();
  assert.equal(d.modules[1].fields.at(-1).arg, "order/line");
  assert.equal(d.modules.at(-1).name, "order/line");
  await page.reload();
  await btn(editor, "Edit module").click();
  await btn(dialog, "Remove").click();
  await dialog.getByText("Remove child modules first.").waitFor();
  await page.keyboard.press("Escape");
  await btn(dialog, "Cancel").click();
  await btn(editor, "All modules").click();
  await btn(editor, "View module supplier").click();
  await btn(editor, "Edit module").click();
  await btn(dialog, "Remove").click();
  await dialog.getByText(/4 fields/).waitFor();
  await btn(dialog, "Cancel").click();
  assert.ok((await read()).modules.some((m) => m.name === "supplier"));
  await btn(dialog, "Remove").click();
  await btn(dialog, "Remove module").click();
  assert.equal(route(page).get("view"), "modules");
  assert.ok(!route(page).has("module"));
  assert.ok(!(await read()).modules.some((m) => m.name === "supplier"));
  assert.equal(await btn(editor, "View module supplier").count(), 0);
  await page.goto(base + "?view=module&module=supplier");
  await editor.getByRole("alert").waitFor();
  assert.equal(await btn(editor, "Edit module").count(), 0);
});

test(
  "Project settings, service creation and account setup have dedicated pages on an open project",
  { timeout: 65000 },
  async (t) => {
    const { request, read, origin } = await require("../workspace-fixture.cjs")(t, "node");
    const { session } = await request("/service", { name: "catalog", revision: (await read()).revision });
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 920 } });
    page.setDefaultTimeout(5000);
    const editor = page.locator("#editor"),
      url = origin + "/?view=overview#project=" + session;
    await page.goto(url);
    await btn(editor, "Create service").click();
    assert.equal(route(page).get("view"), "new-sibling");
    await editor.getByLabel("Service name").waitFor();
    await page.goBack();
    const rail = page.locator("#rail");
    await btn(rail, "Project settings").click();
    assert.equal(route(page).get("view"), "project-settings");
    assert.equal(await btn(rail, "Project settings").getAttribute("aria-current"), "page");
    assert.equal(await btn(page, "Project tools").count(), 1);
    await page.goBack();
    await btn(editor, "Manage project").click();
    assert.equal(route(page).get("view"), "project-settings");
    assert.equal(await page.getByRole("dialog").count(), 0);
    await page.reload();
    await btn(editor, "Database connections").waitFor();
    await shot(page, "project-configuration");
    await btn(editor, "Account policy").click();
    assert.equal(route(page).get("view"), "account-policy");
    await page.goBack();
    await btn(editor, "Set up project").click();
    assert.equal(route(page).get("view"), "setup");
    await page.goBack();
    await btn(editor, "Project tools").click();
    await page.getByRole("dialog", { name: "Project tools" }).waitFor();
  },
);

test("Quick search reaches project resources and IAM dismisses on outside click or focus", async (t) => {
  const { page, editor, rail } = await start(t);
  const trigger = btn(rail, "Identity & access (IAM)");
  const links = rail.getByRole("group", { name: "IAM tools" });
  await trigger.click();
  await links.waitFor();
  await editor.locator("h1").click();
  assert.equal(await trigger.getAttribute("aria-expanded"), "false");
  await trigger.press("ArrowDown");
  await links.waitFor();
  await editor.focus();
  assert.equal(await trigger.getAttribute("aria-expanded"), "false");
  for (const [query, title, target] of [
    ["product", "product", "module"],
    ["inventory-api", "inventory-api", "service"],
    ["project settings", "Project settings", "project-settings"],
    ["projects", "Projects", "projects"],
  ]) {
    await page.keyboard.press("Control+k");
    const input = page.getByLabel("Search tools", { exact: true });
    await input.fill(query);
    await input.press("Enter");
    await editor.getByRole("heading", { name: title, exact: true, level: 1 }).waitFor();
    assert.equal(route(page).get("view"), target);
  }
});
test("Projects imports a separate design, protects a newer draft and removes only a confirmed browser copy", async (t) => {
  const { page, editor, base } = await start(t, "?view=projects");
  const prior = () => page.evaluate(() => localStorage.getItem("kimepop.design.1")),
    original = await prior();
  const incoming = { ...JSON.parse(original), name: "order-api" };
  const dialog = page.getByRole("dialog").last();
  const choices = () =>
    page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("kimepop.service.")));
  const select = async (raw) => {
    const choose = page.waitForEvent("filechooser");
    await btn(editor, "Import design").click();
    await (
      await choose
    ).setFiles({ name: "orders.kimepop.json", mimeType: "application/json", buffer: Buffer.from(raw) });
  };
  await select('{"version":100}');
  await page.getByRole("dialog", { name: "Cannot open design" }).waitFor();
  await page.keyboard.press("Escape");
  assert.equal((await choices()).length, 0);
  await select(JSON.stringify(incoming));
  await dialog.getByText("orders.kimepop.json").waitFor();
  await dialog.getByText(/separate draft/).waitFor();
  await shot(page, "project-import");
  await btn(dialog, "Cancel").click();
  assert.equal((await choices()).length, 0);
  await select(JSON.stringify(incoming));
  await btn(dialog, "Create draft").click();
  await editor.getByRole("heading", { name: "order-api", level: 1 }).waitFor();
  const [key] = await choices();
  assert.ok(key);
  assert.deepEqual(await page.evaluate((k) => JSON.parse(localStorage.getItem(k)), key), incoming);
  await page.goto(base + "?view=projects");
  await btn(editor, "Manage order-api").click();
  const copy = page.waitForEvent("download");
  await btn(dialog, "Download design").click();
  const bytes = require("node:fs").readFileSync(await (await copy).path());
  assert.deepEqual(JSON.parse(bytes), incoming);
  await btn(dialog, "Delete draft").click();
  await dialog.getByText(/3 modules/).waitFor();
  await dialog.getByText(/product.*category.*supplier/).waitFor();
  await btn(dialog, "Cancel").click();
  assert.deepEqual(await choices(), [key]);
  await btn(editor, "Manage order-api").click();
  await btn(dialog, "Delete draft").click();
  const newer = { ...incoming, name: "renamed-order" };
  await page.evaluate(([k, d]) => localStorage.setItem(k, JSON.stringify(d)), [key, newer]);
  await btn(dialog, "Delete browser draft").click();
  assert.match(await dialog.getByRole("alert").innerText(), /changed/i);
  assert.deepEqual(await page.evaluate((k) => JSON.parse(localStorage.getItem(k)), key), newer);
  await btn(dialog, "Cancel").click();
  await page.reload();
  await btn(editor, "Manage renamed-order").click();
  await btn(dialog, "Delete draft").click();
  const manage = await btn(editor, "Manage renamed-order").elementHandle();
  await btn(dialog, "Delete browser draft").evaluate((b, row) => {
    b.addEventListener("click", () => {
      // A closed dialog exposes the list before the asynchronous close
      // event. The deleted draft must no longer be an actionable row.
      window.staleDraft = row.isConnected;
    });
  }, manage);
  await btn(dialog, "Delete browser draft").click();
  assert.equal(await page.evaluate(() => window.staleDraft), false);
  assert.deepEqual(await choices(), []);
  assert.equal(await prior(), original);
  assert.equal(await btn(editor, "Manage renamed-order").count(), 0);
  await btn(editor, "inventory-api · Example").waitFor();
});

test("An expired folder is removed from switcher history and offers a safe return without sample edits", async (t) => {
  const { page, base, editor } = await start(t);
  const token = require("node:crypto").randomUUID();
  await page.evaluate(
    (id) => sessionStorage.setItem("kimepop.recent-projects.1", JSON.stringify([{ id, name: "orders" }])),
    token,
  );
  await page.goto(base + "?edit&view=overview#project=" + token);
  await editor.getByRole("alert").waitFor();
  assert.equal(await btn(page, "Review changes").count(), 0);
  assert.equal(await btn(page, "Save design").count(), 0);
  await page.keyboard.press("Control+k");
  assert.equal(await page.getByRole("dialog").count(), 0);
  assert.ok(
    await page.evaluate(() => !sessionStorage.getItem("kimepop.recent-projects.1")?.includes("orders")),
  );
  await btn(editor, "All projects").click();
  await editor.getByRole("heading", { name: "Projects", level: 1 }).waitFor();
  assert.ok(!new URL(page.url()).hash);
  assert.equal(await editor.getByText("orders").count(), 0);
  await btn(editor, "Choose folder").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText(/kimepop gui --project/).waitFor();
  await page.keyboard.press("Escape");
  await btn(editor, "Choose folder").waitFor();
});

test(
  "Changing a private fragment cannot retarget a pending edit or reuse the old session",
  { timeout: 65000 },
  async (t) => {
    const { request, read, origin } = await require("../workspace-fixture.cjs")(t, "node");
    const revision = (await read()).revision;
    const initial = (await request("/service", { name: "catalog", revision })).session;
    const next = (await request("/service", { name: "vendors", revision })).session;
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage();
    page.setDefaultTimeout(5500);
    await page.goto(origin + "/?view=overview#project=" + initial);
    await btn(page.locator("#editor"), "Create service").click();
    const field = page.getByLabel("Service name", { exact: true });
    await field.fill("logistics");
    const change = () =>
      page.evaluate((id) => {
        location.hash = "project=" + id;
      }, next);
    await change();
    await btn(page, "Keep editing").click();
    assert.ok(new URL(page.url()).hash === "#project=" + initial);
    assert.equal(await field.inputValue(), "logistics");
    await change();
    await btn(page, "Discard changes").click();
    await page.getByRole("heading", { name: "vendors", level: 1, exact: true }).waitFor();
    assert.ok(new URL(page.url()).hash === "#project=" + next);
    await btn(page.locator("#editor"), "Check setup").click();
    assert.ok(new URL(page.url()).hash === "#project=" + next);
  },
);

test("Management routes reject conflicting or repeated resource identifiers", async (t) => {
  const { page, editor, base } = await start(t);
  for (const q of [
    "view=overview&module=product",
    "view=modules&owner=inventory-api",
    "view=new-project&module=product",
    "view=project-settings&parent=product",
    "view=service&owner=inventory-api&module=supplier",
    "view=create-service&owner=inventory-api",
    "view=overview&view=project-settings",
    "view=module&module=product&module=category",
  ]) {
    await page.goto(base + "?" + q);
    await editor.getByRole("alert").first().waitFor();
    assert.equal(await editor.locator("input:visible").count(), 0, q);
  }
});
test("Switching to Oracle or SQL Server keeps a keyboard path out of incompatible embedded IAM", async (t) => {
  const { page, editor } = await start(t, "?view=new-project");
  const button = (name) => btn(editor, name);
  await editor.getByLabel("Project name").fill("analytics");
  const choose = async (option) => {
    await editor.getByRole("button", { name: /^Database ·/ }).click();
    await page.getByRole("option", { name: option, exact: true }).press("Enter");
  };
  await choose("SQLite");
  await button("Continue").click();
  await button("Embedded").click();
  for (const engine of ["Oracle", "SQL Server"]) {
    await button("Back").click();
    await choose(engine);
    await button("Continue").click();
    assert.ok(await button("Embedded").isDisabled());
    const choices = editor.getByRole("group", { name: "Identity placement" });
    const enabled = choices.locator('button:enabled[tabindex="0"]');
    assert.equal(await enabled.count(), 1, engine);
    await button("Continue").click();
    await editor
      .getByRole("alert")
      .filter({ hasText: /Embedded IAM/ })
      .waitFor();
    assert.equal(await button("Embedded").getAttribute("aria-pressed"), "true");
    await enabled.focus();
    await page.keyboard.press("ArrowRight");
    assert.equal(await button("Standalone").getAttribute("aria-pressed"), "true");
    await button("Continue").click();
    await editor.locator(".pf-summary").getByText("Standalone", { exact: true }).waitFor();
    await button("Back").click();
    await button("Back").click();
    await choose("SQLite");
    await button("Continue").click();
    await button("Embedded").click();
  }
});

test(
  "A multi-service export with external sign-in points to the external provider",
  { timeout: 70000 },
  async (t) => {
    const { page, editor } = await start(t, "?view=overview");
    await btn(editor, "Create service").click();
    await editor.getByLabel("Service name", { exact: true }).fill("orders");
    await editor.getByLabel("First module", { exact: true }).fill("invoice");
    await btn(editor, "Continue").click();
    await btn(editor, "Review service").click();
    await btn(editor, "Create service").click();
    await btn(editor, "Edit fields").waitFor();
    const saved = page.waitForEvent("download", { timeout: 48000 });
    await btn(page.locator("#top"), "Generate project").click();
    const download = await saved;
    assert.equal(download.suggestedFilename(), "inventory-api.zip");
    const dialog = page.getByRole("dialog");
    const instructions = await dialog.innerText();
    assert.match(instructions, /external identity provider/i);
    assert.doesNotMatch(instructions, /service that owns identity/i);
    const files = require("fflate").unzipSync(require("node:fs").readFileSync(await download.path()));
    assert.ok(Object.keys(files).some((k) => k.endsWith("services.json")));
    assert.ok(!Object.keys(files).some((k) => k.includes("services/identity/")));
  },
);
test("Cancelling folder selection keeps the original project and module forms live", async (t) => {
  const { page, editor, base } = await start(t, "?view=new-project");
  for (const [routeName, label, name, step] of [
    ["new-project", "Project name", "alpha", "Identity & access"],
    ["create-module", "Module name", "custom", "Starter fields"],
  ]) {
    if (routeName !== "new-project") await page.goto(base + "?view=" + routeName);
    const field = editor.getByLabel(label, { exact: true });
    await field.fill(name);
    await btn(page, /^Switch project · .+/).click();
    await btn(page.locator(".project-picker"), "Open project").click();
    const dialog = page.getByRole("dialog").last();
    assert.equal(await dialog.getAttribute("aria-label"), "Open an existing project");
    await page.keyboard.press("Escape");
    assert.equal(await field.inputValue(), name);
    await field.fill(name + "s");
    await btn(editor, "Continue").click();
    await editor.getByRole("heading", { name: step, exact: true }).waitFor();
    await btn(page.locator("#rail"), "Overview").click();
    await btn(page, "Keep editing").click();
    await btn(editor, "Back").click();
    assert.equal(await field.inputValue(), name + "s");
    await btn(page.locator("#rail"), "Overview").click();
    await btn(page, "Discard changes").click();
    await btn(editor, "View module product").waitFor();
  }
});

test("Generating with an invalid field links to the correct module across reload and back", async (t) => {
  const { page, editor, rail } = await start(t);
  await btn(editor, "View module supplier").click();
  await btn(editor, "Edit fields").click();
  await btn(editor, "Add field").click();
  const field = editor.getByLabel("Field name 5", { exact: true });
  await field.waitFor();
  for (const from of ["overview", "service"]) {
    await btn(rail, "Overview").click();
    if (from === "service") await btn(editor, "View service inventory-api").click();
    await btn(page.locator("#top"), "Generate project").click();
    await field.waitFor();
    assert.equal(route(page).get("module"), "supplier");
    assert.equal(route(page).has("owner"), false);
    assert.equal(await field.getAttribute("aria-invalid"), "true");
    assert.equal(await field.evaluate((el) => el === document.activeElement), true);
    await page.reload();
    await field.waitFor();
    assert.equal(await editor.locator("h1").innerText(), "supplier");
    await page.goBack();
    await editor.getByRole("heading", { name: "inventory-api", level: 1, exact: true }).waitFor();
    assert.equal(route(page).get("view"), from);
  }
});
