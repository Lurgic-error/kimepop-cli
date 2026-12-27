const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { browserType } = require("./fixture-engine.cjs");
const setup = require("../workspace-fixture.cjs");

async function workspace(t) {
  const { origin, root, pick } = await setup(t, "node");
  const session = await pick();
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 940 } });
  page.setDefaultTimeout(13000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const route = (params) => origin + "/?view=workspace" + params + "#project=" + session;
  const heading = (name) => page.getByRole("heading", { level: 1, name, exact: true });
  const btn = (name, base = page) => base.getByRole("button", { name, exact: true }).first();
  const label = (name) => page.getByLabel(name, { exact: true });
  const manifest = () => JSON.parse(fs.readFileSync(path.join(root, "services.json"), "utf8")).services;
  async function capture(label) {
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, label + ".png") });
  }
  async function size(width, dark = true) {
    await page.setViewportSize({ width, height: width === 320 ? 510 : 900 });
    await page.emulateMedia({
      colorScheme: dark ? "dark" : "light",
      reducedMotion: "reduce",
      forcedColors: "none",
    });
    await page.evaluate(
      (zoom) => (document.documentElement.style.fontSize = zoom ? "200%" : ""),
      width === 320,
    );
  }
  await page.goto(route(""));
  await heading("Service workspace").waitFor();
  return { page, root, errors, route, heading, btn, label, manifest, capture, size };
}

test(
  "workspace setup uses a dedicated page and preserves the draft, source identity and keyboard return",
  { timeout: 110000 },
  async (t) => {
    const { page, errors, route, heading, btn, label, manifest, capture, size } = await workspace(t);
    const search = label("Find services");
    await capture("services-1440");
    await search.fill("supplier");
    await btn("Create service").click();
    await label("Service name").waitFor();
    await capture("create-1440");
    await size(768);
    await capture("create-768");
    await size(320);
    await capture("create-320");
    await size(1440, false);
    assert.equal(await page.locator("dialog[open]").count(), 0, "Service creation needs a full page");
    await heading("Create service").waitFor();
    assert.equal(page.url(), route("&task=create-service&step=basics"));
    await label("Service name").fill("vendors");
    await label("First module").fill("ledgerEntry");
    await btn("Continue").click();
    await page
      .getByRole("alert")
      .filter({ hasText: /already/i })
      .waitFor();
    assert.equal(await label("First module").inputValue(), "ledgerEntry");
    await label("Service name").fill("invoicing");
    await label("First module").press("Enter");
    await label("Local port").waitFor();
    await label("Local port").fill("3621");
    await btn("Runtime · Node.js").press("Enter");
    await page.keyboard.press("Home");
    await page.keyboard.press("Enter");
    await btn("Runtime · Go").waitFor();
    await btn("Database · SQLite").click();
    await page.getByRole("option", { name: "MySQL", exact: true }).click();
    const here = page.url();
    assert.equal(here, route("&task=create-service&step=configuration"));
    // A cancelled Navigation API traversal never fires a load event.
    await page.evaluate(() => history.back());
    await btn("Keep editing").click();
    assert.equal(page.url(), here);
    assert.equal(await label("Local port").inputValue(), "3621");
    await page.reload();
    await label("Local port").waitFor();
    assert.equal(page.url(), here);
    await btn("Runtime · Go").waitFor();
    await btn("Database · MySQL").waitFor();
    assert.equal(await label("Local port").inputValue(), "3621");
    await btn("Back").click();
    assert.equal(await label("Service name").inputValue(), "invoicing");
    await label("First module").fill("invoice");
    await btn("Continue").click();
    assert.equal(await label("Local port").inputValue(), "3621");
    await btn("Review service").click();
    await btn("Create invoicing").waitFor({ timeout: 35000 });
    assert.equal(page.url(), route("&task=create-service&step=review"));
    assert.equal(await page.locator("dialog[open]").count(), 0);
    assert.match(await page.locator("#editor").innerText(), /invoice/);
    assert.equal(manifest().length, 2);
    await capture("review-1440");
    await btn("Back to settings").click();
    await btn("Cancel").click();
    await btn("Keep editing").press("Enter");
    assert.equal(await label("Local port").inputValue(), "3621");
    await page.keyboard.press("Escape");
    await btn("Discard changes").click();
    await heading("Service workspace").waitFor();
    assert.equal(await search.inputValue(), "supplier");
    assert.equal(manifest().length, 2);
    await btn("Create service").click();
    assert.equal(await label("Service name").inputValue(), "");
    await btn("Cancel").click();
    await heading("Service workspace").waitFor();
    assert.deepEqual(errors, []);
  },
);

