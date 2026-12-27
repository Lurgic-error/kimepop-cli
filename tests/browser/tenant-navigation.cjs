// Keep the directory and its primary action usable with enlarged text.
// The two SQLite deployments exercise real routing without starting services.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const gui = require("../../gui/server");
const { browserType } = require("./fixture-engine.cjs");

test(
  "the compact tenant directory keeps new and existing tenants, tools and return paths reachable",
  { timeout: 240000 },
  async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-tenant-navigation-"));
    const old = process.env;
    process.env = {
      ...old,
      KIMEPOP_GUI_HOME: path.join(dir, "private"),
      AUTH_MODE: "dev",
      DATABASE_URL: path.join(dir, "unused.db"),
    };
    const root = path.join(dir, "catalog");
    t.after(() => {
      process.env = old;
      fs.rmSync(dir, { recursive: true, force: true });
    });
    const run = (cwd, ...args) =>
      execFileSync(process.execPath, [require.resolve("../../bin/cli"), ...args], {
        cwd,
        stdio: "pipe",
        timeout: 60000,
      });
    run(dir, "new", "catalog", "--db", "sqlite");
    run(root, "m", "product", "-f", "name:string!");
    const server = await gui({ port: "0", chooseFolder: async () => root });
    t.after(() => server.close());
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      reducedMotion: "reduce",
    });
    const page = await context.newPage();
    page.setDefaultTimeout(25000);
    const errors = [];
    page.on("pageerror", () => errors.push("Uncaught browser exception"));
    const button = (name, scope = page) => scope.getByRole("button", { name, exact: true }).last();
    const heading = page.locator("#heading");
    const editor = page.locator("#editor");
    const section = page
      .locator("section")
      .filter({ has: page.getByRole("heading", { name: /Tenant deployments/ }) })
      .last();
    const roster = page.getByRole("region", { name: "Tenant deployments", exact: true });
    const add = button("New tenant");
    const open = button("Open east");
    const field = page.getByLabel("Search Tenant deployments", { exact: true });
    const measure = async (control) =>
      control.evaluate((el) => {
        const r = el.getBoundingClientRect(),
          outer = document.querySelector("#editor").getBoundingClientRect();
        return {
          y: Math.round(r.top),
          bottom: Math.round(r.bottom),
          height: Math.round(r.height),
          visible:
            r.width > 0 &&
            r.height > 0 &&
            r.top >= outer.top &&
            r.bottom <= outer.bottom + 1 &&
            r.left >= outer.left - 1 &&
            r.right <= outer.right + 1 &&
            el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)),
        };
      });
    const capture = async (tag) => {
      if (process.env.KP_EVIDENCE)
        await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, tag + ".png") });
    };
    const sizes = [];
    const checkCompactHeader = async () => {
      // At large text sizes the section title is for screen readers. Keep its
      // reading position aligned with the single, full-width action.
      const title = section.getByRole("heading", { name: /Tenant deployments/ });
      const [label, action] = await Promise.all([title.boundingBox(), add.boundingBox()]);
      assert.ok(label && action);
      assert.ok(
        Math.abs(label.y + label.height / 2 - action.y - action.height / 2) <= 1,
        "The tenant directory heading and action must share a centreline",
      );
      assert.ok(
        await add.evaluate((button) => {
          const header = button.parentElement;
          const css = getComputedStyle(header);
          const available = header.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
          return Math.abs(available - button.getBoundingClientRect().width) <= 1;
        }),
        "The tenant action must fill the compact header",
      );
    };
    const resize = async (width, large = false, forced = false) => {
      await page.setViewportSize({ width, height: width <= 375 ? 700 : 900 });
      await page.emulateMedia({
        colorScheme: width === 1440 || width === 375 ? "light" : "dark",
        forcedColors: forced ? "active" : "none",
      });
      await page.evaluate((b) => {
        document.documentElement.style.fontSize = b ? "200%" : "";
      }, large);
      await editor.evaluate((e) => (e.scrollTop = 0));
      await page.evaluate(() => document.fonts.ready);
      const metrics = {
        width,
        large,
        forced,
        action: await measure(add),
        entry: await measure(open),
        console: await measure(button("Console", heading)),
        find: await measure(button("Find tool", heading)),
        server: await measure(button("Server", editor)),
      };
      sizes.push(metrics);
      await capture("directory-" + width + (large ? "-large" : "") + (forced ? "-forced" : ""));
      if (process.env.KP_EVIDENCE)
        fs.writeFileSync(
          path.join(process.env.KP_EVIDENCE, "geometry.json"),
          JSON.stringify(sizes, null, 2) + "\n",
        );
      assert.ok(metrics.action.visible, "New tenant must fit on the first screen at " + width);
      assert.ok(metrics.entry.visible, "Open east must fit on the first screen at " + width);
      for (const item of [metrics.console, metrics.find, metrics.server])
        assert.ok(item.visible, "Tool must be available without scrolling at " + width);
      assert.equal(metrics.console.height, metrics.find.height);
      if (width === 320 && large) await checkCompactHeader();
      assert.ok(
        await section.evaluate((el) =>
          [
            document.documentElement,
            document.querySelector("#editor"),
            el,
            ...el.querySelectorAll("button, th, td,.adm-table"),
          ].every((node) => node.scrollWidth <= node.clientWidth + 1),
        ),
        "No horizontal clipping at " + width,
      );
    };
    await page.goto("http://127.0.0.1:" + server.address().port + "/");
    await button("Open project").click();
    await button("Choose folder…").click();
    await button("Console").click();
    await page.locator('[data-view="tenants"]').first().click();
    await add.waitFor();
    await page.setViewportSize({ width: 320, height: 700 });
    await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
    await page.evaluate(() => document.fonts.ready);
    await roster.getByText(/No tenants yet/).waitFor();
    await capture("empty-320-large");
    await checkCompactHeader();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => (document.documentElement.style.fontSize = ""));
    for (const tenant of ["east", "west"]) {
      await add.click();
      const modal = page.getByRole("dialog", { name: "New tenant" });
      await modal.getByLabel("Tenant ID", { exact: true }).fill(tenant);
      await modal.getByLabel("Service purpose", { exact: true }).fill("orders");
      await modal.getByLabel("Tenant signing key", { exact: true }).evaluate((el, key) => {
        el.value = key;
        el.dispatchEvent(new Event("input", { bubbles: true }));
      }, randomBytes(38).toString("base64url"));
      await button("Review tenant").click();
      await button("Create tenant").click();
      await button("Open " + tenant).waitFor({ timeout: 80000 });
    }
    await page.reload();
    await open.waitFor();
    await resize(1440);
    await resize(768);
    await resize(375, true);
    await resize(320);
    await resize(320, true, true);
    await resize(320, true);
    await button("Find tool", heading).press("Enter");
    const palette = page.getByRole("dialog", { name: "Go to" });
    await palette.getByLabel("Search tools").fill("backup");
    await button("Backups & restore", palette).waitFor();
    await page.keyboard.press("Escape");
    await palette.waitFor({ state: "hidden" });
    assert.ok(await button("Find tool", heading).evaluate((e) => document.activeElement === e));
    await button("Server", editor).click();
    await page.waitForURL((url) => url.searchParams.get("view") === "server");
    await page.goBack();
    await open.waitFor();
    await button("Console", heading).press("Enter");
    await page.locator('[data-view="tenants"]').first().waitFor();
    await page.goBack();
    await open.waitFor();
    assert.equal(new URL(page.url()).searchParams.get("view"), "tenants");
    await page.keyboard.press("Control+k");
    await palette.waitFor();
    await page.keyboard.press("Escape");
    await add.press("Enter");
    const modal = page.getByRole("dialog", { name: "New tenant" });
    await modal.getByLabel("Tenant ID", { exact: true }).fill("another");
    await page.keyboard.press("Escape");
    await button("Keep editing", page.getByRole("dialog", { name: "Unsaved changes" })).click();
    assert.equal(await modal.getByLabel("Tenant ID", { exact: true }).inputValue(), "another");
    await page.keyboard.press("Escape");
    await button("Discard changes").click();
    await modal.waitFor({ state: "hidden" });
    await field.fill("missing");
    await roster.getByText(/No matching results/).waitFor();
    await field.fill("");
    const sort = button("Tenant", roster);
    await sort.press("Enter");
    await sort.press("Enter");
    assert.equal(await roster.locator("th[aria-sort]").getAttribute("aria-sort"), "descending");
    await field.fill("east");
    assert.equal(await button("Open west").count(), 0);
    await capture("search-east");
    await editor.evaluate((e) => (e.scrollTop = 140));
    const y = await editor.evaluate((e) => e.scrollTop);
    assert.ok(y > 0);
    await open.click();
    await page.getByText("Tenant · east", { exact: true }).first().waitFor();
    assert.equal(new URL(page.url()).searchParams.get("view"), "server");
    const deployment = new URL(page.url()).hash;
    await button("Console", heading).press("Enter");
    await page.waitForURL((url) => url.searchParams.get("view") === "console");
    await button("Server", page.locator("#top")).click();
    await page.waitForURL((url) => url.searchParams.get("view") === "server");
    assert.ok(new URL(page.url()).hash === deployment, "The header action stays in the same deployment");
    await page.getByText("Tenant · east", { exact: true }).first().waitFor();
    await button("Switch tenant").click();
    await open.waitFor();
    assert.equal(await field.inputValue(), "east");
    assert.equal(await roster.locator("th[aria-sort]").getAttribute("aria-sort"), "descending");
    await capture("returned");
    assert.ok(
      await open.evaluate((el) => document.activeElement === el),
      "Switch tenant restores focus to the original tenant",
    );
    assert.equal(await editor.evaluate((e) => e.scrollTop), y);

    // Change the filter while a real open request is in flight. On Back the
    // directory must explain the missing row, not focus a different tenant.
    await page.route("**/tenants", async (route) => {
      if (route.request().postDataJSON().action === "open") await field.fill("west");
      await route.continue();
    });
    await open.click();
    await page.getByText("Tenant · east", { exact: true }).first().waitFor();
    await page.goBack();
    await button("Open west").waitFor();
    await page.getByText("The previous tenant is no longer in this list.", { exact: true }).waitFor();
    assert.ok(await field.evaluate((el) => document.activeElement === el));
    assert.equal(await field.inputValue(), "west");
    assert.equal(await open.count(), 0);
    await capture("filtered-return");

    // A saved tenant link can be reopened in this tab from a different page.
    // Switching must target the directory that opened west, never that page.
    await page.unroute("**/tenants");
    const directory = page.url();
    await button("Open west").press("Enter");
    const west = page.getByText("Tenant · west", { exact: true }).first();
    await west.waitFor();
    const savedLink = page.url();
    await page.goto(new URL("/?view=projects", savedLink).href);
    await page.getByRole("heading", { name: "Projects", exact: true }).first().waitFor();
    await page.goto(savedLink);
    await west.waitFor();
    await button("Switch tenant").press("Enter");
    await page.waitForURL((url) => url.searchParams.get("view") !== "server");
    assert.ok(page.url() === directory, "Switch tenant must return to the originating project directory");
    await button("Open west").waitFor();
    assert.equal(await field.inputValue(), "west");
    assert.ok(await button("Open west").evaluate((el) => document.activeElement === el));
    assert.equal(await open.count(), 0);
    await capture("saved-link-return");

    // Direct visits in another tab have no verified parent in that tab.
    const direct = await context.newPage();
    direct.on("pageerror", () => errors.push("Uncaught direct-link exception"));
    await direct.goto(savedLink);
    await direct.getByText("Tenant · west", { exact: true }).first().waitFor();
    assert.equal(await button("Switch tenant", direct).count(), 0);
    await direct.goto(directory);
    await button("Open east", direct).click();
    await direct.getByText("Tenant · east", { exact: true }).first().waitFor();
    await button("Switch tenant", direct).waitFor();
    await direct.goto(savedLink);
    await direct.getByText("Tenant · west", { exact: true }).first().waitFor();
    assert.equal(
      await button("Switch tenant", direct).count(),
      0,
      "The east entry cannot act as the west directory",
    );
    assert.ok(
      await direct.evaluate(
        () => !Object.keys(sessionStorage).some((key) => key.startsWith("kimepop.tenant-entry.")),
      ),
      "Opening a tenant must not store a deployment session in its return marker",
    );
    await direct.close();
    assert.deepEqual(errors, []);
  },
);
