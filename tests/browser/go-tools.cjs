const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const { fixture } = require("../fixtures/module-regeneration.cjs");
const initialize = require("../fixtures/go-init.cjs");
const enabled = { skip: !process.env.KIMEPOP_GUI_TEST_GO, timeout: 155000 };
const button = (area, name) => area.getByRole("button", { name, exact: true }).first();
async function setup(t) {
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(28000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.name));
  const shot = async (name) => {
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, name + ".png") });
  };
  const fit = async (dialog, label) => {
    for (const width of [1440, 768, 900, 320]) {
      await page.setViewportSize({ width, height: width === 320 ? 600 : 900 });
      await page.emulateMedia({
        colorScheme: width === 1440 ? "light" : "dark",
        forcedColors: width === 900 ? "active" : "none",
      });
      await page.evaluate((w) => (document.documentElement.style.fontSize = w === 320 ? "200%" : ""), width);
      await shot(label + "-" + width);
      if (label === "upgrade" && width === 320)
        assert.ok(
          await dialog
            .getByLabel("Find files")
            .evaluate((input) => input.getBoundingClientRect().bottom <= innerHeight),
          "A developer can start searching from the first narrow screen",
        );
      const bad = await dialog.evaluate((el) => {
        const items = [
          el,
          ...el.querySelectorAll("header,.body,footer,.body input,button,.go-tool-list"),
        ].filter((n) => n.getClientRects().length > 0);
        const invalid = items.filter(
          (n) =>
            n.scrollWidth > n.clientWidth + 1 ||
            n.getBoundingClientRect().right > innerWidth + 1 ||
            n.getBoundingClientRect().left < -1,
        );
        const buttons = [...el.querySelectorAll("footer button")].filter((n) => n.getClientRects().length);
        if (
          buttons.some(
            (n) =>
              n.getBoundingClientRect().bottom > innerHeight + 1 ||
              n.offsetHeight !== buttons[0].offsetHeight,
          )
        )
          invalid.push(buttons[0]);
        if (el.querySelector(".body").clientHeight < 75) invalid.push(el.querySelector(".body"));
        return invalid.map((n) => n.tagName + "." + n.className);
      });
      assert.deepEqual(bad, [], label + " fits at " + width);
    }
  };
  return { page, errors, fit, shot };
}

test(
  "Go source tools show a read-only upgrade report and recover an exact documentation refresh",
  enabled,
  async (t) => {
    const f = fixture(t, true);
    f.change("product");
    const original = fs.readFileSync(path.join(f.root, "docs/API.md"));
    const { session, origin } = await f.launch();
    const { page, errors, fit, shot } = await setup(t);
    const requests = [];
    page.on("request", (r) => {
      const url = new URL(r.url());
      if (["/source/upgrade-report", "/apply", "/apply/status", "/review"].includes(url.pathname))
        requests.push([url.pathname, r.postDataJSON()]);
    });
    await page.goto(origin + "/?view=overview#project=" + session);
    await button(page, "Project tools").press("Enter");
    const tools = page.getByRole("dialog", { name: "Project tools", exact: true });
    await tools.waitFor();
    const open = button(tools, "Upgrade report"),
      refresh = button(tools, "Refresh documentation");
    if (!(await open.count())) await shot("tools-before");
    assert.equal(await open.count(), 1, "Upgrade report available");
    assert.equal(await refresh.count(), 1, "Refresh documentation available");
    await open.press("Enter");
    const report = page.getByRole("dialog", { name: "Upgrade report", exact: true });
    const search = report.getByLabel("Find files");
    await search.waitFor();
    const contents = await report.innerText();
    assert.ok(contents.includes(f.authored) && contents.includes("docs/API.md"));
    await fit(report, "upgrade");
    await search.fill("No such path");
    await report.getByText("No matching files.", { exact: true }).waitFor();
    await search.fill("API.md");
    assert.ok(!(await report.innerText()).includes(f.authored));
    await page.keyboard.press("Escape");
    await report.waitFor({ state: "hidden" });
    assert.ok(await open.evaluate((e) => e === document.activeElement));
    assert.deepEqual(
      requests.map((r) => r[0]),
      ["/source/upgrade-report"],
    );
    assert.deepEqual(Object.keys(requests[0][1]), ["revision"]);
    await refresh.press("Enter");
    const dialog = page.locator("dialog.source-review[open]");
    const apply = button(dialog, "Refresh files");
    await apply.waitFor();
    assert.equal(await dialog.locator(".files li").count(), 3);
    assert.equal(requests[1][1].task, "docs");
    await fit(dialog, "docs");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.ok(await refresh.evaluate((e) => e === document.activeElement));
    assert.deepEqual(fs.readFileSync(path.join(f.root, "docs/API.md")), original);
    await refresh.click();
    await apply.waitFor();
    await page.route(
      "**/apply",
      async (route) => {
        const result = await route.fetch();
        assert.equal(result.status(), 200);
        await route.abort();
      },
      { times: 1 },
    );
    await apply.click();
    await button(dialog, "Check status").waitFor();
    await page.reload();
    await dialog.getByText("Changes applied", { exact: true }).waitFor();
    assert.ok(fs.readFileSync(path.join(f.root, "docs/API.md")).includes("memo"));
    assert.deepEqual(
      requests.filter((r) => r[0] === "/apply").map(([, r]) => r.id),
      requests.filter((r) => r[0] === "/apply/status").map(([, r]) => r.id),
    );
    assert.equal(requests.filter((r) => r[0] === "/apply").length, 1);
    await button(dialog, "Done").click();
    // The narrow layout collapses the project rail. Use its visible alternate entry.
    await button(page, "Manage project").click();
    await page.waitForURL((url) => url.searchParams.get("view") === "project-settings");
    await button(page, "Project tools").click();
    await refresh.click();
    await dialog.getByText("Documentation is up to date.", { exact: true }).waitFor();
    await button(dialog, "Done").click();
    f.change("supplier", "lateEdit");
    await open.click();
    await report.getByRole("alert").waitFor();
    assert.ok((await report.innerText()).includes("changed"));
    assert.deepEqual(errors, []);
  },
);