test(
  "workspace keeps the shell fixed and active selection scoped through project switching, detail and malformed links",
  { timeout: 110000 },
  async (t) => {
    const { page, route, heading, btn, label, capture, size, errors } = await workspace(t);
    const editor = page.locator("#editor");
    const changeProject = btn(/^Switch project · .+/);
    await size(1050);
    const fullToolbar = () =>
      page
        .locator("#heading")
        .evaluate(
          (el) =>
            getComputedStyle(el).display !== "grid" || el.lastElementChild.clientWidth >= el.clientWidth - 1,
        );
    await capture("toolbar-1050");
    assert.ok(await fullToolbar(), "The toolbar must use the full available track at 1050px");
    await size(320);
    await btn("Create service").click();
    const name = label("Service name");
    await name.fill("warehouse");
    await label("First module").fill("shipment");
    await changeProject.press("Enter");
    await page.getByRole("listbox", { name: "Projects" }).waitFor();
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("dialog[open]").count(), 0, "Escape only dismisses the project picker");
    assert.ok(await changeProject.evaluate((el) => el === document.activeElement));
    await changeProject.click();
    await btn("All projects").click();
    await btn("Keep editing").click();
    assert.equal(await name.inputValue(), "warehouse");
    await btn("Continue").click();
    const database = btn("Database · SQLite");
    await database.scrollIntoViewIfNeeded();
    await database.press("Enter");
    await page.keyboard.press("Home");
    await capture("picker-320");
    await page.keyboard.press("Escape");
    assert.ok(await database.evaluate((el) => el === document.activeElement));
    await btn("Review service").scrollIntoViewIfNeeded();
    await capture("controls-320");
    await btn("Cancel").click();
    await btn("Discard changes").click();
    await heading("Service workspace").waitFor();
    const openDetails = btn("Set up vendors");
    await openDetails.evaluate((el) => el.scrollIntoView({ block: "center" }));
    const top = await editor.evaluate((el) => el.scrollTop);
    assert.ok(top > 0);
    await openDetails.press("Enter");
    await heading("Set up vendors").waitFor();
    await page.evaluate(() => history.back());
    await heading("Service workspace").waitFor();
    assert.equal(await editor.evaluate((el) => el.scrollTop), top);
    assert.ok(await openDetails.evaluate((el) => document.activeElement === el));
    await openDetails.press("Enter");
    await heading("Set up vendors").waitFor();
    assert.equal(page.url(), route("&member=vendors"));
    const frames = () =>
      page.evaluate(() =>
        ["#top", "#rail"].map((selector) => {
          const el = document.querySelector(selector);
          const { left, top, width, height } = el.getBoundingClientRect();
          return {
            left,
            top,
            width,
            height,
            scroll: el.scrollTop,
            overflow:
              el.clientHeight &&
              (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1),
          };
        }),
      );
    for (const width of [320, 768, 1050, 1440]) {
      await size(width, width !== 1440);
      const before = await frames();
      assert.ok(await fullToolbar());
      await editor.evaluate((el) => (el.scrollTop = el.scrollHeight));
      assert.deepEqual(await frames(), before);
      assert.equal(await page.evaluate(() => scrollY), 0);
      assert.ok(before.every((item) => !item.overflow && !item.scroll));
      assert.ok(await editor.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
      if (width === 320) assert.ok(await editor.evaluate((el) => el.scrollTop > 0));
      await capture("detail-bottom-" + width);
      await editor.evaluate((el) => (el.scrollTop = 0));
    }
    let posts = 0;
    page.on("request", (request) => {
      if (["/service", "/apply", "/review"].includes(new URL(request.url()).pathname)) posts++;
    });
    for (const bad of [
      "&member=",
      "&member=vendors&member=catalog",
      "&member=no-such-service",
      "&member=vendors&task=create-service",
      "&member=../vendors",
      "&task=setup-iam&step=wrong",
      "&task=setup-iam&task=create-service",
      "&step=review",
    ]) {
      await page.goto(route(bad));
      await heading("Workspace selection unavailable").waitFor();
      assert.equal(await btn("Create service").count(), 0);
      assert.equal(await btn("Open catalog").count(), 0);
    }
    assert.equal(posts, 0);
    await page.goto(route("&member=vendors"));
    await heading("Set up vendors").waitFor();
    await btn("Back to services").click();
    await heading("Service workspace").waitFor();
    assert.deepEqual(errors, []);
  },
);

test(
  "draft review cannot apply a changed service tree or silently rebind to a different source revision",
  { timeout: 115000 },
  async (t) => {
    const { page, root, route, btn, label, manifest, capture, errors } = await workspace(t);
    const file = path.join(root, "services.json");
    let writes = 0,
      reviews = 0;
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.pathname === "/review") reviews++;
      if (url.pathname === "/apply") writes++;
    });
    await btn("Create service").click();
    await label("Service name").fill("sales");
    await label("First module").fill("orders");
    await btn("Continue").click();
    await label("Local port").fill("3711");
    await page.route("**/review", (route) => route.abort(), { times: 1 });
    await btn("Review service").click();
    const error = page.getByText(/Connection lost during review/);
    await error.waitFor();
    assert.ok(await error.evaluate((el) => document.activeElement === el));
    assert.equal(await label("Local port").inputValue(), "3711");
    await btn("Review service").click();
    await btn("Create sales").waitFor({ timeout: 45000 });
    await page.reload();
    await page.getByText(/Run the review again/).waitFor();
    assert.equal(page.url(), route("&task=create-service&step=configuration"));
    assert.equal(reviews, 2);
    assert.equal(writes, 0);
    await btn("Review service").click();
    await btn("Create sales").waitFor({ timeout: 45000 });
    fs.appendFileSync(file, "\n");
    await btn("Create sales").click();
    await page.getByText(/changed on disk/).waitFor();
    assert.equal(writes, 1);
    assert.equal(manifest().length, 2);
    await btn("Done").click();
    assert.equal(await label("Service name").inputValue(), "sales");
    await page.reload();
    await page.getByRole("heading", { name: "Check your draft" }).waitFor();
    await capture("changed-source");
    await btn("Review draft").click();
    assert.equal(await label("First module").inputValue(), "orders");
    await btn("Continue").click();
    assert.equal(await label("Local port").inputValue(), "3711");
    await btn("Review service").click();
    await btn("Create sales").click({ timeout: 45000 });
    await btn("Done").click();
    assert.equal(writes, 2);
    const added = manifest().filter((s) => s.name === "sales");
    assert.equal(added.length, 1);
    assert.deepEqual(added[0].owns, ["orders"]);
    assert.equal(added[0].port, 3711);
    assert.deepEqual(errors, []);
  },
);

