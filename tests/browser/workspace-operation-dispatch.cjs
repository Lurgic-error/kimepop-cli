const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { browserType } = require("./fixture-engine.cjs");
const setup = require("../workspace-fixture.cjs");

test("a changed workspace preserves the receipt and removes stale service actions until reviewed again",
  { timeout: 150000 }, async (t) => {
    const app = await setup(t, "node");
    const file = path.join(app.root, "services.json");
    const edit = () => {
      const data = JSON.parse(fs.readFileSync(file));
      data.services[1].port += 500;
      fs.writeFileSync(file, JSON.stringify(data));
    };
    const session = await app.pick();
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(25000);
    const button = (name) => page.getByRole("button", { name, exact: true }).first();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.name));
    if (process.env.KP_AXE) await page.addInitScript({ path: process.env.KP_AXE });
    await page.goto(app.origin + "/?view=workspace&task=operations#project=" + session);
    await button("Select visible").click();
    await button("Review validation").press("Enter");
    const approval = page.getByRole("dialog", { name: "Review validation" });
    await approval.waitFor();
    for (const name of ["catalog", "vendors"]) assert.ok((await approval.innerText()).includes(name));
    await page.keyboard.press("Escape");
    await button("Review validation").press("Enter");
    await approval.waitFor();
    let commits = 0;
    let id;
    await page.route("**/service", async (route) => {
      const body = route.request().postDataJSON();
      if (body?.verb !== "commit") return route.continue();
      // The request and receipt are real. Change only the disposable
      // manifest as soon as the host has accepted the first batch.
      const response = await route.fetch();
      if (++commits === 1 && response.ok()) {
        id = body.id;
        edit();
      }
      return route.fulfill({ response });
    });
    await button("Validate 2 services").click();
    const result = page.locator(".ws-current");
    const reason = result.getByText(/workspace changed/i);
    await reason.waitFor();
    await button("Reload workspace").waitFor();
    const receipt = await app.request("/service", { action: "operations", verb: "status", id }, 200, session);
    assert.deepEqual(receipt.steps.map((s) => [s.name, s.state]), [["catalog", "Passed"], ["vendors", "Failed"]]);
    assert.equal(receipt.steps[1].receipt, undefined);
    const noStaleActions = async () => {
      assert.match(await result.innerText(), /earlier workspace revision/);
      assert.ok(await button("Copy catalog receipt").isVisible());
      assert.equal(await button("Copy vendors receipt").count(), 0);
      assert.equal(await button("Inspect vendors").count(), 0);
      assert.equal(await button("View validate log for catalog").count(), 0);
      assert.equal(await result.getByText(receipt.steps[0].receipt, { exact: true }).count(), 1);
    };
    await noStaleActions();
    assert.ok(await button("Manage vendors").isDisabled());
    for (const [width, colorScheme, forcedColors] of [
      [1440, "light", "none"], [768, "dark", "active"], [320, "dark", "none"],
    ]) {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme, forcedColors, reducedMotion: "reduce" });
      await page.evaluate((w) => document.documentElement.style.fontSize = w === 320 ? "200%" : "100%", width);
      await reason.evaluate((n) => n.scrollIntoView({ block: "center" }));
      const issues = await result.evaluate(async (scope) => {
        const wide = [scope, ...scope.querySelectorAll(".ws-steps, .ws-steps li, button, p")]
          .filter((n) => n.clientWidth && n.scrollWidth > n.clientWidth + 1).map((n) => n.nodeName);
        const axe = window.axe ? await window.axe.run(scope, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
        }) : null;
        return { wide, violations: axe?.violations.map((item) => item.id) || [] };
      });
      assert.deepEqual(issues, { wide: [], violations: [] }, "Result fits at " + width);
      if (process.env.KP_EVIDENCE) await page.screenshot({
        path: path.join(process.env.KP_EVIDENCE, "workspace-dispatch-" + width + ".png"),
      });
    }
    await button("Reload workspace").press("Enter");
    await button("Review validation").waitFor();
    assert.ok(await button("Manage vendors").isEnabled());
    await page.getByRole("button", { name: /^View Validate from/ }).first().click();
    await reason.waitFor();
    await noStaleActions();
    assert.equal(commits, 1);
    await button("Select visible").click();
    await button("Review validation").press("Enter");
    await button("Validate 2 services").press("Enter");
    await result.getByText("2 of 2 steps finished", { exact: false }).waitFor();
    const disclosure = result.locator("details");
    if (!await disclosure.evaluate((el) => el.open)) await disclosure.locator("summary").press("Enter");
    await button("View validate log for vendors").waitFor();
    assert.equal(commits, 2);
    // Refresh can also discover drift after a completed result was drawn.
    edit();
    await button("Refresh status").click();
    await button("Reload workspace").waitFor();
    assert.equal(await button("View validate log for vendors").count(), 0);
    assert.ok(await button("Copy vendors receipt").isVisible());
    assert.ok(await button("Manage vendors").isDisabled());
    assert.deepEqual(errors, []);
  });

