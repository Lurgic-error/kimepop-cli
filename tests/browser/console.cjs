const { browserType } = require("./fixture-engine.cjs");
const test = require("node:test"),
  assert = require("node:assert/strict");
const gui = require("../../gui/server");
test("the question mark shortcut is optional across projects and workspaces", async (t) => {
  const { origin, pick } = await require("../workspace-fixture.cjs")(t, "node");
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const failures = [];
  page.on("pageerror", (e) => failures.push(e.name));
  const key = (text) => page.keyboard.press(text);
  const option = page.getByRole("checkbox", { name: "Use ? for help", exact: true });
  const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  const visible = page.locator("dialog[open]");
  const closeHelp = async () => {
    await key("Escape");
    await visible.waitFor({ state: "hidden" });
  };
  const snapshot = async (label) => {
    assert.ok(await visible.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: require("node:path").join(process.env.KP_EVIDENCE, label + ".png") });
  };
  await page.goto(origin + "/?view=console");
  const search = page.getByPlaceholder("Find a tool");
  await search.press("?");
  assert.equal(await search.inputValue(), "?");
  assert.equal(await visible.count(), 0);
  await search.fill("");
  await page.getByRole("button", { name: "Guide", exact: true }).focus();
  await key("?");
  await help.waitFor();
  assert.equal(await option.count(), 1, "Provide an alternative to the single-key shortcut");
  assert.ok(await option.isChecked());
  await option.press("Space");
  assert.equal(await option.isChecked(), false);
  await snapshot("keyboard-help");
  await closeHelp();
  await page.reload();
  const guide = page.getByRole("button", { name: "Guide", exact: true });
  await guide.focus();
  await key("?");
  assert.equal(await visible.count(), 0);
  await key("Control+/");
  await help.waitFor();
  assert.equal(await option.isChecked(), false);
  const sibling = await page.context().newPage();
  sibling.setDefaultTimeout(6000);
  await sibling.setViewportSize({ width: 768, height: 820 });
  await sibling.emulateMedia({ forcedColors: "active" });
  await sibling.goto(origin + "/?view=overview");
  await sibling.getByRole("button", { name: "Project navigation" }).focus();
  await sibling.keyboard.press("Meta+/");
  const otherOption = sibling.getByRole("checkbox", { name: "Use ? for help", exact: true });
  await otherOption.waitFor({ timeout: 5000 });
  assert.equal(await otherOption.isChecked(), false);
  await otherOption.click();
  if (process.env.KP_EVIDENCE)
    await sibling.screenshot({
      path: require("node:path").join(process.env.KP_EVIDENCE, "keyboard-tablet.png"),
    });
  await page.getByRole("checkbox", { name: "Use ? for help", checked: true }).waitFor({ timeout: 2000 });
  await option.click();
  await sibling.getByRole("checkbox", { name: "Use ? for help", checked: false }).waitFor({ timeout: 2000 });
  await sibling.close();
  await closeHelp();
  assert.ok(await guide.evaluate((el) => document.activeElement === el));

  await page.goto(origin + "/?view=workspace#project=" + (await pick()));
  const workspace = page.getByRole("button", { name: "Workspace guide", exact: true });
  await workspace.focus();
  await key("?");
  assert.equal(await visible.count(), 0);
  await key("Control+/");
  await page.getByRole("dialog", { name: "Workspace guide" }).waitFor();
  await option.click();
  assert.ok(await option.isChecked());
  await closeHelp();
  await key("?");
  await page.getByRole("dialog", { name: "Workspace guide" }).waitFor();
  await closeHelp();
  await page.goto(origin + "/?view=overview");
  await page.setViewportSize({ width: 320, height: 540 });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  const menu = page.getByRole("button", { name: "Project navigation" });
  await menu.click();
  await visible.getByRole("button", { name: "Guide", exact: true }).click();
  await visible.getByText("Keyboard shortcuts", { exact: true }).click();
  await option.scrollIntoViewIfNeeded();
  assert.ok(await option.isChecked());
  await snapshot("keyboard-guide-narrow");
  await option.click();
  await closeHelp();
  assert.ok(await menu.evaluate((el) => document.activeElement === el));
  await key("?");
  assert.equal(await visible.count(), 0);
  await key("Control+/");
  await help.waitFor();
  await option.scrollIntoViewIfNeeded();
  await snapshot("keyboard-help-narrow");
  await page.evaluate(() => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === "kimepop.help-shortcut") throw new DOMException("Blocked", "QuotaExceededError");
      return write.call(this, key, value);
    };
  });
  await option.press("Space");
  assert.ok(await option.isChecked());
  assert.match(await help.innerText(), /until you leave this page/);
  await closeHelp();
  await key("?");
  await help.waitFor();
  await closeHelp();
  await page.reload();
  await menu.focus();
  await key("?");
  assert.equal(await visible.count(), 0);
  assert.deepEqual(failures, []);
});