test(
  "workspace detail opens only the selected module and returns from guided setup to the filtered service",
  { timeout: 120000 },
  async (t) => {
    const { page, route, btn, heading, label, capture, errors } = await workspace(t);
    const search = label("Find services");
    await search.fill("supplier");
    await btn("Set up vendors").press("Enter");
    const detail = heading("Set up vendors");
    await detail.waitFor();
    await capture("vendor-detail");
    const module = btn("Open module supplier");
    assert.equal(await module.count(), 1, "The service should link directly to its module");
    assert.equal(await btn("Open module product").count(), 0);
    await module.press("Enter");
    await page.waitForURL(/view=module&module=supplier/);
    assert.ok(new URL(page.url()).hash !== new URL(route("")).hash);
    await heading("supplier").waitFor();
    await btn("All services").click();
    await detail.waitFor();
    assert.ok(await module.evaluate((el) => document.activeElement === el));
    await btn("Guided setup").click();
    await page.waitForURL(/view=setup/);
    await btn("All services").click();
    await detail.waitFor();
    assert.ok(await btn("Guided setup").evaluate((el) => document.activeElement === el));
    await btn("Back to services").click();
    await heading("Service workspace").waitFor();
    assert.equal(await search.inputValue(), "supplier");
    assert.ok(await btn("Set up vendors").evaluate((el) => document.activeElement === el));
    assert.deepEqual(errors, []);
  },
);

test(
  "workspace IAM stays on its own draft page and asks only once before a project switch",
  { timeout: 70000 },
  async (t) => {
    const { page, route, btn, manifest, capture, size, errors } = await workspace(t);
    await btn("Identity & access").click();
    assert.equal(page.url(), route("&task=setup-iam&step=placement"));
    assert.ok(
      await page.evaluate(() => history.state.workspaceParent),
      "The sidebar must retain a workspace return entry",
    );
    await btn("Embedded").press("ArrowRight");
    assert.equal(await btn("Standalone").getAttribute("aria-pressed"), "true");
    await btn("Continue").click();
    await page.getByLabel("Local port").fill("3421");
    const original = page.url();
    await btn("Identity & access").click();
    assert.equal(page.url(), original);
    assert.equal(await page.locator("dialog[open]").count(), 0);
    await btn("Back").click();
    await btn("Standalone").press("ArrowLeft");
    await btn("Continue").click();
    await btn("Service · catalog").press("Enter");
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await btn("Service · vendors").waitFor();
    await btn("Back").click();
    await btn("Standalone").click();
    await btn("Continue").click();
    assert.equal(await page.getByLabel("Local port").inputValue(), "3421");
    await btn("Back").click();
    await btn("Embedded").click();
    await size(320);
    await page.emulateMedia({ forcedColors: "active" });
    const placement = btn("IAM placement · Embedded");
    await placement.scrollIntoViewIfNeeded();
    assert.equal(await page.locator(".workspace-placement button:visible").count(), 1);
    assert.ok(await placement.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await placement.press("Enter");
    await capture("iam-placement-320");
    const options = page.getByRole("listbox", { name: "IAM placement" }).getByRole("option");
    assert.deepEqual(await options.allTextContents(), ["Embedded", "Standalone"]);
    assert.equal(await options.first().getAttribute("aria-selected"), "true");
    await page.keyboard.press("End");
    await page.keyboard.press("Escape");
    assert.ok(await placement.evaluate(el => el === document.activeElement));
    await btn("Continue").click();
    await btn("Service · vendors").waitFor();
    await size(1440, false);
    await btn("All services").click();
    await btn("Keep editing").click();
    await btn("Service · vendors").waitFor();
    await btn(/^Switch project · .+/).click();
    await btn("All projects").click();
    assert.equal(await page.locator("dialog[open]").count(), 1);
    await btn("Discard changes").press("Enter");
    await page.waitForURL(/view=projects/);
    assert.equal(await page.locator("dialog[open]").count(), 0);
    assert.equal(manifest().length, 2);
    assert.deepEqual(errors, []);
  },
);
