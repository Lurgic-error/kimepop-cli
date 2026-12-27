const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { editor } = require("./fixture-editor.cjs");
const { isolate, project, open } = require("./fixture-admin-actions.cjs");
const { browserType } = require("./fixture-engine.cjs");
const setupWorkspace = require("../workspace-fixture.cjs");

const button = (scope, name) => scope.getByRole("button", { name, exact: true });
const focused = (control) => control.evaluate((el) => el === document.activeElement);
const view = (page, expected) =>
  page.waitForFunction((name) => new URLSearchParams(location.search).get("view") === name, expected);
const chooser = (page) => page.getByRole("dialog", { name: "Open an existing project", exact: true });
const drafted = (page) => page.evaluate(() => localStorage.getItem("kimepop.design.1"));

async function memberView(page, query) {
  const url = new URL(page.url());
  if (!new URLSearchParams(url.hash.slice(1)).has("project")) throw Error("Open a generated fixture first");
  url.search = "?view=" + query;
  await page.goto(url.toString()).catch(() => {
    throw Error("Could not navigate to the fixture view");
  });
}

test("unavailable create routes return to the original draft and the identity service opens architecture", async (t) => {
  const { starter } = await import("../../gui/web/design.mjs");
  const { page, base, main, b, open, ready, current, snapshot, narrow } = await editor(
    t,
    { ...starter(), iam: "standalone" },
    { prefix: "owner" },
  );
  await open("overview");
  const before = await drafted(page);
  for (const params of ["owner=missing", "parent=missing", "owner=inventory-api&owner=inventory-api"]) {
    await page.goto(base + "?view=create-module&" + params);
    await main
      .getByRole("alert")
      .filter({ hasText: "Unknown or ambiguous service or parent module." })
      .waitFor();
    assert.equal(await main.getByLabel("Module name", { exact: true }).count(), 0);
    await b("Go back").press("Enter");
    await ready("overview");
    assert.equal(current().has("owner"), false);
    assert.equal(await drafted(page), before);
  }
  await page.goto(base + "?view=new-sibling");
  await main.getByText("Open a project folder to add an independent service.", { exact: true }).waitFor();
  await b("Overview").click();
  await ready("overview");
  await open("service&owner=identity");
  const iam = main
    .locator("section")
    .filter({ hasText: "Generate the project and open this identity service" });
  await narrow();
  await button(iam, "Service architecture").scrollIntoViewIfNeeded();
  await snapshot("service");
  await button(iam, "Service architecture").click();
  await ready("services");
  assert.match(await main.innerText(), /inventory-api/);
  assert.match(await main.innerText(), /identity/);
  assert.equal(await drafted(page), before);
});

