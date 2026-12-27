const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { browserType } = require("./fixture-engine.cjs");
const { fixture } = require("../fixtures/database-review.cjs");
const { host, privateHome, interrupt } = require("../fixtures/source-history.cjs");
const setup = require("../workspace-fixture.cjs");

async function launch(t, url) {
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  if (process.env.KP_AXE) await page.addInitScript({ path: process.env.KP_AXE });
  page.setDefaultTimeout(14000);
  const errors = [],
    writes = [],
    reads = [];
  page.on("pageerror", (e) => errors.push(e.name));
  page.on("request", (r) => {
    const route = new URL(r.url()).pathname;
    if (["/apply", "/review", "/generate", "/apply/cancel"].includes(route)) writes.push(route);
    if (route === "/source/history") reads.push(r.postDataJSON());
  });
  await page.goto(url);
  const button = (name, parent = page) =>
    parent.getByRole("button", { name, exact: typeof name === "string" }).first();
  const drawer = page.getByRole("dialog", { name: "Source history", exact: true });
  return {
    page,
    button,
    drawer,
    reads,
    check() {
      assert.deepEqual(errors, []);
      assert.deepEqual(writes, []);
    },
  };
}
async function snapshot(page, drawer, file) {
  assert.ok(
    await drawer.evaluate((d) =>
      [d, ...d.querySelectorAll(".body,button,article,dl")].every((n) => n.scrollWidth <= n.clientWidth + 1),
    ),
  );
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  assert.ok(
    await drawer.evaluate((d) => {
      const buttons = [...d.querySelectorAll("button")].map((n) => n.getBoundingClientRect());
      return buttons.every((a) =>
        buttons.every((b) => Math.abs(a.top - b.top) > 0.5 || a.height === b.height),
      );
    }),
  );
  if (process.env.KP_AXE && /(?:-1440-light|320-dark|workspace-empty)$/.test(file)) {
    const violations = await drawer.evaluate(async (element) => {
      const report = await window.axe.run(element, {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
      });
      return report.violations.map((v) => v.id);
    });
    assert.deepEqual(violations, [], file);
  }
  if (process.env.KP_EVIDENCE)
    await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, file + ".png") });
}
const focused = async (button) => assert.ok(await button.evaluate((e) => document.activeElement === e));

test("a completed status check follows the same save back through comparison pages", async (t) => {
  const { root } = fixture(t, "node", "index-pair", "sqlite");
  privateHome(t, path.dirname(root));
  const id = require("node:crypto").randomUUID();
  // A pending journal entry with a later confirmed rejection. No generated
  // project file changes in this lifecycle fixture.
  const settle = require("../../gui/source-history")(root).begin(id, "generate",
    Array.from({length: 13}, (_,i) => ({
      rel:"private-name-"+i, next:{mode:0o600, data:Buffer.from("private-user")},
    })));
  const service = await host(root);
  t.after(service.close);
  const { page, drawer, button, reads, check } = await launch(t, service.origin + "/?view=overview#project=" + service.session);
  await button("Project tools").click();
  await button("Source history", page.getByRole("dialog", { name:"Project tools" })).click();
  const inspect = button(/^Inspect .*save/, drawer);
  await inspect.click();
  await button("Compare files", drawer).press("Enter");
  await drawer.getByText(/Files 1–12 of 13/).waitFor();
  await drawer.getByText("Outcome unknown", {exact:true}).waitFor();
  settle("rejected");
  await button("Next files", drawer).press("Enter");
  await drawer.getByText(/Files 13–13 of 13/).waitFor();
  await drawer.getByText("Rejected", {exact:true}).waitFor();
  assert.equal(await drawer.getByRole("heading", {name:/^File \d/}).count(), 1);
  assert.doesNotMatch(await drawer.innerText(), /private-name|private-user/);
  await button("Previous files", drawer).click();
  await drawer.getByText(/Files 1–12 of 13/).waitFor();
  await button("Back to save", drawer).click();
  await button("Back to saves", drawer).click();
  await focused(inspect);
  assert.match(await inspect.innerText(), /Rejected/);
  assert.deepEqual(reads,[{}, {id}, {id,page:0}, {id,page:1}, {id,page:0}]);
  check();
});

