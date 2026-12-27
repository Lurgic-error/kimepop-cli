const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const { fixture } = require("../fixtures/database-review.cjs");
const { host, privateHome } = require("../fixtures/source-history.cjs");
const workspace = require("../workspace-fixture.cjs");
const { sourceFiles } = require("../../gui/project");

async function editor(t, kind) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "kp-browser-copy-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  privateHome(t, folder);
  let count = 0;
  const chooseCopyParent = async () => {
    count++;
    return folder;
  };
  const group = kind === "workspace";
  const source = group
    ? await workspace(t, "node", undefined, { chooseCopyParent })
    : fixture(t, kind, "index-pair", "sqlite");
  const root = source.root;
  const app = group ? source : await host(root, chooseCopyParent);
  if (!group) t.after(app.close);
  const session = group ? await app.pick() : app.session;
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    colorScheme: "dark",
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(25000);
  const errors = [],
    writes = [],
    checks = [];
  page.on("pageerror", (e) => errors.push(e.name));
  page.on("request", (r) => {
    const url = new URL(r.url());
    if (url.pathname === "/apply" || url.pathname === "/apply/copy")
      writes.push([url.pathname, r.postDataJSON()]);
    if (url.pathname === "/apply/status") checks.push(r.postDataJSON().id);
  });
  const before = sourceFiles(root);
  const button = (name) => page.getByRole("button", { name, exact: true }).first();
  const dialog = page.locator("dialog[open]").last();
  const capture = async (name) => {
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, kind + "-" + name + ".png") });
  };
  await page.goto(
    app.origin + "/?view=" + (group ? "workspace" : "schema&module=crmSurvey") + "#project=" + session,
  );
  if (group) {
    await button("Create service").click();
    await page.getByLabel("Service name", { exact: true }).fill("invoicing");
    await page.getByLabel("First module", { exact: true }).fill("invoice");
    await button("Continue").click();
    await page.getByLabel("Local port", { exact: true }).fill("3621");
  } else {
    await button("Edit crmSurvey.rating").click();
    await button("Advanced settings").press("Enter");
    await dialog.getByText("Indexed", { exact: true }).click();
    await button("Apply settings").click();
    await button("Done").click();
  }
  const response = page.waitForResponse((r) => r.url().endsWith("/review"), { timeout: 100000 });
  await button(group ? "Review service" : "Review changes").click();
  const plan = await (await response).json();
  assert.equal(plan.copyAvailable, true);
  const apply = button(group ? "Create invoicing" : "Apply changes");
  await apply.waitFor();
  const choice = page.getByRole("checkbox", { name: "Publish a separate copy", exact: true });
  await capture("review");
  assert.equal(await choice.count(), 1, "Review should offer a separate source copy");
  assert.equal(await choice.isChecked(), false);
  await choice.press("Space");
  await button("Publish copy").waitFor();
  assert.equal(await apply.count(), 0);
  await choice.press("Space");
  await apply.waitFor();
  assert.equal(await button("Publish copy").count(), 0);
  await choice.click();
  await button("Publish copy").waitFor();
  for (const [width, theme, forced] of [
    [1440, "dark", "none"],
    [768, "dark", "active"],
    [320, "light", "none"],
  ]) {
    await page.setViewportSize({ width, height: width === 320 ? 565 : 880 });
    await page.emulateMedia({ colorScheme: theme, forcedColors: forced, reducedMotion: "reduce" });
    await page.evaluate(
      (w) => (document.documentElement.style.fontSize = w === 320 ? "200%" : "100%"),
      width,
    );
    await choice.focus();
    await choice.scrollIntoViewIfNeeded();
    assert.equal(await choice.isChecked(), true);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
    const review = group ? page.locator(".workspace-review") : dialog;
    assert.ok(
      await review.evaluate((node) => node.scrollWidth <= node.clientWidth + 1),
      "No horizontal review scrolling at " + width,
    );
    await capture("copy-" + width);
    const publish = button("Publish copy");
    await publish.focus();
    await publish.scrollIntoViewIfNeeded();
    assert.equal(await publish.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true);
    const heights = await publish.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return Array.from(el.parentElement.querySelectorAll(":scope > button"), (peer) =>
        peer.getBoundingClientRect(),
      )
        .filter((box) => box.height > 0 && box.top < r.bottom && box.bottom > r.top)
        .map((box) => box.height);
    });
    assert.equal(new Set(heights).size, 1, "Adjacent review actions align at " + width);
    await capture("confirm-" + width);
  }
  await page.route("**/apply/copy", async (route) => {
    const response = await route.fetch({ timeout: 120000 });
    assert.equal(response.status(), 200);
    await route.abort("failed");
  });
  await button("Publish copy").press("Enter");
  await button("Check status").waitFor({ timeout: 120000 });
  await capture("unknown");
  assert.doesNotMatch(await dialog.innerText(), /\bnull\b/);
  const withinDialog = async (label) => {
    const visible = await dialog.evaluate((node) => {
      const { top, bottom } = node.getBoundingClientRect();
      return ["header", "footer button:last-child"].every((selector) => {
        const child = node.querySelector(selector);
        if (!child) return false;
        const r = child.getBoundingClientRect();
        return r.height > 0 && r.top >= top && r.bottom <= bottom && r.bottom <= innerHeight;
      });
    });
    assert.ok(
      visible,
      label + " at 320px with enlarged text must keep the title and action visible together",
    );
  };
  await withinDialog("Unknown outcome");
  const expected = "Kimepop-" + plan.id + "/source";
  assert.equal(count, 1);
  assert.deepEqual(writes, [["/apply/copy", { id: plan.id }]]);
  assert.deepEqual(sourceFiles(root), before);
  if (kind === "go") await button("Check status").click();
  else {
    await page.route("**/project", (route) => route.fulfill({ status: 403, json: { error: "Expired" } }));
    await page.reload();
    const unavailable = page.locator("#editor .state-unknown");
    await unavailable.waitFor();
    await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
    await capture("offline");
    const instructions = await unavailable.innerText();
    assert.ok(instructions.includes(expected), "Show the reviewed copy to inspect if the host is gone");
    assert.match(instructions, /\.incomplete/);
    assert.ok(!instructions.includes(folder));
    assert.equal(await unavailable.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true);
    await unavailable.getByRole("button", { name: "Open project" }).press("Enter");
    await dialog.getByRole("heading", { name: "Open an existing project" }).waitFor();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.equal(checks.length, 0);
    assert.equal(writes.length, 1);
    await page.unroute("**/project");
    await unavailable.getByRole("button", { name: "Check status" }).click();
    if (group) await dialog.getByRole("button", { name: "Check status", exact: true }).click();
  }
  await dialog.getByText("Source copy ready", { exact: true }).waitFor();
  assert.ok((await dialog.innerText()).includes(expected));
  assert.ok(!(await dialog.innerText()).includes(folder));
  assert.deepEqual(checks, [plan.id]);
  assert.equal(count, 1);
  assert.equal(writes.length, 1);
  assert.equal(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth + 1), true);
  await capture("published");
  await withinDialog("Published result");
  await button("Done").click();
  const target = path.join(folder, expected);
  assert.ok(fs.statSync(target).isDirectory());
  if (group) {
    assert.ok(fs.existsSync(path.join(target, "services/invoicing")));
    assert.ok(!fs.existsSync(path.join(root, "services/invoicing")));
    assert.equal(await page.getByLabel("Service name", { exact: true }).inputValue(), "invoicing");
  } else {
    assert.match(await button("Edit crmSurvey.rating").getAttribute("aria-description"), /Indexed/);
    assert.notDeepEqual(sourceFiles(target), before);
  }
  assert.deepEqual(errors, []);
}

for (const kind of process.env.KIMEPOP_GO ? ["node", "go", "workspace"] : ["node", "workspace"]) {
  test(kind + " publishes a reviewed copy and reconciles a lost response without resending", (t) =>
    editor(t, kind),
  );
}
