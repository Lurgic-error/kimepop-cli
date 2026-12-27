const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { unzipSync } = require("fflate");
const { browserType } = require("./fixture-engine.cjs");
const { setup, files, marker, userFile } = require("../workspace-preview-fixture.cjs");
const host = require("../../gui/server");

// Keep the starting source and each published copy on separate native grants.
// Only the local test picker selects a directory. The browser never supplies one.
async function reviewFixture(t, receiver, all) {
  const { KP_EVIDENCE: evidence, KP_AXE: axe } = process.env;
  const app = await setup(t, receiver);
  const destination = path.join(path.dirname(app.root), "destination");
  fs.mkdirSync(destination, { mode: 0o700 });
  const example = "services/orders/operator.md";
  const local = "local-example-only-764";
  fs.writeFileSync(app.file(example), "Keep this note\nDB_PASSWORD=" + local + "\n");
  fs.writeFileSync(app.file("services/orders/.env"), "PRIVATE_TEST_NOTE=" + local + "\n");
  fs.writeFileSync(app.file("README.md"), "This belongs to the original root only.\n");
  let selected = app.root, picks = 0;
  const server = await host({
    port: 0,
    chooseFolder: async () => selected,
    chooseCopyParent: async () => {
      picks++;
      return destination;
    },
  });
  t.after(() => server.close());
  const origin = "http://127.0.0.1:" + server.address().port;
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  if (axe) await page.addInitScript({ path: axe });
  page.setDefaultTimeout(25000);
  const writes = [], checks = [], errors = [];
  page.on("pageerror", (e) => errors.push(e.name));
  page.on("request", (req) => {
    const route = new URL(req.url()).pathname;
    if (route === "/apply" || route === "/apply/copy") writes.push([route, req.postDataJSON()]);
    if (route === "/apply/status") checks.push(req.postDataJSON().id);
  });
  const named = (role, name, el = page) => el.getByRole(role, { name, exact: true }).first();
  const btn = (name, el) => named("button", name, el);
  const dialog = named("dialog", "Review generated source");
  const choice = named("checkbox", "Publish a separate copy", dialog);
  const publish = btn("Publish copy", dialog);
  const apply = dialog.getByRole("button", { name: /^Apply \d+ files?$/ });
  const preview = btn("Preview source changes");
  const capture = async (name) => {
    if (axe) {
      const issues = await page.evaluate(async () => {
        const result = await window.axe.run(document.querySelector("dialog[open]"), {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
        });
        return result.violations.map((v) => [v.id, v.nodes.map((e) => e.target)]);
      });
      assert.deepEqual(issues, [], name);
    }
    if (evidence)
      await page.screenshot({ path: path.join(evidence, "workspace-generation-" + name + ".png") });
  };
  const open = async (folder) => {
    selected = folder;
    await page.goto(origin);
    await page.getByRole("button", { name: /^Switch project · / }).click();
    await btn("Open project", page.locator(".project-picker")).click();
    await btn("Choose folder…", page.getByRole("dialog")).press("Enter");
    await named("heading", "Service workspace").waitFor();
    if (await btn("Project navigation").isVisible()) await btn("Project navigation").press("Enter");
    await btn("Operations").click();
    await btn("Select visible").waitFor();
  };
  const choose = async (from, to) => {
    await btn("Task · " + from).press("Enter");
    await named("option", to).click();
  };
  const review = async () => {
    const received = page.waitForResponse((r) => r.url() === origin + "/review", { timeout: 90000 });
    await preview.press("Enter");
    const result = await received;
    assert.equal(result.status(), 200);
    const plan = await result.json();
    assert.equal(plan.copyAvailable, true);
    assert.deepEqual(plan.regenerate, all ? ["orders", "invoicing"] : ["orders"]);
    await dialog.waitFor();
    assert.equal(await choice.count(), 1, "Generated source must offer the reviewed separate-copy action");
    assert.equal(await choice.isChecked(), false);
    assert.ok(await apply.isEnabled());
    assert.ok(!(await dialog.innerText()).includes(marker));
    assert.ok(!(await dialog.innerText()).includes(local));
    return plan;
  };
  const initial = app.snapshot();
  await open(app.root);
  if (!all) await named("searchbox", "Find a service").fill("orders");
  await btn("Select visible").click();
  await choose("Validate", "Generate source");
  return { app, destination, picks: () => picks, page, errors, writes, checks, named, btn, dialog,
    choice, publish, apply, preview, capture, open, choose, review, initial, local, example };
}

