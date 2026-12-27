const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const { fixture } = require("../fixtures/module-regeneration.cjs");

test(
  "Go specification tools preview the saved service, preserve identity and reconcile a lost write",
  { timeout: 165000 },
  async (t) => {
    const f = fixture(t, true);
    const source = path.join(f.root, f.filename("product"));
    const original = JSON.parse(fs.readFileSync(source));
    delete original.specVersion;
    fs.writeFileSync(source, JSON.stringify(original));
    const { origin, session } = await f.launch();
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 930 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(25000);
    const reviews = [],
      errors = [],
      applies = [],
      lookups = [];
    page.on("pageerror", (e) => errors.push(e.name));
    page.on("request", (r) => {
      const url = new URL(r.url());
      if (url.pathname === "/review") reviews.push(r.postDataJSON());
      if (url.pathname === "/apply") applies.push(r.postDataJSON().id);
      if (url.pathname === "/apply/status") lookups.push(r.postDataJSON().id);
    });
    const button = (name, within = page) => within.getByRole("button", { name, exact: true }).first();
    const tools = page.getByRole("dialog", { name: "Project tools", exact: true });
    const target = button("Project tools");
    const fmt = button("Format specifications", tools);
    const migrate = button("Add specification versions", tools);
    const dialog = page.locator("dialog.source-review[open]");
    const shot = async (label) => {
      if (process.env.KP_EVIDENCE)
        await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, label + ".png") });
    };
    const show = async () => {
      await target.press("Enter");
      await tools.waitFor();
    };
    await page.goto(origin + "/?view=overview#project=" + session);
    await show();
    if (!(await fmt.count())) await shot("before");
    assert.equal(await fmt.count(), 1, "Format saved Go specifications");
    assert.equal(await migrate.count(), 1, "Add the version to older saved Go specifications");
    const group = tools.getByRole("group", { name: "Saved Go specifications", exact: true });
    assert.equal(await group.getByRole("button").count(), 2);
    for (const [width, theme, size] of [
      [1440, "light", 100],
      [768, "dark", 100],
      [320, "dark", 200],
    ]) {
      await page.setViewportSize({ width, height: width === 320 ? 700 : 930 });
      await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
      await page.evaluate((p) => (document.documentElement.style.fontSize = p + "%"), size);
      await migrate.scrollIntoViewIfNeeded();
      await shot("tools-" + width);
      assert.ok(
        await tools.evaluate((el) => {
          const nodes = [el, ...el.querySelectorAll("header,.body,button")];
          const buttons = [...el.querySelectorAll(".body button")].map((b) => b.getBoundingClientRect());
          return (
            nodes.every((n) => n.scrollWidth <= n.clientWidth + 1) &&
            buttons.every(
              (a) =>
                a.height >= 44 && buttons.every((b) => Math.abs(a.top - b.top) > 1 || a.height === b.height),
            )
          );
        }),
        "Project tools and its controls fit at " + width,
      );
    }
    await page.setViewportSize({ width: 1440, height: 930 });
    await page.evaluate(() => (document.documentElement.style.fontSize = "100%"));
    await fmt.press("Enter");
    await button("Format files", dialog).waitFor();
    assert.match(await dialog.innerText(), /product\.spec\.json/);
    assert.doesNotMatch(await dialog.innerText(), /Offline delta unavailable|Design changes|^null$/m);
    assert.equal(await page.locator('dialog[aria-label="Project tools"][open]').count(), 1);
    assert.equal(await tools.isVisible(), false, "only the active review is visible");
    assert.deepEqual(Object.keys(reviews[0]).sort(), ["revision", "task"]);
    assert.equal(reviews[0].task, "fmt");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.ok(await fmt.evaluate((b) => b === document.activeElement));
    assert.equal(fs.readFileSync(source, "utf8"), JSON.stringify(original));
    assert.equal(applies.length, 0);
    await migrate.click();
    const action = button("Add versions", dialog);
    await action.waitFor();
    assert.match(await dialog.innerText(), /specVersion/);
    assert.deepEqual(Object.keys(reviews[1]).sort(), ["revision", "task"]);
    assert.equal(reviews[1].task, "spec-migrate");
    assert.equal(reviews[1].revision, reviews[0].revision);
    assert.ok((await dialog.locator(".files li").count()) >= 1);
    const product = dialog.locator(".files details").filter({ hasText: "product.spec.json" });
    await product.locator("summary").press("Enter");
    assert.match(await product.locator("pre").innerText(), /specVersion/);
    await shot("diff");
    await product.locator("summary").press("Enter");
    for (const [width, colorScheme, forcedColors, size] of [
      [1440, "light", "none", 100],
      [768, "dark", "none", 100],
      [768, "light", "active", 100],
      [320, "dark", "none", 200],
    ]) {
      await page.setViewportSize({ width, height: width === 320 ? 700 : 930 });
      await page.emulateMedia({ colorScheme, forcedColors, reducedMotion: "reduce" });
      await page.evaluate((p) => (document.documentElement.style.fontSize = p + "%"), size);
      await action.scrollIntoViewIfNeeded();
      await shot("version-" + width + "-" + (forcedColors === "active" ? "forced" : colorScheme));
      assert.ok(
        await dialog.evaluate((el) => {
          const actions = [...el.querySelectorAll("footer button")].filter((b) => b.offsetHeight);
          return (
            el.scrollWidth <= el.clientWidth + 1 &&
            el.querySelector(".body").scrollWidth <= el.querySelector(".body").clientWidth + 1 &&
            actions.length === 2 &&
            actions[0].offsetHeight === actions[1].offsetHeight &&
            actions.every(
              (b) => b.scrollWidth <= b.clientWidth + 1 && b.getBoundingClientRect().right <= innerWidth,
            )
          );
        }),
        "the review fits and equal-height actions stay reachable at " + width,
      );
    }
    await page.route(
      "**/apply",
      async (route) => {
        const result = await route.fetch();
        assert.equal(result.status(), 200);
        await route.abort();
      },
      { times: 1 },
    );
    await action.click();
    await button("Check status", dialog).waitFor();
    assert.equal(await tools.count(), 0);
    await shot("unknown");
    assert.equal(JSON.parse(fs.readFileSync(source)).specVersion, 1);
    await page.reload();
    await dialog.getByText("Changes applied", { exact: true }).waitFor();
    await shot("recovered");
    await button("Done", dialog).click();
    assert.equal(applies.length, 1);
    assert.deepEqual(lookups, applies);
    // The 320px layout collapses the rail. Take the visible settings route.
    await button("Manage project").click();
    await page.waitForURL((url) => url.searchParams.get("view") === "project-settings");
    await show();
    await migrate.click();
    await dialog.getByText("Every specification has a version.", { exact: true }).waitFor();
    assert.equal(await button("Add versions", dialog).count(), 0);
    assert.equal(applies.length, 1);
    await button("Done", dialog).click();
    await fmt.press("Enter");
    await dialog.getByText("Every specification is formatted.", { exact: true }).waitFor();
    assert.equal(await button("Format files", dialog).count(), 0);
    await button("Done", dialog).click();
    await page.keyboard.press("Escape");
    assert.equal(applies.length, 1);
    assert.equal(errors.length, 0);
  },
);