for (const runtime of process.env.KIMEPOP_GO ? ["node", "go"] : ["node"]) {
  test(runtime + " compares reviewed versions in place and returns to the exact save", async (t) => {
    const { root } = fixture(t, runtime, "index-pair", "sqlite");
    privateHome(t, path.dirname(root));
    const service = await host(root);
    t.after(service.close);
    const { id, files } = await service.plan();
    await service.request("/apply", { id });
    const file = path.join(root, files.find((f) => f.path.includes("crmSurvey.spec.")).path);
    const raw = fs.readFileSync(file, "utf8");
    const spec = JSON.parse(runtime === "node" ? require("../../gui/source-inspector").staticNodeSpec(raw).json : raw);
    const fields = Object.keys(spec.fields).length;
    spec.fields.manualNote = { type: "text", index: true };
    fs.writeFileSync(file, (runtime === "node" ? "module.exports = " : "") + JSON.stringify(spec));
    const { page, drawer, button, reads, check } = await launch(t, service.origin + "/?view=overview#project=" + service.session);
    await button("Project tools").press("Enter");
    await button("Source history", page.getByRole("dialog", { name:"Project tools" })).click();
    const inspect = button(/^Inspect .*save/, drawer);
    await inspect.press("Enter");
    await drawer.getByRole("heading", { name:"File comparison" }).waitFor();
    const open = button("Compare files", drawer);
    assert.equal(await open.count(), 1);
    await open.click();
    const back = button("Back to save", drawer);
    await back.waitFor();
    await focused(back);
    assert.equal(await button("Copy save ID", drawer).count(), 1);
    await page.evaluate(() => Object.defineProperty(navigator,"clipboard",{
      value:{writeText:async id=>window.copiedSave=id}, configurable:true,
    }));
    await button("Copy save ID", drawer).press("Enter");
    await drawer.getByText("Save ID copied.", { exact:true }).waitFor();
    assert.equal(await page.evaluate(() => window.copiedSave), id);
    const section = drawer.getByText("Other changes", {exact:true}).locator("xpath=ancestor::div[@class='save-row']");
    for (const [label, amount, indexes] of [
      ["Original", fields, 0], ["Reviewed", fields, 1], ["Current", fields+1, 2],
    ]) {
      const value = section.locator("dt").filter({hasText:new RegExp("^"+label+"$")}).locator("..").locator("dd");
      assert.equal(await value.innerText(), amount + " fields · " + indexes + " indexed");
    }
    assert.ok((await drawer.innerText()).includes(id));
    assert.doesNotMatch(await drawer.innerText(), /manualNote|crmSurvey|rating|\.spec|module\.exports/);
    for (const [width, colorScheme, forcedColors, size] of [
      [1440, "light", "none", 100], [768, "dark", "none", 100], [768, "light", "active", 100], [320, "dark", "none", 200],
    ]) {
      await page.setViewportSize({width,height:width===320 ? 700 : 890});
      await page.emulateMedia({colorScheme,forcedColors,reducedMotion:"reduce"});
      await page.evaluate(size => document.documentElement.style.fontSize = size + "%", size);
      await section.scrollIntoViewIfNeeded();
      await snapshot(page, drawer, runtime+"-versions-"+width+"-"+(forcedColors==="active"?"forced":colorScheme));
    }
    await back.press("Enter");
    await focused(open);
    await button("Back to saves", drawer).click();
    await focused(inspect);
    assert.deepEqual(reads,[{}, {id}, {id,page:0}]);
    assert.ok(fs.readFileSync(file,"utf8").includes("manualNote"));
    check();
  });
}