test("Generate source publishes a reviewed mixed copy once, then reopens it for screened export", {
  skip: !process.env.KIMEPOP_GO,
  timeout: 225000,
}, async (t) => {
  const { app, page, review, dialog, choice, publish, apply, named, btn, writes, checks, destination,
    capture, initial, picks, open, choose, example, local, errors } = await reviewFixture(t, "go", true);
  const plan = await review();
  const query = named("searchbox", "Find a changed file", dialog);
  await query.fill(files.orders);
  assert.ok(await apply.isDisabled());
  await choice.press("Space");
  assert.ok(await publish.isDisabled(), "Switching destinations must keep partial filters blocked");
  assert.equal(await dialog.locator("summary").filter({ hasText: /unchanged service/ }).count(), 0);
  assert.equal(await apply.count(), 0);
  await query.fill("");
  assert.ok(await publish.isEnabled());
  await choice.press("Space");
  assert.ok(await apply.isEnabled());
  assert.equal(await publish.count(), 0);
  await choice.click();
  assert.match(await dialog.innerText(), /README\.md/);
  for (const [width, scheme, forced] of [
    [1440, "light", false], [1000, "dark", false], [768, "light", true],
    [320, "dark", false], [320, "light", true],
  ]) {
    await page.setViewportSize({ width, height: width === 320 ? 620 : 856 });
    await page.emulateMedia({ colorScheme: scheme, forcedColors: forced ? "active" : "none" });
    await page.evaluate((small) => { document.documentElement.style.fontSize = small ? "200%" : ""; }, width === 320);
    await choice.focus();
    await choice.scrollIntoViewIfNeeded();
    assert.ok(await choice.isChecked());
    const measures = await dialog.evaluate((node) => {
      const peers = [...node.querySelectorAll("footer button")];
      return {
        overflow: [document.documentElement, node, ...node.querySelectorAll(".body, .source-destination, .box, code, .ws-steps, footer, button")]
          .filter((e) => e.clientWidth && e.scrollWidth > e.clientWidth + 1).map((e) => e.localName),
        heights: new Set(peers.map((el) => el.offsetHeight)).size,
        controls: peers.every((el) => el.clientHeight >= el.scrollHeight - 1),
      };
    });
    assert.deepEqual(measures, { overflow: [], heights: 1, controls: true }, width + "px copy review");
    await capture(width + "-" + scheme);
    await publish.focus();
    await publish.scrollIntoViewIfNeeded();
    assert.ok(await publish.evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight + 1));
  }
  assert.equal(app.snapshot(), initial);
  await page.route("**/apply/copy", async (route) => {
    const committed = await route.fetch({ timeout: 90000 });
    assert.equal(committed.status(), 200);
    await route.abort("failed");
  });
  await publish.press("Enter");
  await btn("Check status").waitFor({ timeout: 90000 });
  const folder = "Kimepop-" + plan.id + "/source";
  const target = path.join(destination, folder);
  assert.ok((await page.locator("dialog[open]").innerText()).includes(folder));
  const receipt = page.locator("dialog[open] .body");
  assert.equal(await receipt.evaluate((el) => el.tabIndex), 0, "The receipt needs keyboard scrolling at 200% text");
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Shift+Tab");
  assert.ok(await receipt.evaluate((el) => el === document.activeElement));
  assert.ok(await receipt.evaluate((el) => el.scrollHeight > el.clientHeight));
  await page.keyboard.press("End");
  await page.waitForFunction(() => document.querySelector("dialog[open] .body").scrollTop > 0);
  await capture("unknown");
  await page.reload();
  await btn("Check status", named("dialog", "Source copy")).click();
  const ready = named("dialog", "Source copy ready");
  await ready.waitFor();
  assert.ok((await ready.innerText()).includes(folder));
  assert.ok(!(await ready.innerText()).includes(destination));
  await capture("receipt");
  assert.equal(picks(), 1);
  assert.deepEqual(checks, [plan.id]);
  assert.deepEqual(writes, [["/apply/copy", { id: plan.id }]]);
  assert.deepEqual(fs.readdirSync(destination), ["Kimepop-" + plan.id]);
  assert.equal(app.snapshot(), initial);
  assert.ok(!fs.existsSync(path.join(target, "README.md")));
  assert.ok(!fs.existsSync(path.join(target, "services/orders/.env")));
  const copied = (name) => fs.readFileSync(path.join(target, name));
  for (const file of ["services.json", "project.kimepop.json", ...Object.values(userFile), example])
    assert.ok(copied(file).equals(fs.readFileSync(app.file(file))), file);
  for (const owner of app.services) {
    const raw = copied(files[owner]).toString();
    assert.ok(raw.includes("line096") && !raw.includes(marker), owner + " was regenerated");
    assert.ok(copied(userFile[owner]).includes(marker), owner + " kept its authored work");
  }
  await btn("Done", ready).click();
  await open(target);
  await btn("Select visible").click();
  await choose("Validate", "Generate source");
  await btn("Preview source changes").click();
  await page.getByText("Source is current", { exact: true }).waitFor({ timeout: 90000 });
  await choose("Generate source", "Export project");
  await btn("Review export").click();
  await btn("Export 2 services").click();
  await btn("Download ZIP").waitFor({ timeout: 60000 });
  const received = page.waitForEvent("download");
  await btn("Download ZIP").click();
  const saved = await received;
  assert.equal(await saved.failure(), null);
  const zip = unzipSync(fs.readFileSync(await saved.path()));
  const entry = (name) => Buffer.from(zip["orders/" + name]);
  for (const file of ["services.json", "project.kimepop.json", ...Object.values(userFile), files.orders, files.invoicing])
    assert.ok(entry(file).equals(copied(file)), file);
  assert.equal(entry(example).toString(), "Keep this note\n[redacted]\n");
  assert.ok(!Object.values(zip).some((item) => Buffer.from(item).includes(local)));
  assert.ok(!zip["orders/README.md"] && !zip["orders/services/orders/.env"]);
  require("../../scripts/acceptance/control-receipt.cjs").confirm("project-zip");
  assert.equal(app.snapshot(), initial);
  assert.equal(writes.length, 1);
  assert.deepEqual(errors, []);
});