test(
  "Go specification previews ignore closed dialogs, publish only the reviewed copy and reject stale originals",
  { timeout: 165000 },
  async (t) => {
    const f = fixture(t, true);
    const source = path.join(f.root, f.filename("product"));
    const original = JSON.stringify(JSON.parse(fs.readFileSync(source)));
    fs.writeFileSync(source, original);
    const folder = path.join(f.home, "copies");
    fs.mkdirSync(folder, { mode: 0o700 });
    const app = await require("../fixtures/source-history.cjs").host(f.root, async () => folder);
    t.after(app.close);
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1050, height: 810 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(25000);
    const errors = [],
      writes = [];
    page.on("pageerror", (e) => errors.push(e.name));
    page.on("request", (r) => {
      const route = new URL(r.url()).pathname;
      if (route === "/apply" || route === "/apply/copy") writes.push([route, r.postDataJSON().id]);
    });
    const b = (name) => page.getByRole("button", { name, exact: true }).first();
    const dialog = page.locator("dialog.source-review[open]");
    const shot = async (label) => {
      if (process.env.KP_EVIDENCE)
        await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, label + ".png") });
    };
    const preview = async () => {
      const result = page.waitForResponse((r) => r.url().endsWith("/review"));
      await b("Format specifications").press("Enter");
      return (await result).json();
    };
    await page.goto(app.origin + "/?view=overview#project=" + app.session);
    await b("Project tools").press("Enter");
    assert.equal(await b("Format specifications").count(), 1);
    let finish;
    const held = new Promise((resolve) => {
      finish = resolve;
    });
    await page.route(
      "**/review",
      async (route) => {
        const response = await route.fetch();
        await held;
        await route.fulfill({ response });
      },
      { times: 1 },
    );
    const pending = preview();
    await dialog.waitFor();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    finish();
    await pending;
    assert.equal(await dialog.count(), 0);
    assert.deepEqual(writes, []);
    await page.route(
      "**/review",
      async (route) => {
        const response = await route.fetch();
        await route.fulfill({
          response,
          json: { ...(await response.json()), specifications: "spec-migrate" },
        });
      },
      { times: 1 },
    );
    await preview();
    await dialog.getByRole("alert").waitFor();
    assert.equal(await b("Format files").count(), 0);
    assert.deepEqual(writes, []);
    await b("Close review").press("Enter");
    const plan = await preview();
    await b("Format files").waitFor();
    assert.equal(plan.copyAvailable, true);
    const check = page.getByRole("checkbox", { name: "Publish a separate copy", exact: true });
    await check.press("Space");
    await b("Publish copy").waitFor();
    assert.equal(await b("Format files").count(), 0);
    await shot("copy");
    await b("Publish copy").press("Enter");
    await dialog.getByText("Source copy ready", { exact: true }).waitFor();
    await b("Done").click();
    assert.deepEqual(writes, [["/apply/copy", plan.id]]);
    assert.equal(fs.readFileSync(source, "utf8"), original);
    const copied = fs.readFileSync(
      path.join(folder, "Kimepop-" + plan.id, "source", f.filename("product")),
      "utf8",
    );
    assert.notEqual(copied, original);
    assert.deepEqual(JSON.parse(copied), JSON.parse(original));
    await b("Project tools").click();
    const stale = await preview();
    f.change("supplier");
    const changed = fs.readFileSync(path.join(f.root, f.filename("supplier")), "utf8");
    await b("Format files").press("Enter");
    await dialog.getByText("Changes not applied", { exact: true }).waitFor();
    await shot("stale");
    assert.deepEqual(writes, [
      ["/apply/copy", plan.id],
      ["/apply", stale.id],
    ]);
    assert.equal(fs.readFileSync(source, "utf8"), original);
    assert.equal(fs.readFileSync(path.join(f.root, f.filename("supplier")), "utf8"), changed);
    await b("Keep editing").press("Enter");
    await b("Project tools").click();
    await b("Format specifications").click();
    await dialog.getByRole("alert").waitFor();
    assert.equal(await b("Format files").count(), 0);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await page.goto(app.origin + "/?view=fields&module=product#project=" + app.session);
    const field = page.locator("#module tbody input").first();
    await field.fill("unsavedName");
    await b("Project tools").click();
    assert.ok(await b("Format specifications").isDisabled());
    assert.ok(await b("Add specification versions").isDisabled());
    await shot("dirty");
    await page.keyboard.press("Escape");
    assert.equal(await field.inputValue(), "unsavedName");
    assert.equal(writes.length, 2);
    assert.deepEqual(errors, []);
  },
);

test("Node.js project tools retain source actions without Go specification controls", async (t) => {
  const f = fixture(t, false);
  const { origin, session } = await f.launch();
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 768, height: 900 }, reducedMotion: "reduce" });
  await page.goto(origin + "/?view=overview#project=" + session);
  await page.getByRole("button", { name: "Manage project", exact: true }).click();
  await page.getByRole("button", { name: "Project tools", exact: true }).first().click();
  const dialog = page.getByRole("dialog", { name: "Project tools", exact: true });
  await dialog.waitFor();
  for (const name of [
    "Regenerate modules",
    "Validate & export graph",
    "Source history",
    "Schema migration",
    "Backfill numbers",
  ])
    assert.equal(await dialog.getByRole("button", { name, exact: true }).count(), 1);
  assert.equal(await dialog.getByRole("button", { name: /specification/i }).count(), 0);
  if (process.env.KP_EVIDENCE)
    await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "node-tools.png") });
});