test("both project entry points keep the current draft and enforce enterprise identity on review and reload", async (t) => {
  const { starter } = await import("../../gui/web/design.mjs");
  const { page, main, top, b, ready, open, current, snapshot, narrow } = await editor(t, starter(), {
    prefix: "enterprise",
  });
  await open("overview");
  const before = await drafted(page);
  const choose = (label) => button(page.locator(".project-picker"), label);
  const toggle = top.getByRole("button", { name: /^Switch project · / });
  await toggle.press("ArrowDown");
  await choose("New project").press("Enter");
  await ready("new-project");
  const name = main.getByRole("textbox", { name: "Project name", exact: true });
  await name.fill("first-proposal");
  await page.keyboard.press("Escape");
  await button(page, "Keep editing").click();
  assert.equal(await name.inputValue(), "first-proposal");
  await b("Cancel").click();
  await button(page, "Discard changes").click();
  await ready("overview");
  assert.equal(await drafted(page), before);

  await toggle.click();
  await choose("All projects").click();
  await ready("projects");
  await b("Create project").click();
  await ready("new-project");
  assert.equal(await name.inputValue(), "");
  await name.fill("verified-profile");
  const step = b("Continue");
  const enterprise = main.getByRole("checkbox", { name: "Enterprise profile", exact: true });
  await step.click();
  await b("External").press("ArrowRight");
  assert.equal(await b("Embedded").getAttribute("aria-pressed"), "true");
  await b("Back").click();
  await enterprise.press("Space");
  const warning = main.getByRole("alert").filter({ hasText: "Choose External" });
  await warning.waitFor();
  assert.equal(await enterprise.isChecked(), false);
  await step.click();
  assert.equal(await warning.count(), 0);
  await b("External").click();
  await b("Back").click();
  await page.setViewportSize({ width: 768, height: 830 });
  await page.emulateMedia({ forcedColors: "active" });
  await enterprise.press("Space");
  assert.equal(await enterprise.isChecked(), true);
  assert.equal(await focused(enterprise), true);
  assert.equal(await name.inputValue(), "verified-profile");
  await main.getByRole("button", { name: /^Database · / }).click();
  const options = page.getByRole("option");
  assert.deepEqual(await options.allInnerTexts(), ["PostgreSQL", "SQLite"]);
  await page.keyboard.press("Escape");
  await snapshot("details");
  await step.click();
  await page.emulateMedia({ forcedColors: "none" });
  await narrow();
  const placement = b("Identity placement · External");
  await placement.click();
  for (const label of ["Standalone", "Embedded"])
    assert.equal(await page.getByRole("option", {name:label,exact:true}).isDisabled(), true);
  assert.equal(await page.getByRole("option", {selected:true}).getAttribute("aria-label"), "External");
  await page.keyboard.press("Escape");
  assert.ok(await focused(placement));
  await step.press("Enter");
  const review = main.locator(".project-form dl");
  await review.getByText("Enterprise", { exact: true }).waitFor();
  assert.deepEqual(await review.locator("dd").allTextContents(), [
    "verified-profile",
    "Go",
    "PostgreSQL",
    "External",
    "Enterprise",
  ]);
  await b("Create project").scrollIntoViewIfNeeded();
  await snapshot("review");
  await b("Create project").click();
  await main.getByRole("heading", { name: "verified-profile", exact: true }).waitFor();
  const id = current().get("service");
  assert.ok(id && /^[a-f0-9-]{36}$/.test(id));
  await page.reload();
  await main.getByRole("heading", { name: "verified-profile", exact: true }).waitFor();
  assert.equal(current().get("service"), id);
  const stored = await page.evaluate((id) => JSON.parse(localStorage.getItem("kimepop.service." + id)), id);
  assert.equal(stored.enterprise, true);
  assert.equal(stored.iam, undefined);
  assert.equal(stored.database, "postgres");
  assert.equal(stored.runtime, "go");
  assert.equal(await drafted(page), before);
});

test("Edit fields picks an exact module, restores focus on Escape, then edits only that module", async (t) => {
  const { starter } = await import("../../gui/web/design.mjs");
  const { page, main, b, open, current, narrow, snapshot } = await editor(t, starter(), {
    prefix: "catalog",
  });
  await open("field-rules");
  const edit = b("Edit fields");
  await edit.click();
  const picker = page.getByRole("dialog", { name: "Choose a module", exact: true });
  await button(picker, "Choose supplier").waitFor();
  await page.keyboard.press("Escape");
  await picker.waitFor({ state: "hidden" });
  assert.equal(await focused(edit), true);
  await narrow();
  await edit.press("Enter");
  await button(picker, "Choose supplier").scrollIntoViewIfNeeded();
  await snapshot("choose");
  await button(picker, "Choose supplier").click();
  const first = main.getByLabel("Field name 1", { exact: true });
  await first.waitFor();
  assert.equal(current().get("module"), "supplier");
  assert.equal(await focused(first), true);
  await first.fill("supplierName");
  await first.press("Tab");
  await page.waitForFunction(
    () =>
      JSON.parse(localStorage.getItem("kimepop.design.1")).modules.find((m) => m.name === "supplier")
        .fields[0].name === "supplierName",
  );
  await page.reload();
  assert.equal(await first.inputValue(), "supplierName");
  assert.equal(
    JSON.parse(await drafted(page)).modules.find((m) => m.name === "product").fields[0].name,
    "name",
  );
  await open("numbering");
  const sequence = b("Add sequence");
  await sequence.click();
  await button(picker, "Choose product").waitFor();
  await page.keyboard.press("Escape");
  await picker.waitFor({ state: "hidden" });
  assert.equal(await focused(sequence), true);
});

test(
  "managed roles cannot be edited via the field catalog and open the owning account tools",
  { timeout: 90000 },
  async (t) => {
    const { root, run } = project(t, "node");
    run("add-iam");
    run("m", "vendor", "-f", "title:string!");
    const { page, main } = await open(t, root);
    const commits = [];
    page.on("request", (req) => {
      if (req.url().endsWith("/apply")) commits.push(req.method());
    });
    await memberView(page, "field-rules&module=roles");
    await main.getByRole("alert").filter({ hasText: "Module unavailable" }).waitFor();
    assert.equal(await button(main, "Edit fields").count(), 0);
    await button(main, "All modules").click();
    await button(main, "Edit fields").waitFor();
    assert.equal(new URL(page.url()).searchParams.has("module"), false);
    await main.getByText("vendor.title", { exact: true }).waitFor();
    for (const name of ["roles", "users"]) {
      await memberView(page, "module&module=" + name);
      const [reply] = await Promise.all([
        page.waitForResponse(
          (res) => res.url().endsWith("/admin") && res.request().postDataJSON()?.action === "describe",
        ),
        button(main, "Manage " + name).press("Enter"),
      ]);
      await view(page, name);
      assert.equal(reply.status(), 200);
      const result = await reply.json();
      assert.ok(result.iam && !result.authenticated);
      await main.getByText("Account setup", { exact: true }).waitFor();
      assert.equal(await button(main, "Edit module").count(), 0);
    }
    assert.deepEqual(commits, []);
  },
);