test("console navigation, contrast modes, keyboard and responsive layout", async (t) => {
  const server = await gui({ port: "0", chooseFolder: null });
  t.after(() => server.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(3000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("http://127.0.0.1:" + server.address().port + "/");
  const click = (name) => page.getByRole("button", { name, exact: true }).first().click();
  await click("Console");
  await page.getByRole("heading", { name: "Project console" }).waitFor();
  assert.match(page.url(), /view=console/);
  await page.keyboard.press("Control+k");
  await page.getByLabel("Search tools").fill("environment");
  await page.keyboard.press("Enter");
  await page.getByRole("heading", { name: "Environment", exact: true }).waitFor();
  await page.goBack();
  await page.getByRole("heading", { name: "Project console" }).waitFor();
  await page.getByPlaceholder("Find a tool").fill("architecture");
  await click("Service architecture");
  await page.locator(".service-list").getByText("inventory-api", { exact: true }).first().waitFor();
  await page.goBack();
  assert.equal(await page.getByPlaceholder("Find a tool").inputValue(), "architecture");
  await click("Clear search");
  await page.keyboard.press("Tab");
  await page.keyboard.press("?");
  await page.getByRole("dialog", { name: "Keyboard shortcuts" }).waitFor();
  await page.keyboard.press("Escape");
  for (const colorScheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    for (const width of [1440, 768, 320]) {
      await page.setViewportSize({ width, height: width === 320 ? 640 : 940 });
      await page.evaluate((w) => (document.documentElement.style.fontSize = w === 320 ? "200%" : ""), width);
      if (process.env.KP_EVIDENCE)
        await page.screenshot({
          path: process.env.KP_EVIDENCE + "/console-" + colorScheme + "-" + width + ".png",
        });
      assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth), String(width));
      assert.ok(
        await page.locator("#editor").evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
        String(width),
      );
    }
  }
  assert.deepEqual(errors, []);
});

test("Back restores the sorted run, scroll and focus after a delayed service response", async (t) => {
  const fs = require("node:fs"),
    path = require("node:path"),
    os = require("node:os");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-nav-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  process.env.KIMEPOP_GUI_HOME = dir + "/private";
  require("node:child_process").execFileSync(
    process.execPath,
    [require.resolve("../../bin/cli"), "new", "sample", "--db", "sqlite"],
    { cwd: dir, stdio: "pipe" },
  );
  const server = await gui({ port: "0", chooseFolder: async () => dir + "/sample" });
  t.after(() => server.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 1440, height: 540 },
    colorScheme: "dark",
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(8000);
  const click = (name) => page.getByRole("button", { name, exact: true }).first().click();
  const base = "http://127.0.0.1:" + server.address().port + "/";
  await page.goto(base + "?view=files");
  await click("Choose project");
  await click("Choose folder…");
  await click("Verify files");
  await page.locator("dialog").getByRole("button", { name: "Run check", exact: true }).click();
  await page.locator("dialog[open]").waitFor({ state: "hidden" });
  const jobs = base + "?view=jobs" + new URL(page.url()).hash;
  await page.goto(jobs);
  await click("Duration");
  await click("File verification");
  await page.getByRole("dialog").waitFor();
  await page.keyboard.press("Escape");
  const run = page.locator(".ops-link").first();
  await run.focus();
  const main = page.locator("#editor");
  const position = await main.evaluate((el) => el.scrollTop);
  assert.ok(position > 0);
  assert.equal(await page.evaluate(() => document.scrollingElement.scrollTop), 0);
  if (process.env.KP_EVIDENCE)
    await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "console-run-before.png") });
  await page.keyboard.press("Control+k");
  await page.getByLabel("Search tools").fill("environment");
  await page.keyboard.press("Enter");
  await page.getByRole("heading", { name: "Environment", exact: true }).waitFor();
  assert.equal(await main.evaluate((el) => el.scrollTop), 0);
  await page.route("**/operations", async (route) => {
    await new Promise((r) => setTimeout(r, 220));
    await route.continue();
  });
  await page.goBack();
  await run.waitFor();
  await page.waitForFunction(() => document.activeElement?.classList.contains("ops-link"), null, {
    timeout: 1800,
  });
  assert.equal(
    await page.locator("[data-sort=duration]").evaluate((el) => el.closest("th").getAttribute("aria-sort")),
    "ascending",
  );
  assert.ok(Math.abs((await main.evaluate((el) => el.scrollTop)) - position) < 3);
  assert.equal(await page.evaluate(() => document.scrollingElement.scrollTop), 0);
  assert.ok(await run.evaluate((el) => document.activeElement === el));
  if (process.env.KP_EVIDENCE)
    await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "console-run-returned.png") });
  // WebKit can retain history.state on a same-document URL reload. A
  // separate page exercises the actual direct-link contract on every engine.
  const direct = await browser.newPage({ viewport: { width: 1440, height: 540 } });
  await direct.goto(jobs);
  await direct.locator(".ops-link").first().waitFor();
  assert.equal(
    await direct.locator("[data-sort=started]").evaluate((el) => el.closest("th").getAttribute("aria-sort")),
    "descending",
  );
});
