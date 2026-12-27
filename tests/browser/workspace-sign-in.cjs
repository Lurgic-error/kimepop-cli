const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const setup = require("../workspace-fixture.cjs");

async function start(t) {
  const previous = process.env.KIMEPOP_GUI_HOME;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "kp-local-identity-"));
  process.env.KIMEPOP_GUI_HOME = home;
  t.after(() => {
    if (previous === undefined) delete process.env.KIMEPOP_GUI_HOME;
    else process.env.KIMEPOP_GUI_HOME = previous;
    fs.rmSync(home, { recursive: true, force: true });
  });
  const { origin, pick, read, request } = await setup(t, "go", "standalone");
  const session = await pick();
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 920 }, reducedMotion: "reduce" });
  if (process.env.KP_MEMBER_AXE) await page.addInitScript({ path: require.resolve("axe-core/axe.min.js") });
  page.setDefaultTimeout(12000);
  const faults = [];
  page.on("pageerror", (e) => faults.push(e.name));
  const url = (q = "") => origin + "/?view=workspace" + q + "#project=" + session;
  const editor = page.locator("#editor");
  const dialog = page.locator("dialog[open]").last();
  const button = (name, where = editor) => where.getByRole("button", { name, exact: true });
  const snapshot = async (label) => {
    const scope = (await dialog.count()) ? dialog : editor;
    const dimensions = await scope.evaluate((el) => {
      const cropped = [
        ...el.querySelectorAll("button,section,.box,.service-row,.member-actions,.setup-next"),
      ].filter((node) => node.clientWidth && node.scrollWidth - node.clientWidth > 1);
      const root = document.documentElement;
      return {
        horizontal: root.scrollWidth - innerWidth,
        vertical: root.scrollHeight - innerHeight,
        cropped: cropped.map((node) => node.getAttribute("class") || node.tagName),
      };
    });
    assert.ok(
      dimensions.horizontal <= 1 && dimensions.vertical <= 1 && !dimensions.cropped.length,
      label + " " + JSON.stringify(dimensions),
    );
    if (process.env.KP_MEMBER_AXE) {
      const audit = await scope.evaluate(async (el) => {
        const check = await window.axe.run(el, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
        });
        return {
          dimensions: [innerWidth, innerHeight],
          passes: check.passes.length,
          violations: check.violations.map((v) => ({ id: v.id, targets: v.nodes.map((n) => n.target) })),
          incomplete: check.incomplete.map((v) => v.id),
        };
      });
      if (process.env.KP_EVIDENCE)
        fs.writeFileSync(
          path.join(process.env.KP_EVIDENCE, "workspace-sign-in-" + label + ".json"),
          JSON.stringify(audit),
        );
      assert.deepEqual(audit.violations, []);
    }
    if (process.env.KP_EVIDENCE)
      await page.screenshot({
        path: path.join(process.env.KP_EVIDENCE, "workspace-sign-in-" + label + ".png"),
      });
  };
  return {
    page,
    editor,
    dialog,
    button,
    snapshot,
    faults,
    url,
    read,
    host: (data) => request("/workspace-access", data, 200, session),
  };
}