test("Node projects keep their generation tools and never offer the Go-only commands", enabled, async (t) => {
  const { session, origin } = await fixture(t, false).launch();
  const { page, errors } = await setup(t);
  await page.goto(origin + "/?view=overview#project=" + session);
  await button(page, "Project tools").click();
  const tools = page.getByRole("dialog", { name: "Project tools", exact: true });
  await tools.waitFor();
  assert.equal(await button(tools, "Upgrade report").count(), 0);
  assert.equal(await button(tools, "Refresh documentation").count(), 0);
  assert.equal(await button(tools, "Regenerate modules").count(), 1);
  assert.deepEqual(errors, []);
});

test(
  "Desktop initialization reviews one empty Go folder, keeps settings and recovers a saved response without replay",
  enabled,
  async (t) => {
    const host = await initialize(t);
    const { page, errors, fit, shot } = await setup(t);
    const actions = [];
    page.on("request", (r) => {
      if (r.url().endsWith("/go-init")) actions.push(r.postDataJSON().action);
    });
    const active = (name) => page.getByRole("dialog", { name, exact: true });
    const form = active("Initialize Go project");
    const review = active("Review Go project");
    await page.goto(host.origin);
    await button(page, "Open project").click();
    await button(page, "Choose folder…").waitFor();
    const trigger = button(page, "Initialize Go folder…");
    if (!(await trigger.count())) await shot("init-before");
    assert.equal(await trigger.count(), 1, "The native host offers Go initialization");
    await trigger.press("Enter");
    await button(form, "Cancel").click();
    await form.waitFor({ state: "hidden" });
    await trigger.waitFor();
    await trigger.press("Enter");
    const typed = async (from, to) => {
      await button(form, "Database · " + from).press("Enter");
      await form.getByRole("option", { name: to, exact: true }).click();
    };
    await typed("PostgreSQL", "MySQL");
    await form.getByRole("checkbox", { name: "Enterprise", exact: true }).check();
    const choose = button(form, "Choose empty folder…");
    assert.equal(await choose.isDisabled(), true);
    await form.getByText("Enterprise requires PostgreSQL or SQLite.", { exact: true }).waitFor();
    await typed("MySQL", "SQLite");
    assert.equal(await choose.isEnabled(), true);
    await button(form, "Cancel").press("Enter");
    await button(page, "Keep editing").click();
    await button(form, "Database · SQLite").waitFor();
    assert.deepEqual(actions, []);
    await page.keyboard.press("Escape");
    await button(page, "Keep editing").click();
    await button(form, "Database · SQLite").waitFor();
    host.select(null);
    await choose.click();
    await form.getByText("Folder selection cancelled.", { exact: true }).waitFor();
    host.select(host.root);
    await fit(form, "init-form");
    await choose.click();
    const create = button(review, "Create files");
    await create.waitFor();
    assert.ok((await review.innerText()).includes("catalogue"));
    assert.deepEqual(fs.readdirSync(host.root), []);
    await page.keyboard.press("Escape");
    await review.waitFor({ state: "hidden" });
    assert.ok(await form.getByRole("checkbox", { name: "Enterprise", exact: true }).isChecked());
    await button(form, "Database · SQLite").waitFor();
    await choose.click();
    await create.waitFor();
    await fit(review, "init-review");
    await page.route("**/go-init", async (route) => {
      if (route.request().postDataJSON().action !== "apply") return route.continue();
      const result = await route.fetch({ maxRetries: 0 });
      assert.equal(result.status(), 200);
      await route.abort();
    });
    await create.click();
    await button(page, "Check status").waitFor();
    await page.reload();
    await page.getByText("Go project initialized", { exact: true }).waitFor();
    await shot("init-recovered");
    assert.equal(actions.filter((a) => a === "apply").length, 1);
    assert.ok(actions.includes("status"));
    const config = JSON.parse(fs.readFileSync(path.join(host.root, "kimepop.json")));
    assert.equal(config.database, "sqlite");
    assert.equal(config.enterprise, true);
    await button(page, "Open initialized project").click();
    await page.waitForURL((url) => url.hash.startsWith("#project="));
    await button(page, "Manage project").waitFor();
    assert.ok((await page.locator("#editor").innerText()).includes("catalogue"));
    assert.deepEqual(errors, []);
  },
);

test("An unsent initialization can be withdrawn without creating the folder contents", enabled, async (t) => {
  const host = await initialize(t);
  const { page, errors } = await setup(t);
  let sends = 0;
  await page.goto(host.origin);
  await button(page, "Open project").click();
  await button(page, "Initialize Go folder…").click();
  await button(page, "Choose empty folder…").click();
  await button(page, "Create files").waitFor();
  await page.route("**/go-init", (route) => {
    if (route.request().postDataJSON().action === "apply") {
      sends++;
      return route.abort();
    }
    return route.continue();
  });
  await button(page, "Create files").click();
  await button(page, "Check status").click();
  await button(page, "Withdraw review").click();
  await page.getByText("Review withdrawn", { exact: true }).waitFor();
  assert.equal(sends, 1);
  assert.deepEqual(fs.readdirSync(host.root), []);
  assert.deepEqual(errors, []);
});
