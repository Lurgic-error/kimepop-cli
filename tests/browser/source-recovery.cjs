const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { browserType, fullTab } = require("./fixture-engine.cjs");
const { fixture } = require("../fixtures/database-review.cjs");
const gui = require("../../gui/server");
const project = require("../../gui/project");

for (const runtime of process.env.KIMEPOP_GO ? ["node", "go"] : ["node"]) {
  test(runtime + " reviews a source restore, guards a draft and resolves a lost save only once", async (t) => {
    const { root, cli } = fixture(t, runtime, "index-pair");
    const go = runtime === "go";
    const dir = (go ? "internal" : "src") + "/modules/crmSurvey/";
    const hook = path.join(root, dir, go ? "hooks.go" : "use-cases/createCrmSurvey.js");
    const spec = dir + "crmSurvey.spec." + (go ? "json" : "js");
    const guide = "docs/_generated/" + (go ? "GUI" : "KIMEPOP") + ".md";
    fs.appendFileSync(hook, "\n// Keep this local policy.\n");
    const custom = fs.readFileSync(hook);
    fs.unlinkSync(path.join(root, guide));
    const service = project(root, cli);
    t.after(() => service.console.close());
    const initial = service.read().revision;
    const server = await gui({ port: "0", chooseFolder: async () => root });
    t.after(() => server.close());
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 880 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(24000);
    const errors = [], writes = [], attempts = [], lookups = [];
    page.on("pageerror", (e) => errors.push(e.name));
    page.on("request", (r) => {
      const route = new URL(r.url()).pathname;
      if (route === "/apply") writes.push(r.postDataJSON().id);
      if (route === "/apply/status") lookups.push(r.postDataJSON().id);
      if (route === "/review") attempts.push(r.postDataJSON());
      if (/^\/(?:database|migration|migrate|generate|fields|numbers)(?:\/|$)/.test(route)) errors.push(route);
    });
    const b = (name) => page.getByRole("button", { name, exact: true }).first();
    const dialog = page.locator("dialog[open]").last();
    const origin = "http://127.0.0.1:" + server.address().port;
    const choice = await page.request.post(origin + "/choose", { data: {}, headers: { Origin: origin } });
    assert.equal(choice.status(), 200);
    const { session } = await choice.json();
    await page.goto(origin + "/?view=schema&module=crmSurvey#project=" + session);
    const shot = async (name) => {
      if (process.env.KP_EVIDENCE)
        await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, runtime + "-restore-" + name + ".png") });
    };
    const indexed = async (wanted) => {
      const value = await b("Edit crmSurvey.rating").getAttribute("aria-description");
      assert.equal(value.includes("Indexed"), wanted);
    };
    const toggle = async () => {
      await b("Edit crmSurvey.rating").click();
      await b("Advanced settings").press("Enter");
      await dialog.getByText("Indexed", { exact: true }).click();
      await b("Apply settings").click();
      await b("Done").click();
    };
    await indexed(false);
    await toggle();
    await indexed(true);
    const pending = page.waitForResponse((r) => r.url().endsWith("/review"), { timeout: 65000 });
    await b("Review changes").click();
    const planned = await (await pending).json();
    await b("Apply changes").waitFor();
    const recovery = dialog.locator("summary").filter({ hasText: "Backups and recovery" });
    assert.equal(await recovery.count(), 1);
    await recovery.press("Enter");
    assert.ok((await dialog.innerText()).includes(".kimepop/.gui-backups/" + planned.id));
    assert.match(await dialog.innerText(), /added\.json/);
    await recovery.press("Enter");
    await b("Apply changes").click({ timeout: 65000 });
    await dialog.getByText("Changes applied", { exact: true }).waitFor();
    const saved = service.read().revision;
    assert.notEqual(saved, initial);
    assert.ok(fs.existsSync(path.join(root, guide)));
    await shot("saved");
    assert.equal(await b("Review source restore").count(), 1);
    await b("Review source restore").focus();
    await page.keyboard.press("Enter");
    await b("Restore 3 files").waitFor();
    assert.deepEqual(await dialog.locator(".body").evaluate((body) =>
      Array.from(body.childNodes).filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).filter(Boolean),
    ), [], "No stray text between the consequences, recovery disclosure and file list");
    assert.equal(await dialog.locator("li").count(), 3);
    assert.ok((await dialog.innerText()).includes(saved.slice(0, 12)));
    assert.ok((await dialog.innerText()).includes(initial.slice(0, 12)));
    assert.ok((await dialog.innerText()).includes("field-review"));
    assert.ok((await dialog.innerText()).includes("Database records stay unchanged"));
    assert.ok((await dialog.innerText()).includes(guide));
    const row = dialog.locator("li details").filter({ hasText: spec });
    await row.locator("summary").press("Enter");
    assert.match(await row.innerText(), /Current file matches the last confirmed save/);
    assert.match(await row.locator("pre").innerText(), /index/);
    for (const [width, colorScheme, forcedColors] of [
      [1440, "light", "none"], [768, "light", "active"], [320, "dark", "none"],
    ]) {
      await page.setViewportSize({ width, height: 780 });
      await page.emulateMedia({ colorScheme, forcedColors, reducedMotion: "reduce" });
      await page.evaluate((size) => { document.documentElement.style.fontSize = size; }, width === 320 ? "200%" : "100%");
      await row.locator("summary").focus();
      await page.keyboard.press(fullTab);
      assert.ok(await row.locator("pre").evaluate((code) => {
        const { top, bottom } = code.getBoundingClientRect();
        const body = code.closest(".body").getBoundingClientRect();
        const list = code.closest(".files").getBoundingClientRect();
        return document.activeElement === code &&
          Math.min(bottom, body.bottom, list.bottom) - Math.max(top, body.top, list.top) >= 36;
      }), "File preview reachable by keyboard at " + width);
      assert.ok(await dialog.evaluate((d) => {
        const buttons = [...d.querySelectorAll("footer button")].map((btn) => btn.getBoundingClientRect());
        return buttons.length === 2 && buttons[0].height === buttons[1].height &&
          buttons.every((rect) => rect.top >= 0 && rect.bottom <= innerHeight) &&
          [d, ...d.querySelectorAll(".body,.files,summary,pre,footer,button")]
            .every((el) => el.scrollWidth <= el.clientWidth + 1);
      }), "Restore review fits at " + width);
      await shot(String(width));
      await recovery.press("Enter");
      assert.ok((await dialog.innerText()).includes(".kimepop/.gui-backups/" + planned.id));
      assert.ok(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth + 1 &&
        d.querySelector(".body").scrollWidth <= d.querySelector(".body").clientWidth + 1));
      await recovery.press("Enter");
    }
    await page.keyboard.press("Escape");
    assert.ok(await b("Review source restore").evaluate((el) => el === document.activeElement));
    assert.equal(writes.length, 1);
    assert.equal(service.read().revision, saved);
    await page.setViewportSize({ width: 1024, height: 780 });
    await page.evaluate(() => { document.documentElement.style.fontSize = "100%"; });
    await b("Done").click();
    await page.reload();
    await indexed(true);
    await toggle();
    await indexed(false);
    await b("Project tools").click();
    assert.ok(await b("Review source restore").isDisabled());
    assert.match(await dialog.innerText(), /unapplied|unsaved/i);
    await page.keyboard.press("Escape");
    await indexed(false);
    await b("Undo").click();
    await indexed(true);
    await b("Project tools").click();
    await b("Review source restore").click();
    assert.equal(attempts.length, 3);
    for (const request of attempts.slice(1))
      assert.deepEqual(request, { task: "restore-source", revision: saved, receipt: writes[0] });
    await page.route("**/apply", async (route) => {
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      await route.abort("failed");
    });
    await b("Restore 3 files").click();
    await b("Check status").waitFor();
    assert.equal(service.read().revision, initial);
    assert.deepEqual(fs.readFileSync(hook), custom);
    assert.equal(fs.existsSync(path.join(root, guide)), false);
    await shot("uncertain");
    await page.reload();
    // The editor looks up the same pending receipt on reload.
    await dialog.getByText("Source restored", { exact: true }).waitFor();
    assert.deepEqual(lookups, [writes[1]]);
    await shot("confirmed");
    await b("Done").click();
    await indexed(false);
    await b("Project tools").click();
    assert.equal(await b("Review source restore").count(), 0);
    assert.equal(writes.length, 2);
    assert.deepEqual(fs.readdirSync(path.join(root, ".kimepop/.gui-backups")).filter((n) => !n.startsWith(".")).sort(),
      [...writes].sort());
    assert.deepEqual(errors, []);
  });
}