test("Partial generation blocks stale or unverified copies and keeps unselected services intact", {
  timeout: 230000,
}, async (t) => {
  const { app, page, review, dialog, choice, publish, apply, named, btn, writes, destination,
    initial, picks, preview, errors, capture } = await reviewFixture(t, "node", false);
  const selected = named("searchbox", "Find a service");
  const first = await review();
  await choice.click();
  assert.match(await dialog.innerText(), /all 2 services/);
  assert.match(await dialog.innerText(), /Only orders will be regenerated/);
  const other = dialog.locator("details").filter({ hasText: "1 unchanged service" });
  const summary = other.locator("summary");
  assert.equal(await summary.count(), 1, "Let me see which other services the copy includes");
  assert.equal(await other.getAttribute("open"), null);
  assert.equal(await summary.locator("svg").count(), 1);
  await summary.press("Enter");
  assert.deepEqual(await other.locator("li").allTextContents(), ["invoicing"]);
  assert.ok(await other.locator("li").isVisible());
  await page.setViewportSize({ width: 320, height: 760 });
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  await other.locator("li").scrollIntoViewIfNeeded();
  assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  assert.ok(await summary.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await capture("partial-scope");
  await page.evaluate(() => { document.documentElement.style.removeProperty("font-size"); });
  await page.setViewportSize({ width: 1440, height: 900 });
  await choice.press("Space");
  assert.ok(await summary.isHidden());
  await choice.press("Space");
  assert.ok(await other.locator("li").isVisible());
  await summary.click();
  assert.ok(await other.locator("li").isHidden());
  const row = dialog.locator("details").filter({ hasText: files.orders });
  await row.locator("summary").press("Enter");
  const next = btn("Next comparison page", row);
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  await page.route("**/service", async (route) => {
    await pending;
    await route.abort("failed");
  }, { times: 1 });
  await next.press("Enter");
  await dialog.getByText("Reading the checked comparison…").waitFor();
  assert.ok(await publish.isDisabled());
  await choice.press("Space");
  assert.ok(await apply.isDisabled());
  release();
  const retry = btn("Retry comparison", row);
  await retry.waitFor();
  await choice.press("Space");
  assert.ok(await publish.isDisabled());
  await retry.press("Enter");
  await row.getByText(/line032/).waitFor();
  assert.ok(await publish.isEnabled());
  await page.route("**/service", async (route) => {
    const response = await route.fetch();
    const original = await response.json();
    await route.fulfill({ response, json: { ...original, selectionScope: "another-folder" } });
  }, { times: 1 });
  await next.press("Enter");
  await row.getByText(/does not match this file/).waitFor();
  assert.ok(await publish.isDisabled());
  await choice.click();
  assert.ok(await apply.isDisabled());
  await page.keyboard.press("Escape");
  assert.ok(await preview.evaluate((el) => el === document.activeElement));
  assert.equal(await selected.inputValue(), "orders");
  assert.equal(writes.length, 0);
  assert.equal(app.snapshot(), initial);

  // A storage provider can silently ignore the copy marker. Do not send
  // without enough information to recover the same attempt after reload.
  const unavailable = await review();
  assert.notEqual(unavailable.id, first.id);
  await page.evaluate(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (!key.endsWith(".copy")) set.call(this, key, value);
    };
    window.restoreReceipt = () => (Storage.prototype.setItem = set);
  });
  await choice.click();
  await publish.click();
  await page.getByText(/Allow this tab to save the review ID/).waitFor();
  await page.evaluate(() => window.restoreReceipt());
  assert.equal(picks(), 0);
  assert.equal(writes.length, 0);
  assert.equal(app.snapshot(), initial);

  const stale = await review();
  await choice.click();
  const sibling = "services/invoicing/local-note.md";
  fs.writeFileSync(app.file(sibling), "Deliberate local change after review.\n");
  const changed = app.snapshot();
  assert.notEqual(initial, changed);
  await publish.click();
  await btn("Done").waitFor();
  await page.locator("dialog[open] [role=alert]").waitFor();
  assert.deepEqual(fs.readdirSync(destination), []);
  assert.deepEqual(writes, [["/apply/copy", { id: stale.id }]]);
  assert.equal(app.snapshot(), changed);
  await btn("Done").click();
  await page.reload();
  await selected.fill("orders");
  await btn("Select visible").click();
  await btn("Task · Validate").click();
  await named("option", "Generate source").click();
  const approved = await review();
  await choice.click();
  await publish.click();
  await named("dialog", "Source copy ready").waitFor();
  assert.deepEqual(writes, [stale, approved].map((p) => ["/apply/copy", { id: p.id }]));
  assert.equal(picks(), 2);
  const target = path.join(destination, "Kimepop-" + approved.id, "source");
  const unselected = "services/invoicing";
  const list = (root) => fs.readdirSync(path.join(root, unselected), { recursive: true })
    .filter((rel) => fs.lstatSync(path.join(root, unselected, rel)).isFile()).sort();
  assert.deepEqual(list(target), list(app.root));
  for (const name of list(app.root))
    assert.ok(fs.readFileSync(path.join(target, unselected, name))
      .equals(fs.readFileSync(app.file(path.join(unselected, name)))), name);
  assert.ok(fs.readFileSync(path.join(target, files.orders)).includes("line096"));
  assert.equal(app.snapshot(), changed);
  // The companion's ordinary fixture has no native copy grant.
  await page.goto(app.origin + "/?view=workspace&task=operations#project=" + app.token);
  await selected.fill("orders");
  await btn("Select visible").click();
  await btn("Task · Validate").click();
  await named("option", "Generate source").click();
  await preview.click();
  await dialog.waitFor({ timeout: 90000 });
  assert.equal(await choice.count(), 0);
  assert.equal(await publish.count(), 0);
  assert.ok(await apply.isEnabled());
  await page.keyboard.press("Escape");
  assert.equal(app.snapshot(), changed);
  assert.deepEqual(errors, []);
});
