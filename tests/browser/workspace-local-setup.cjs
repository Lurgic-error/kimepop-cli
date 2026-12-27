const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { randomBytes } = require("node:crypto");
const { browserType } = require("./fixture-engine.cjs");
const linked = require("../workspace-links-fixture.cjs");

test(
  "review the selected services and configure only the intended local owner",
  {
    timeout: 210000,
  },
  async (t) => {
    const { KP_AXE: axe, KP_EVIDENCE: evidence } = process.env;
    const app = await linked(t, process.env.KIMEPOP_GO ? "go" : "node");
    const secret = randomBytes(48).toString("hex");
    process.env.JWT_SECRET = secret;
    process.env.DATABASE_URL = "fixturePrivate.db";
    const { revision } = await app.call("read");
    const settings = async (name) => {
      const { session } = await app.request("/service", { revision, name });
      return app.request("/settings", { action: "read" }, 200, session);
    };
    const billing = await settings("invoicing");
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(14000);
    const errors = [],
      calls = [],
      operations = [];
    page.on("pageerror", (error) => errors.push(error.name));
    page.on("request", (req) => {
      if (req.url() === app.origin + "/service" && req.method() === "POST")
        calls.push(req.postDataJSON().verb);
      if (req.url() === app.origin + "/operations" && req.method() === "POST")
        operations.push(req.postDataJSON().action);
    });
    if (axe) await page.addInitScript({ path: axe });
    const by = (role, name, parent = page) => parent.getByRole(role, { name, exact: true }).first();
    const button = (name, parent) => by("button", name, parent);
    const focused = async (control) => {
      await control.waitFor();
      assert.ok(await control.evaluate((node) => node === document.activeElement));
    };
    const task = button("Local setup");
    const dialog = by("dialog", "Local setup");
    const search = by("searchbox", "Find a service");
    const setup = async () => {
      await task.press("Enter");
      await button("Environment for orders", dialog).waitFor();
    };
    const inspect = async (name, width, theme = "light", large = false) => {
      await page.setViewportSize({ width, height: 890 });
      await page.emulateMedia({
        colorScheme: theme === "dark" ? "dark" : "light",
        forcedColors: theme === "forced" ? "active" : "none",
      });
      await page.evaluate((big) => (document.documentElement.style.fontSize = big ? "200%" : ""), large);
      const result = await page.evaluate(async (scan) => {
        const root = document.querySelector("dialog[open]") || document.querySelector(".ws-ops");
        const overflow = [
          ...document.querySelectorAll(
            "html,body,#editor,#module,.ws-ops,.ws-ops header,.ws-ops .ws-buttons,dialog[open],dialog[open] .body,dialog[open] footer,.ws-local-actions,.ws-ops button,dialog[open] button",
          ),
        ]
          .filter((node) => node.clientWidth && node.scrollWidth > node.clientWidth + 1)
          .map((node) => [node.className, node.clientWidth, node.scrollWidth]);
        const mismatches = [];
        for (const group of document.querySelectorAll(
          ".ws-ops header .ws-buttons,dialog[open] .ws-local-actions,dialog[open] footer",
        )) {
          const rows = new Map();
          for (const el of group.querySelectorAll("button")) {
            const { top, height } = el.getBoundingClientRect();
            if (rows.has(top) && rows.get(top) !== height) mismatches.push(group.className);
            rows.set(top, height);
          }
        }
        const violations = scan
          ? (
              await window.axe.run(root, {
                runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
              })
            ).violations.map((v) => v.id)
          : [];
        return { overflow, mismatches, violations };
      }, Boolean(axe));
      assert.deepEqual(result, { overflow: [], mismatches: [], violations: [] }, name);
      const exposed = await page.evaluate(
        () => document.body.innerText + JSON.stringify(localStorage) + JSON.stringify(sessionStorage),
      );
      assert.ok(
        !exposed.includes(secret) && !exposed.includes("fixturePrivate.db"),
        "Keep service values private",
      );
      if (evidence) await page.screenshot({ path: path.join(evidence, name + ".png") });
    };
    await page.goto(app.origin + "/?view=workspace&task=operations#project=" + app.token);
    await search.waitFor();
    assert.equal(await task.count(), 1, "Development should expose Local setup in the Services header");
    assert.ok(await task.isDisabled());
    await button("Service").click();
    await button("Select visible").click();
    await search.fill("orders");
    await inspect("roster-1440", 1440);
    await setup();
    await dialog.getByText(/1 outside the current filter/).waitFor();
    assert.equal(await button("Connections for invoicing", dialog).count(), 1);
    assert.equal(
      await button("Extensions for invoicing", dialog).count(),
      1,
      "Each service should link to its own package manager",
    );
    const missingPackages = (await dialog.getByText(/Generated packages missing/).count()) > 0;
    await inspect("setup-1440", 1440);
    await inspect("setup-768", 768, "forced");
    await inspect("setup-320", 320, "dark", true);
    const control = button("Server for invoicing", dialog);
    await control.focus();
    await control.scrollIntoViewIfNeeded();
    await focused(control);
    assert.ok(
      await control.evaluate((b) => {
        const r = b.getBoundingClientRect();
        return b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      }),
    );
    await inspect("setup-320-footer", 320, "dark", true);
    await page.keyboard.press("Escape");
    await focused(task);
    assert.equal(await search.inputValue(), "orders");
    await setup();
    await dialog.getByText(/1 outside the current filter/).waitFor();
    const beforeClose = calls.length;
    await button("Close", dialog.locator("footer")).click();
    await dialog.waitFor({ state: "hidden" });
    await focused(task);
    assert.equal(await search.inputValue(), "orders");
    assert.equal(new URL(page.url()).searchParams.get("view"), "workspace");
    assert.ok(await by("checkbox", "Select orders").isChecked());
    assert.ok(!calls.slice(beforeClose).includes("openSetup"));
    await inspect("roster-320", 320, "dark", true);
    await inspect("roster-768", 768);

    // A failed read has no result to act on. Refresh explicitly and ensure
    // the same visible and filtered owners are covered.
    await page.route("**/service", (route) => route.abort("failed"), { times: 1 });
    await task.click();
    await dialog.getByText("Review unavailable", { exact: true }).waitFor();
    assert.equal(await button("Server for orders", dialog).count(), 0);
    await button("Refresh review", dialog).click();
    await button("Server for orders", dialog).waitFor();
    await button("Connections for invoicing", dialog).waitFor();
    // Delay a real, successful handoff response until the drawer has closed.
    // An old response must never navigate away from a new task.
    let resume;
    const hold = new Promise((resolve) => {
      resume = resolve;
    });
    await page.route(
      "**/service",
      async (route) => {
        const result = await route.fetch();
        await hold;
        await route.fulfill({ response: result });
      },
      { times: 1 },
    );
    const ready = page.waitForResponse(
      (r) => r.url().endsWith("/service") && r.request().postDataJSON().verb === "openSetup",
    );
    await button("Server for orders", dialog).click();
    await dialog.getByText("Checking the service", { exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await focused(task);
    resume();
    assert.ok((await ready).ok());
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
    await focused(task);
    assert.equal(new URL(page.url()).searchParams.get("view"), "workspace");
    assert.equal(await search.inputValue(), "orders");

    await setup();
    process.env.APP_ENV = "staging";
    await button("Environment for orders", dialog).click();
    await dialog
      .getByRole("alert")
      .getByText(/changed|again/)
      .first()
      .waitFor();
    assert.equal(new URL(page.url()).searchParams.get("view"), "workspace");
    assert.equal(await button("Environment for orders", dialog).count(), 0);
    await inspect("stale", 768);
    await button("Refresh review", dialog).click();
    await dialog
      .getByText(/development setting/i)
      .first()
      .waitFor();
    process.env.APP_ENV = "development";
    await button("Refresh review", dialog).click();
    await button("Environment for orders", dialog).waitFor();
    await button("Environment for orders", dialog).press("Enter");
    const prefix = page.getByLabel("API prefix", { exact: true });
    await prefix.waitFor();
    assert.equal(new URL(page.url()).searchParams.get("view"), "environment");
    await prefix.fill("/orders-local");
    await button("Review settings").click();
    await button("Save settings").click();
    await page.getByText("Settings saved", { exact: true }).waitFor();
    assert.equal((await settings("orders")).values.API_PREFIX, "/orders-local");
    assert.deepEqual(await settings("invoicing"), billing);
    await page.goBack();
    await focused(button("Manage orders"));
    assert.equal(await search.inputValue(), "orders");
    assert.equal(await page.locator('th[aria-sort="descending"]').count(), 1);
    await setup();
    await dialog
      .getByText(/Local overrides/)
      .first()
      .waitFor();
    await inspect("saved", 1440);
    await button("Connections for invoicing", dialog).click();
    await page.waitForURL((url) => url.searchParams.get("view") === "connections");
    await by("heading", "Database connections").waitFor();
    const token = new URL(page.url()).hash.slice("#project=".length);
    assert.equal((await app.request("/project", {}, 200, token)).design.name, "invoicing");
    await page.goBack();
    await focused(search);
    assert.equal(await search.inputValue(), "orders");
    const orders = await settings("orders");
    await setup();
    await button("Environment for invoicing", dialog).click();
    await prefix.waitFor();
    assert.notEqual(await prefix.inputValue(), "/orders-local");
    await prefix.fill("/invoicing-local");
    await button("Review settings").click();
    await button("Save settings").click();
    await page.getByText("Settings saved", { exact: true }).waitFor();
    assert.equal((await settings("invoicing")).values.API_PREFIX, "/invoicing-local");
    assert.deepEqual(await settings("orders"), orders);
    await page.goBack();
    await focused(search);
    assert.equal(await search.inputValue(), "orders");
    await setup();
    assert.equal(await dialog.getByText(/Local overrides/).count(), 2);
    await button("Server for orders", dialog).click();
    await page.waitForURL((url) => url.searchParams.get("view") === "server");
    await by("heading", "Local server").waitFor();
    const owner = new URL(page.url()).hash.slice("#project=".length);
    assert.equal((await app.request("/project", {}, 200, owner)).design.name, "orders");
    if (missingPackages) {
      await button("Review install").click();
      const review = page.locator("dialog[open]").last();
      await button("Install dependencies", review).waitFor();
      assert.match(await review.innerText(), /orders/);
      assert.match(await review.innerText(), /better-sqlite3/);
      if (evidence) await page.screenshot({ path: path.join(evidence, "node-package-review.png") });
      await page.keyboard.press("Escape");
    }
    await page.goBack();
    await focused(button("Manage orders"));
    assert.equal(await search.inputValue(), "orders");
    await setup();
    await button("Extensions for invoicing", dialog).click();
    await page.waitForURL((url) => url.searchParams.get("view") === "plugins");
    const grant = new URL(page.url()).hash.slice("#project=".length);
    const selected = await app.request("/project", {}, 200, grant);
    assert.equal(selected.design.name, "invoicing");
    if (selected.design.runtime === "go") {
      await button("Install ledger").click();
      const plan = page.locator("dialog[open]").last();
      await button("Install package", plan).waitFor();
      assert.match(await plan.innerText(), /internal\/addons\/ledger\//);
      if (evidence) await page.screenshot({ path: path.join(evidence, "go-package-review.png") });
      await page.keyboard.press("Escape");
      assert.ok(operations.includes("reviewPackage"));
    }
    assert.ok(!operations.some((v) => ["installPackages", "extension", "start"].includes(v)));
    assert.equal((await app.call("read")).revision, revision);
    await page.goBack();
    await focused(search);
    for (const [from, to] of [
      ["Development", "Testing"],
      ["Testing", "Staging"],
      ["Staging", "Production"],
    ]) {
      await button("Environment · " + from).click();
      await by("option", to).press("Enter");
      await button("Environment · " + to).waitFor();
      assert.equal(await task.count(), 0);
    }
    assert.ok(calls.includes("openSetup"));
    assert.ok(!calls.some((verb) => ["plan", "commit", "profile"].includes(verb)));
    assert.deepEqual(await app.call("read").then((s) => s.recent), []);
    await button("Environment · Production").click();
    await by("option", "Development").press("Enter");
    await button("Select visible").click();
    await setup();
    const service = path.join(app.root, "services", "invoicing");
    const oldOwner = path.join(path.dirname(app.root), "old-invoicing");
    fs.renameSync(service, oldOwner);
    fs.cpSync(oldOwner, service, { recursive: true });
    await button("Server for orders", dialog).click();
    await dialog.waitFor({ state: "hidden" });
    await focused(button("Reload workspace"));
    assert.equal(new URL(page.url()).searchParams.get("view"), "workspace");
    assert.equal(await task.count(), 0);
    await inspect("ownership-changed", 768);
    assert.deepEqual(errors, []);
  },
);