for (const runtime of process.env.KIMEPOP_GO ? ["node", "go"] : ["node"]) {
  test(
    runtime + " source history checks status after restart and closes back to the unchanged project",
    async (t) => {
      const { root } = fixture(t, runtime, "index-pair", "sqlite");
      privateHome(t, path.dirname(root));
      const stopped = runtime === "node";
      const interrupted = stopped && interrupt(root);
      const service = await host(root);
      t.after(service.close);
      const plan = interrupted || (await service.plan());
      if (!stopped) await service.request("/apply", { id: plan.id });
      const { id } = plan;
      const url = service.origin + "/?view=schema&module=crmSurvey#project=" + service.session;
      const { page, drawer, button, reads, check } = await launch(t, url);
      const field = button("Edit crmSurvey.rating");
      if (!stopped) {
        assert.match(await field.getAttribute("aria-description"), /Indexed/);
        await field.click();
        await button("Advanced settings").press("Enter");
        await page.locator("dialog[open]").last().getByText("Indexed", { exact: true }).click();
        await button("Apply settings").click();
        await button("Done").click();
        assert.doesNotMatch(await field.getAttribute("aria-description"), /Indexed/);
      }
      const tools = page.getByRole("dialog", { name: "Project tools" });
      const history = button("Source history", tools);
      await button("Project tools").press("Enter");
      assert.equal(await history.count(), 1, "Project tools offers Source history");
      await history.press("Enter");
      const row = button(/^Inspect .*save/, drawer);
      await row.waitFor();
      assert.match(await drawer.innerText(), stopped ? /Outcome unknown/ : /Saved/);
      assert.ok((await drawer.innerText()).includes("field-review"));
      await snapshot(page, drawer, runtime + "-list");
      await row.press("Enter");
      const compare = drawer.getByRole("heading", { name: "File comparison", exact: true });
      await compare.waitFor();
      assert.ok((await drawer.innerText()).includes(id));
      // Keep the system clipboard unchanged in the browser fixture.
      await page.evaluate(() =>
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: { writeText: async (value) => (window.copiedSave = value) },
        }),
      );
      await button("Copy save ID", drawer).click();
      await drawer.getByText("Save ID copied.", { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => window.copiedSave), id);
      const rows = drawer.locator("dl");
      const count = async (label) =>
        Number(await rows.getByText(label, { exact: true }).locator("..").locator("dd").textContent());
      assert.equal(await count("Match reviewed files"), stopped ? 1 : plan.files.length);
      assert.equal(await count("Match previous files"), stopped ? plan.total - 1 : 0);
      assert.equal(await count("Other changes"), 0);
      assert.match(await drawer.innerText(), /Backup verified/);
      if (stopped) assert.match(await drawer.innerText(), /partial|interrupted/i);
      const command = "kimepop recover-source " + id;
      assert.equal((await drawer.innerText()).includes(command), stopped);
      for (const [width, theme, forced, text] of [
        [1440, "light", "none", 100],
        [768, "dark", "none", 100],
        [768, "light", "active", 100],
        [320, "dark", "none", 200],
      ]) {
        await page.setViewportSize({ width, height: width === 320 ? 700 : 890 });
        await page.emulateMedia({ colorScheme: theme, forcedColors: forced, reducedMotion: "reduce" });
        await page.evaluate((size) => (document.documentElement.style.fontSize = size + "%"), text);
        await snapshot(page, drawer, runtime + "-" + width + "-" + theme);
        if (width === 320) {
          assert.ok(
            await drawer
              .locator(".save-identity code")
              .evaluate((code) => code.getBoundingClientRect().width >= code.parentElement.clientWidth - 1),
            "Use the full width for the ID at 320px with enlarged text",
          );
          await compare.scrollIntoViewIfNeeded();
          await snapshot(page, drawer, runtime + "-" + width + "-comparison");
        }
      }
      const action = button("Check status", drawer);
      await page.route("**/source/history", (route) => route.abort(), { times: 1 });
      await action.press("Enter");
      await drawer.getByRole("alert").waitFor();
      assert.ok(
        (await drawer.innerText()).includes(id),
        "The unavailable lookup still identifies its exact save",
      );
      assert.ok(!(await drawer.innerText()).includes("Backup verified"), "Never show a stale verification");
      const backup = path.join(root, ".kimepop/.gui-backups", id, "added.json");
      fs.writeFileSync(backup, "[]\n");
      await action.click();
      await drawer.getByText("Check the backup", { exact: true }).waitFor();
      assert.ok(!(await drawer.innerText()).includes(command));
      assert.ok(!(await drawer.innerText()).includes("Backup verified"));
      const back = button("Back to saves", drawer);
      await back.press("Enter");
      await focused(row);
      await page.keyboard.press("Escape");
      await focused(history);
      await page.keyboard.press("Escape");
      assert.equal(new URL(page.url()).searchParams.get("module"), "crmSurvey");
      if (!stopped) {
        assert.doesNotMatch(await field.getAttribute("aria-description"), /Indexed/);
        const saved = await service.request("/project");
        const rating = saved.design.modules
          .find((m) => m.name === "crmSurvey")
          .fields.find((f) => f.name === "rating");
        assert.equal(
          rating.options.index,
          true,
          "Source inspection leaves the local field draft and committed source separate",
        );
      }
      assert.deepEqual(reads, [{}, { id }, { id }, { id }]);
      check();
    },
  );
}

test("workspace history is empty before any source save and closing a delayed read keeps focus", async (t) => {
  const { root, origin, pick } = await setup(t, "node");
  privateHome(t, path.dirname(root));
  const { page, drawer, button, check } = await launch(t, origin + "/#project=" + (await pick()));
  const history = button("Source history");
  await page.getByRole("heading", { name: "Service workspace", exact: true }).waitFor();
  assert.equal(await history.count(), 1, "Service workspace offers Source history");
  await history.click();
  await drawer.getByText("No source saves yet", { exact: true }).waitFor();
  await snapshot(page, drawer, "workspace-empty");
  await page.route("**/source/history", (route) => route.abort(), { times: 1 });
  await button("Refresh history", drawer).click();
  await drawer.getByRole("alert").waitFor();
  await button("Try again", drawer).press("Enter");
  await drawer.getByText("No source saves yet", { exact: true }).waitFor();
  let release;
  const pending = new Promise((resolve) => (release = resolve));
  await page.route(
    "**/source/history",
    async (route) => {
      const result = await route.fetch();
      await pending;
      await route.fulfill({ response: result }).catch(() => {});
    },
    { times: 1 },
  );
  const sending = page.waitForRequest((r) => r.url().endsWith("/source/history"));
  await button("Refresh history", drawer).click();
  await sending;
  await page.keyboard.press("Escape");
  release();
  await focused(history);
  assert.equal(await drawer.count(), 0);
  check();
});