test(
  "Local sign-in stays within the chosen workspace, confirms one service and reconciles one lost reply",
  { timeout: 140000 },
  async (t) => {
    const { page, editor, dialog, button, snapshot, faults, url, read } = await start(t);
    const original = await read();
    const posts = [];
    let blockLookup = true;
    await page.route("**/workspace-access", async (route) => {
      const data = route.request().postDataJSON();
      posts.push(data);
      if (data.action === "apply" && data.name === "identity") {
        const response = await route.fetch();
        assert.equal(response.status(), 200);
        return route.abort();
      }
      if (data.action === "status" && blockLookup) {
        blockLookup = false;
        return route.abort();
      }
      return route.continue();
    });
    await page.goto(url());
    await page.getByLabel("Find services").fill("supplier");
    const launch = button("Local sign-in");
    await button("Open IAM").waitFor();
    assert.equal(await launch.count(), 1, "Workspace needs a reviewed path to local sign-in");
    await launch.press("Enter");
    await editor.getByRole("heading", { level: 1, name: "Local sign-in" }).waitFor();
    assert.equal(page.url(), url("&task=local-sign-in"));
    await button("Set up identity").waitFor();
    assert.equal(await button("Set up catalog").count(), 0);
    await snapshot("entry");
    const agree = dialog.getByRole("checkbox");
    const save = button("Save sign-in settings", dialog);
    for (const [width, scheme, contrast] of [
      [1440, "light", false],
      [768, "dark", false],
      [320, "dark", false],
      [320, "light", true],
    ]) {
      await page.setViewportSize({ width, height: width === 320 ? 480 : 855 });
      await page.emulateMedia({ colorScheme: scheme, forcedColors: contrast ? "active" : "none" });
      await page.evaluate((w) => (document.documentElement.style.fontSize = w === 320 ? "200%" : ""), width);
      if (width === 320 && !contrast) await snapshot("entry-320");
      await button("Set up identity").press("Enter");
      await agree.waitFor();
      assert.equal(await save.isDisabled(), true);
      assert.match(await dialog.innerText(), /identity/);
      await agree.press("Space");
      assert.equal(await save.isEnabled(), true);
      await save.focus();
      await save.scrollIntoViewIfNeeded();
      const dims = await dialog.evaluate((el) => ({
        root: document.documentElement.scrollWidth - innerWidth,
        width: el.scrollWidth - el.clientWidth,
        controls: [...el.querySelectorAll("footer button")].map((b) => b.offsetHeight),
        cropped: [...el.querySelectorAll("button")].some((b) => b.scrollWidth > b.clientWidth + 1),
        visible: document.activeElement.getBoundingClientRect().bottom <= innerHeight + 1,
      }));
      assert.ok(dims.root <= 1 && dims.width <= 1 && !dims.cropped && dims.visible, JSON.stringify(dims));
      assert.equal(new Set(dims.controls).size, 1);
      await snapshot(contrast ? "contrast" : width);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      assert.ok(await button("Set up identity").evaluate((b) => document.activeElement === b));
    }
    await page.evaluate(() => (document.documentElement.style.fontSize = ""));
    await page.setViewportSize({ width: 1440, height: 920 });
    await page.emulateMedia({ colorScheme: "dark", forcedColors: "none" });
    const writes = () => posts.filter((e) => e.action === "apply");
    assert.equal(writes().length, 0);
    await button("Set up identity").click();
    assert.equal(await agree.isChecked(), false);
    await agree.press("Space");
    await save.click();
    await editor
      .getByText(/Outcome unknown/)
      .first()
      .waitFor();
    await button("Check status").waitFor();
    assert.equal(
      await button("Set up identity").isVisible(),
      false,
      "Hide setup while reconciling the same save",
    );
    assert.equal(
      await editor.getByText("Ready to set up", { exact: true }).count(),
      0,
      "Clear stale readiness until the receipt is checked",
    );
    await snapshot("lost");
    await page.reload();
    await button("Check status").click();
    await button("Set up catalog").waitFor();
    assert.equal(writes().length, 1);
    assert.equal(writes()[0].name, "identity");
    const queries = posts.filter((entry) => entry.action === "status");
    assert.ok(queries.length >= 2 && queries.every((entry) => entry.changeId === writes()[0].changeId));
    await button("Set up catalog").click();
    assert.match(await dialog.innerText(), /catalog/);
    assert.match(await dialog.innerText(), /identity/);
    await snapshot("consumer");
    await agree.press("Space");
    await save.click();
    await button("Continue setup for catalog").waitFor();
    await button("Set up vendors").waitFor();
    assert.deepEqual(
      writes().map((w) => w.name),
      ["identity", "catalog"],
    );
    assert.equal(
      (await read()).revision,
      original.revision,
      "Saved sign-in settings stay out of the project",
    );
    await snapshot("saved");
    await page.reload();
    await button("Continue setup for catalog").click();
    await editor.getByRole("heading", { name: "Set up project", level: 1 }).waitFor();
    await page.goBack();
    await button("Continue setup for catalog").waitFor();
    assert.equal(page.url(), url("&task=local-sign-in"));
    await button("Back to services").click();
    await button("Open IAM").waitFor();
    assert.equal(await page.getByLabel("Find services").inputValue(), "supplier");
    await button("Set up vendors").click();
    await button("Local sign-in").click();
    await button("Set up vendors").waitFor();
    await page.keyboard.press("Escape");
    await editor.getByRole("heading", { name: "Set up vendors", level: 1 }).waitFor();
    assert.ok(await button("Local sign-in").evaluate((b) => document.activeElement === b));
    await button("Local sign-in").click();
    await button("Set up vendors").waitFor();
    await page.keyboard.press("Control+k");
    await page.getByLabel("Find services").waitFor();
    assert.ok(await page.getByLabel("Find services").evaluate((b) => b === document.activeElement));
    assert.equal(await page.getByLabel("Find services").inputValue(), "supplier");
    assert.deepEqual(faults, []);
  },
);

