const { browserType } = require("./fixture-engine.cjs");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const assert = require("node:assert/strict");
const { fixture } = require("../fixtures/database-review.cjs");
const gui = require("../../gui/server");

test(
  "Back restores the filtered source plan, page, expansion and focus, never a live comparison or an obsolete operation",
  {
    skip: !process.env.KIMEPOP_GO,
    timeout: 120000,
  },
  async (t) => {
    const { root } = fixture(t, "go", "comparison");
    const home = process.env.KIMEPOP_GUI_HOME;
    process.env.KIMEPOP_GUI_HOME = path.join(path.dirname(root), "private");
    t.after(() => {
      if (home === undefined) delete process.env.KIMEPOP_GUI_HOME;
      else process.env.KIMEPOP_GUI_HOME = home;
    });
    const server = await gui({ port: "0", chooseFolder: async () => root });
    t.after(() => server.close());
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({
      viewport: { width: 1120, height: 780 },
      colorScheme: "light",
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(22000);
    const calls = [],
      errors = [];
    page.on("pageerror", (e) => errors.push(e.name));
    page.on("request", (r) => {
      const route = new URL(r.url()).pathname;
      if (r.method() !== "POST" || !(route.startsWith("/fields/") || route === "/database")) return;
      const d = r.postDataJSON();
      calls.push([route, d.action || d.fileOnly]);
    });
    const shot = async (name) => {
      if (process.env.KP_EVIDENCE)
        await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "review-return-" + name + ".png") });
    };
    const b = (name, scope = page) => scope.getByRole("button", { name, exact: true }).first();
    const select = async (name, value) => {
      await page.getByRole("button", { name: new RegExp("^" + name + " · ") }).click();
      await page.getByRole("option", { name: value, exact: true }).click();
    };
    const dialog = page.locator("dialog[open]").last();
    const query = dialog.getByRole("searchbox", { name: "Search operations" });
    const list = dialog.getByRole("list", { name: "Affected items" });
    await page.goto("http://127.0.0.1:" + server.address().port + "/");
    for (const item of [
      "Open project",
      "Choose folder…",
      "Console",
      "Database connections",
      "Prepare offline revision",
    ])
      await b(item).click();
    const safety = dialog.locator(".revision-safety");
    await safety.locator("summary").press("Enter");
    assert.ok(await safety.evaluate((el) => el.open));
    await query.fill("crm");
    await select("Operation", "Create index");
    await select("Group operations", "Group by origin");
    await select("Sort operations", "By module");
    await b("Next operations").press("Enter");
    const row = list.locator("li[data-index]").last();
    await row.locator("summary").press("Enter");
    const target = row.getByRole("button", { name: /^Open / });
    const moduleName = (await target.innerText()).trim().slice(5);
    assert.match(moduleName, /^crm[A-Z]/);
    const label = await row.locator("summary").innerText();
    await target.focus();
    await target.scrollIntoViewIfNeeded();
    const positions = () =>
      page.evaluate(() =>
        [".operation-review ul", "dialog[open] .body", "dialog[open]"].map(
          (s) => document.querySelector(s).scrollTop,
        ),
      );
    const top = await positions();
    assert.ok(top.some((t) => t > 0));
    await shot("start");
    const visit = async () => {
      await target.press("Enter");
      await page.waitForURL((u) => u.searchParams.get("module") === moduleName);
      assert.equal(await page.locator("dialog[open]").count(), 0);
      await page.goBack();
      await page.waitForURL((u) => u.searchParams.get("view") === "connections");
    };
    await visit();
    await query.waitFor({ timeout: 9000 });
    assert.equal(await query.inputValue(), "crm");
    assert.ok(await safety.evaluate((el) => el.open), "Keep the recovery explanation open on Back");
    for (const label of [
      "Operation · Create index",
      "Group operations · Group by origin",
      "Sort operations · By module",
    ])
      await b(label, dialog).waitFor();
    assert.match(await dialog.innerText(), /Page 2 of 2/);
    assert.equal(await row.locator("summary").innerText(), label);
    assert.ok(await row.locator("details").evaluate((s) => s.open));
    await page.waitForFunction(() => document.activeElement.closest?.(".operation-review button"));
    assert.ok(await target.evaluate((s) => s === document.activeElement));
    assert.deepEqual(await positions(), top);
    assert.equal(
      await page.evaluate(() =>
        /CREATE INDEX|Group by origin|Create index/i.test(JSON.stringify(history.state)),
      ),
      false,
    );
    await shot("back");

    fs.writeFileSync(path.join(root, "concurrent-note.txt"), "Saved in another editor\n", { flag: "wx" });
    await visit();
    await dialog.getByText(/project changed/i).waitFor();
    assert.equal(await row.count(), 0);
    assert.equal(await dialog.getByRole("button", { name: "Check again", exact: true }).count(), 0);
    assert.ok(await dialog.getByRole("button", { name: "Reload project", exact: true }).isVisible());
    await shot("stale");
    await page.keyboard.press("Escape");
    await page.reload();
    await b("Prepare offline revision").waitFor();
    assert.equal(await page.locator("dialog[open]").count(), 0);
    assert.equal(calls.filter(([r]) => r === "/fields/revision").length, 3);
    assert.deepEqual(
      calls.filter(([r, v]) => (r === "/fields/revision" ? v !== true : r !== "/database" || v !== "read")),
      [],
    );
    assert.ok(!fs.existsSync(path.join(root, "migrations")));
    assert.deepEqual(errors, []);
  },
);
