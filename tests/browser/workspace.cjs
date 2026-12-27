const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { chromium } = require("playwright");
const setup = require("../workspace-fixture.cjs");

test(
  "operator can review, recover and open a new service and an independent issuer from the workspace",
  { timeout: 180000 },
  async (t) => {
    const { origin, root, pick } = await setup(t);
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    page.setDefaultTimeout(7000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const capture = async (name) => {
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      if (process.env.KP_EVIDENCE)
        await page.screenshot({
          path: path.join(process.env.KP_EVIDENCE, "workspace-" + name + ".png"),
          fullPage: true,
        });
    };
    const btn = (name, inPage = page) => inPage.getByRole("button", { name, exact: true }).first();
    const dialog = page.locator("dialog[open]").last();
    const editor = page.locator("#editor");
    const select = async (before, after) => {
      await btn(before, editor).press("Enter");
      await page.getByRole("option", { name: after, exact: true }).press("Enter");
    };
    const choose = async (title) => {
      await btn(title).click();
      await page.getByRole("heading", { level: 1, name: title, exact: true }).waitFor();
      assert.equal(await dialog.count(), 0);
    };
    const manifest = () => JSON.parse(fs.readFileSync(path.join(root, "services.json"), "utf8")).services;
    await page.goto(origin + "/#project=" + (await pick()));
    const heading = page.getByRole("heading", { name: "Service workspace", exact: true });
    await heading.waitFor();
    assert.match(new URL(page.url()).search, /view=workspace/);
    await capture("light");
    await choose("Create service");
    await editor.getByLabel("Service name").fill("billing");
    await editor.getByLabel("First module").fill("invoice");
    await btn("Continue").click();
    await select("Runtime · Go", "Node.js");
    await page.keyboard.press("Escape");
    await btn("Keep editing", dialog).click();
    await btn("Back").click();
    assert.equal(await editor.getByLabel("Service name").inputValue(), "billing");
    await btn("Continue").click();
    await btn("Runtime · Node.js").waitFor();
    await editor.getByLabel("Local port").fill("3100");
    await btn("Review service", editor).click();
    await editor
      .getByRole("alert")
      .getByText(/distinct|port/i)
      .first()
      .waitFor();
    await btn("Back").click();
    assert.equal(await editor.getByLabel("First module").inputValue(), "invoice");
    await btn("Continue").click();
    await editor.getByLabel("Local port").fill("3188");
    await btn("Review service", editor).click();
    const apply = btn("Create billing", editor);
    await apply.waitFor({ timeout: 35000 });
    assert.equal(manifest().length, 2);
    await capture("review");
    let writes = 0;
    await page.route("**/apply", async (route) => {
      writes++;
      const res = await route.fetch();
      assert.equal(res.status(), 200);
      await route.abort("failed");
    });
    await apply.click();
    await btn("Check status", dialog).waitFor();
    await page.reload();
    await btn("Check status", dialog).click();
    await btn("Done", dialog).click();
    assert.equal(writes, 1);
    assert.equal(manifest().length, 3);
    await page.unroute("**/apply");
    await page.keyboard.press("Control+k");
    const search = page.getByLabel("Find services");
    assert.ok(await search.evaluate((node) => document.activeElement === node));
    await search.fill("invoice");
    assert.equal(await btn("Open catalog").count(), 0);
    await btn("Open billing").click();
    await page.waitForURL(/view=overview/);
    await btn("All services").click();
    await heading.waitFor();
    assert.equal(await search.inputValue(), "invoice");
    await search.press("Escape");
    await page.setViewportSize({ width: 768, height: 900 });
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await choose("Set up IAM");
    await btn("Standalone", editor).click();
    await btn("Continue").click();
    await select("IAM runtime · Go", "Node.js");
    await capture("iam-tablet");
    await btn("Review IAM", editor).click();
    await btn("Create identity", editor).waitFor({ timeout: 40000 });
    assert.match(await editor.textContent(), /invoice:read/);
    await btn("Create identity", editor).click({timeout:60000});
    await btn("Done", dialog).click();
    assert.equal(manifest().find((s) => s.identity).runtime, "node");
    await page.reload();
    await btn("Open identity").waitFor();
    await capture("dark");
    await page.setViewportSize({ width: 320, height: 540 });
    await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
    await capture("zoom");
    await choose("Create service");
    await editor.getByLabel("Service name").fill("warehouse");
    await capture("setup-zoom");
    await page.keyboard.press("Escape");
    await btn("Discard changes", dialog).click();
    await page.emulateMedia({ forcedColors: "active" });
    await capture("contrast");
    assert.deepEqual(errors, []);
  },
);

test(
  "an operator can install IAM inside an existing service and review later ownership changes",
  { timeout: 120000 },
  async (t) => {
    const { origin, root } = await setup(t, "node");
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage();
    page.setDefaultTimeout(9000);
    const btn = (name) => page.getByRole("button", { name, exact: true }).first();
    await page.goto(origin);
    await btn("Open project").click();
    await btn("Choose folder…").click();
    await btn("Set up IAM").click();
    await btn("Embedded").click();
    await btn("Continue").click();
    await btn("Service · catalog").click();
    await page.getByRole("option", { name: "vendors", exact: true }).click();
    await btn("Review IAM").click();
    await btn("Add IAM to vendors").click({ timeout: 45000 });
    await btn("Done").click();
    const file = path.join(root, "services.json");
    const current = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.equal(current.services[1].identity, true);
    current.services[0].owns = ["legacy"];
    fs.writeFileSync(file, JSON.stringify(current));
    await btn("Refresh workspace").click();
    await btn("Review ownership").click();
    const preview = page.getByRole("dialog", { name: "Review workspace changes" });
    assert.match(await preview.innerText(), /Before\s+legacy/);
    assert.match(await preview.innerText(), /After\s+product/);
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "workspace-ownership.png") });
    await btn("Update workspace").click();
    await btn("Done").click();
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")).services[0].owns, ["product"]);
  },
);