test("Local sign-in rejects ambiguous links and recovers a failed read without writing", async (t) => {
  const { page, editor, button, faults, url } = await start(t);
  const task = "&task=local-sign-in";
  const reads = [];
  await page.route("**/workspace-access", async (route) => {
    reads.push(route.request().postDataJSON().action);
    return reads.length === 1 ? route.abort() : route.continue();
  });
  for (const suffix of ["&member=identity", "&step=review", task, "&name=catalog"]) {
    await page.goto(url(task + suffix));
    await editor.getByRole("heading", { name: "Workspace selection unavailable" }).waitFor();
  }
  assert.deepEqual(reads, []);
  await page.goto(url(task));
  await editor
    .getByRole("alert")
    .filter({ hasText: /settings/ })
    .waitFor();
  await button("Refresh status").click();
  await button("Set up identity").waitFor();
  assert.deepEqual(reads, ["list", "list"]);
  assert.deepEqual(faults, []);
});

test("A superseded review requires a new approval and never switches service", async (t) => {
  const { page, editor, button, dialog, host, read, url, faults } = await start(t);
  const { revision } = await read();
  await page.goto(url("&task=local-sign-in"));
  await button("Set up identity").click();
  await dialog.getByRole("checkbox").check();
  await host({ action: "review", name: "identity", revision });
  await button("Save sign-in settings", dialog).click({timeout:60000});
  await editor
    .getByRole("alert")
    .filter({ hasText: /review/i })
    .waitFor();
  assert.equal(
    (await host({ action: "list", revision })).services.find((s) => s.name === "identity").status,
    "available",
  );
  await button("Set up identity").click();
  assert.equal(await dialog.getByRole("checkbox").isChecked(), false);
  await dialog.getByRole("checkbox").check();
  await button("Save sign-in settings", dialog).click();
  await button("Continue setup for identity").waitFor();
  assert.equal(
    (await host({ action: "list", revision })).services.filter((s) => s.status === "ready").length,
    1,
  );
  assert.deepEqual(faults, []);
});

test(
  "A first-time user can find local sign-in from a service checklist without creating another key",
  { timeout: 90000 },
  async (t) => {
    const { page, editor, dialog, button, faults, url, snapshot } = await start(t);
    const posts = [];
    await page.route("**/workspace-access", async (route) => {
      posts.push(route.request().postDataJSON().action);
      return route.continue();
    });
    await page.goto(url());
    await button("Set up identity").click();
    assert.match(
      await editor.innerText(),
      /before starting/i,
      "Explain the order before the service is running",
    );
    await button("Guided setup").click();
    const checklist = editor.getByRole("list", { name: "Setup checklist" });
    await checklist.waitFor();
    const local = button("Review local sign-in");
    assert.equal(
      await local.count(),
      1,
      "The issuer checklist must point to workspace sign-in before account setup",
    );
    await snapshot("guided");
    await local.click();
    await button("Set up identity").waitFor();
    assert.equal(page.url(), url("&task=local-sign-in"));
    await page.goBack();
    await local.waitFor();
    await local.click();
    await button("Set up identity").press("Enter");
    await button("Cancel", dialog).click();
    assert.ok(await button("Set up identity").evaluate((b) => document.activeElement === b));
    assert.equal(posts.filter((action) => action === "apply").length, 0);
    await button("Set up identity").click();
    await dialog.getByRole("checkbox").check();
    await button("Save sign-in settings", dialog).click();
    await button("Continue setup for identity").click();
    await checklist.waitFor();
    assert.equal(await local.count(), 0, "Do not ask to create another signing key");
    assert.match(await checklist.innerText(), /JWT configured/);
    assert.deepEqual(faults, []);
  },
);