test("environment selection keeps a saved member and calls out the same-name replacement across reloads",
  { timeout: 110000 }, async (t) => {
    const app = await setup(t, "node");
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(20000);
    if (process.env.KP_AXE) await page.addInitScript({ path: process.env.KP_AXE });
    const session = await app.pick();
    const url = app.origin + "/?view=workspace&task=operations#project=" + session;
    const button = (name) => page.getByRole("button", { name, exact: true }).first();
    const box = (name) => page.getByRole("checkbox", { name: "Select " + name });
    const pick = async (from, to) => {
      await button("Environment · " + from).press("Enter");
      await page.getByRole("option", { name: to, exact: true }).click();
    };
    const read = async () => (await app.request("/service", { action: "operations", verb: "read" }, 200, session));
    await page.goto(url);
    await pick("Development", "Testing");
    await button("Select visible").click();
    await button("Save selection").click();
    await button("Save 2 services").press("Enter");
    await page.getByText("Saved for Testing", { exact: true }).waitFor();
    const before = await read();
    await page.reload();
    await box("vendors").waitFor();
    assert.ok(await box("vendors").isChecked());
    const inspect = (verb, data) => app.request("/service", { action: "operations", verb, ...data });
    const chosen = { selection: ["vendors"], revision: before.revision };
    const { id } = await inspect("plan", { ...chosen, environment: "testing", task: "build" });
    let record = await inspect("commit", { ...chosen, id, confirmed: true });
    const stop = Date.now() + 45000;
    while (record.state === "Running" && Date.now() < stop) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      record = await inspect("status", { id });
    }
    assert.equal(record.state, "Passed");
    const dir = path.join(app.root, "services", "vendors");
    const old = path.join(app.root, "old-vendors");
    fs.renameSync(dir, old);
    fs.cpSync(old, dir, { recursive: true });
    assert.equal((await read()).revision, before.revision);
    const withheld = page.waitForResponse(r => r.url().endsWith("/service") &&
      r.request().postDataJSON()?.verb === "activity");
    await button("Manage vendors").click();
    assert.equal((await withheld).status(), 422);
    await button("Reload workspace").waitFor({ timeout: 6000 });
    assert.ok(await button("Manage vendors").isDisabled());
    assert.equal(await page.getByRole("dialog", { name: "Manage vendors" }).count(), 0);
    await page.reload();
    await box("vendors").waitFor();
    assert.equal(await box("vendors").isChecked(), false);
    assert.ok(await box("catalog").isChecked());
    const issue = page.getByText(/1 saved service needs review/);
    await issue.waitFor();
    assert.match(await issue.innerText(), /vendors/);
    await button("Manage vendors").press("Enter");
    const activity = page.getByRole("dialog", { name: "Manage vendors" }).locator(".ws-activity");
    await activity.getByText("Migration history", { exact: true }).waitFor();
    if (process.env.KP_EVIDENCE) await page.screenshot({
      path: path.join(process.env.KP_EVIDENCE, "workspace-activity" +
        (/Build · Passed/.test(await activity.innerText()) ? "-before" : "") + ".png"),
    });
    assert.doesNotMatch(await activity.innerText(), /Build · Passed/);
    assert.match(await activity.innerText(), /could not be verified for this service folder/);
    await page.keyboard.press("Escape");
    await button("Review validation").press("Enter");
    const dialog = page.getByRole("dialog", { name: "Review validation" });
    await dialog.waitFor();
    assert.match(await dialog.innerText(), /catalog/);
    assert.doesNotMatch(await dialog.innerText(), /vendors/);
    await page.keyboard.press("Escape");
    await pick("Testing", "Development");
    assert.equal(await issue.count(), 0);
    assert.equal(await box("catalog").isChecked(), false);
    await pick("Development", "Testing");
    await issue.waitFor();
    await page.setViewportSize({ width: 320, height: 780 });
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await page.evaluate(() => document.documentElement.style.fontSize = "200%");
    await issue.evaluate((n) => n.scrollIntoView({ block: "center" }));
    assert.ok(await issue.evaluate((n) => n.scrollWidth <= n.clientWidth + 1));
    if (process.env.KP_EVIDENCE) await page.screenshot({
      path: path.join(process.env.KP_EVIDENCE, "workspace-selection-320.png"),
    });
    await box("vendors").press("Space");
    await button("Save selection").press("Enter");
    const review = page.getByRole("dialog", { name: "Save selection" });
    assert.match(await review.innerText(), /vendors/);
    await page.keyboard.press("Escape");
    const after = await read();
    assert.deepEqual(after.profiles.testing.selection, ["catalog"]);
    assert.equal(after.profiles.testing.id, before.profiles.testing.id);
    await button("Save selection").press("Enter");
    await button("Save 2 services").press("Enter");
    await page.getByText("Saved for Testing", { exact: true }).waitFor();
    assert.equal(await issue.count(), 0);
    assert.deepEqual((await read()).profiles.testing.selection, ["catalog", "vendors"]);
    await page.reload();
    await page.getByText("2 selected", { exact: true }).waitFor();
    assert.equal(await issue.count(), 0);
  });