test(
  "a stale setup check reopens the updated project without a migration or automatic write",
  { timeout: 90000 },
  async (t) => {
    const { root, run } = project(t, "node");
    run("m", "product", "-f", "name:string!");
    const { page, main } = await open(t, root);
    const actions = [];
    page.on("request", (req) => {
      const path = new URL(req.url()).pathname;
      if (path === "/database") actions.push(req.postDataJSON()?.action);
      if (path === "/apply") actions.push("apply");
    });
    run("m", "shipment", "-f", "reference:string!");
    const check = () =>
      page.waitForResponse(
        (r) => r.url().endsWith("/database") && r.request().postDataJSON()?.action === "setup",
      );
    const [first] = await Promise.all([check(), button(page.locator("#rail"), "Set up project").click()]);
    assert.equal(first.status(), 422);
    await main.getByText("Couldn’t check setup", { exact: true }).waitFor();
    const reopen = button(main, "Open project");
    await reopen.click();
    await chooser(page).waitFor();
    await page.keyboard.press("Escape");
    await chooser(page).waitFor({ state: "hidden" });
    assert.equal(await focused(reopen), true);
    await reopen.press("Enter");
    const [fresh] = await Promise.all([check(), button(chooser(page), "Choose folder…").click()]);
    assert.equal(fresh.status(), 200);
    await main.getByRole("list", { name: "Setup checklist" }).waitFor();
    await button(page.locator("#rail"), "Modules").click();
    await view(page, "modules");
    await main.getByText("shipment", { exact: true }).waitFor();
    assert.deepEqual(actions, ["setup", "setup"]);
  },
);

test(
  "workspace services recover from a failed directory read, load the member map, then return to the parent",
  { timeout: 120000 },
  async (t) => {
    isolate(t);
    const host = await setupWorkspace(t, "node", "standalone");
    const manifest = () => fs.readFileSync(path.join(host.root, "services.json"));
    const before = manifest();
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 940 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(10000);
    const main = page.locator("#editor");
    const parent = await host.pick();
    await page.goto(host.origin + "/?view=workspace#project=" + parent).catch(() => {
      throw Error("Could not open workspace fixture");
    });
    await button(main, "Open vendors").click();
    await button(page, "Review changes").waitFor();
    const reads = [];
    await page.route("**/service", (route) => {
      if (route.request().postDataJSON()?.action === "directory") {
        reads.push(true);
        if (reads.length === 1) return route.abort("failed");
      }
      return route.continue();
    });
    await button(page.locator("#rail"), "Services").click();
    const failure = main.getByRole("alert").filter({ hasText: "Could not load workspace services" });
    await failure.waitFor();
    await button(main, "Open project").click();
    await chooser(page).waitFor();
    await page.keyboard.press("Escape");
    await chooser(page).waitFor({ state: "hidden" });
    assert.equal(await focused(button(main, "Open project")), true);
    const [read] = await Promise.all([
      page.waitForResponse(
        (r) => r.url().endsWith("/service") && r.request().postDataJSON()?.action === "directory",
      ),
      button(main, "Retry").press("Enter"),
    ]);
    assert.equal(read.status(), 200);
    const data = await read.json();
    assert.deepEqual(data.services.map((s) => s.name).sort(), ["catalog", "identity", "vendors"]);
    for (const service of data.services) await button(main, "View service " + service.name).waitFor();
    assert.equal(await failure.count(), 0);
    assert.equal(reads.length, 2);
    await page.setViewportSize({ width: 768, height: 820 });
    await button(main, "Service architecture").press("Enter");
    await view(page, "services");
    assert.match(await main.innerText(), /vendors/);
    await page.goBack();
    await view(page, "service-list");
    await button(main, "Open workspace").click();
    await view(page, "workspace");
    await button(main, "Open vendors").waitFor();
    assert.ok(
      new URLSearchParams(new URL(page.url()).hash.slice(1)).get("project") === parent,
      "returned to the same parent",
    );
    assert.deepEqual(manifest(), before);
  },
);