test(
  "an interrupted preflight preserves sibling identity and can be hidden or cancelled without another write",
  { timeout: 75000 },
  async (t) => {
    const { origin, root, pick } = await setup(t, "node");
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 768, height: 740 } });
    page.setDefaultTimeout(5000);
    const button = (name) => page.getByRole("button", { name, exact: true }).first();
    await page.goto(origin + "/#project=" + (await pick()));
    await page.getByRole("heading", { name: "Service workspace", exact: true }).waitFor({ timeout: 30000 });
    await button("Create service").click();
    await page.getByLabel("Service name").fill("billing");
    await page.getByLabel("First module").fill("invoice");
    await button("Continue").click();
    await button("Review service").click();
    await button("Create billing").waitFor({ timeout: 30000 });
    let writes = 0;
    await page.route("**/apply", (route) => {
      writes++;
      return route.abort("failed");
    });
    await button("Create billing").click();
    await button("Check status").click();
    await button("Cancel pending change").waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("dialog", { name: "Workspace change", exact: true }).waitFor({ state: "hidden" });
    await page.locator("#editor").getByRole("button", { name: "Check status" }).focus();
    await button("Check status").click();
    await button("Cancel pending change").click();
    await button("Done").click();
    assert.equal(await page.getByLabel("Service name").inputValue(), "billing");
    assert.equal(await page.getByLabel("First module").inputValue(), "invoice");
    assert.ok(!fs.existsSync(path.join(root, "services/billing")));
    assert.equal(writes, 1);
    await page.keyboard.press("Escape");
    await button("Discard changes").click();
    assert.ok(await button("Create service").isEnabled());
  },
);

test(
  "a project can start an independent sibling in either runtime without losing cancelled edits",
  { timeout: 75000 },
  async (t) => {
    const { origin, request, read } = await setup(t, "node");
    const { session } = await request("/service", { name: "vendors", revision: (await read()).revision });
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    const btn = (name) => page.getByRole("button", { name, exact: true }).first();
    await page.goto(origin + "/?view=services#project=" + session);
    await btn("Create service").click();
    await page.getByLabel("Service name").fill("shipping");
    await page.getByLabel("First module").fill("shipment");
    await page.keyboard.press("Escape");
    await btn("Keep editing").click();
    assert.equal(await page.getByLabel("First module").inputValue(), "shipment");
    await btn("Go").click();
    await btn("Database · SQLite").click();
    await page.getByRole("option", { name: "MySQL", exact: true }).click();
    await btn("Continue").click();
    await btn("External").waitFor();
    await btn("Continue").click();
    await page.locator(".pf-summary").getByText("MySQL", {exact:true}).waitFor();
    const opened = page.context().waitForEvent("page");
    await btn("Open service draft").click();
    const editor = await opened;
    await editor.locator("h1", { hasText: "shipment" }).waitFor();
    await editor.reload();
    assert.match(await editor.locator(".summary").innerText(), /MySQL/);
    assert.match(await editor.locator("#preview").innerText(), /kimepop-go new shipping --db mysql/);
    await page.goBack();
    await btn("Create service").waitFor();
    assert.equal(await page.getByRole("dialog").count(), 0);
    assert.match(await page.locator(".summary").innerText(), /vendors/);
  },
);
