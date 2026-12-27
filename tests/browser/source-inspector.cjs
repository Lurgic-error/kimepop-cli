const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const path = require("node:path"),
  fs = require("node:fs"),
  os = require("node:os");
const { browserType } = require("./fixture-engine.cjs");

test("draft inspector distinguishes generated parents, local references and unavailable source", async (t) => {
  const { starter, moduleSpec, field } = await import("../../gui/web/design.mjs");
  const design = starter();
  design.modules[0].fields.push({ ...field("categoryId", "ref"), arg: "category" });
  const child = moduleSpec("product/comment");
  child.fields.push(field("message", "string", true));
  design.modules.push(child);
  const gui = await require("../../gui/server")({ port: "0", chooseFolder: null });
  t.after(() => gui.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1120, height: 780 }, reducedMotion: "reduce" });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.name));
  page.setDefaultTimeout(5000);
  await page.addInitScript((d) => localStorage.setItem("kimepop.design.1", JSON.stringify(d)), design);
  await page.goto("http://127.0.0.1:" + gui.address().port + "/?view=schema");
  const b = (name) => page.getByRole("button", { name, exact: true });
  const dialog = page.getByRole("dialog");
  const open = async (term) => {
    const search = page.getByLabel("Search schema", { exact: true });
    await search.fill(term);
    await search.press("Enter");
    await b("Inspect selection").click();
    await b("References").click();
  };
  await open("product/comment");
  assert.match(await dialog.innerText(), /Generated parent/);
  await page.keyboard.press("Escape");
  await open("product.categoryId");
  assert.match(await dialog.innerText(), /product.categoryId → category/);
  assert.match(await dialog.innerText(), /restrict/);
  assert.match(await dialog.innerText(), /allow/);
  await b("Definition").focus();
  await page.keyboard.press("ArrowRight");
  assert.equal(await b("Changes").getAttribute("aria-pressed"), "true");
  await b("Generated code").click();
  assert.match(await dialog.innerText(), /Open a generated project/);
  await b("CLI declaration").click();
  assert.match(await dialog.innerText(), /categoryId/);
  assert.ok(
    await b("CLI declaration").evaluate((el) => {
      const item = el.getBoundingClientRect();
      const track = el.parentNode.getBoundingClientRect();
      return Math.min(item.top - track.top, track.bottom - item.bottom) >= 3;
    }),
    "related inspection choices need the same inset",
  );
  await b("CLI declaration").focus();
  await page.setViewportSize({ width: 320, height: 740 });
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  const pick = b("Inspect · CLI declaration");
  await pick.and(page.locator(":focus")).waitFor();
  await pick.click();
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
  await page.setViewportSize({ width: 1120, height: 780 });
  await b("CLI declaration").and(page.locator(":focus")).waitFor();
  assert.equal(await dialog.getByRole("listbox").count(), 0);
  await page.setViewportSize({ width: 320, height: 740 });
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await pick.click();
  await page.keyboard.press("Escape");
  assert.ok(await pick.evaluate((el) => el === document.activeElement));
  await pick.click();
  await page.getByRole("option", { name: "References", exact: true }).click();
  assert.match(await dialog.innerText(), /product.categoryId → category/);
  await page.keyboard.press("Escape");
  assert.deepEqual(errors, []);
});

for (const runtime of process.env.KIMEPOP_GUI_TEST_GO ? ["node", "go"] : ["node"]) {
  test(
    runtime + " source inspector follows one staged field into a read-only code and migration preview",
    async (t) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-field-inspect-"));
      t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
      const root = path.join(dir, "design");
      const cli =
        runtime === "go"
          ? [process.env.KIMEPOP_GUI_TEST_GO]
          : [process.execPath, require.resolve("../../bin/cli")];
      const run = (cwd, ...args) => execFileSync(cli[0], [...cli.slice(1), ...args], { cwd, stdio: "pipe" });
      run(dir, runtime === "go" ? "new" : "create-project", "design", "--db", "postgres");
      run(root, "add-module", "crmSurvey", "--fields", "rating:integer!,title:string");
      const project = require("../../gui/project")(root, cli);
      const revision = project.read().revision;
      const gui = await require("../../gui/server")({ port: "0", chooseFolder: async () => root });
      t.after(() => gui.close());
      const browser = await browserType.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width: 1120, height: 780 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(6000);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.name));
      const origin = "http://127.0.0.1:" + gui.address().port;
      const choice = await page.request.post(origin + "/choose", { data: {}, headers: { Origin: origin } });
      const { session } = await choice.json();
      await page.goto(origin + "/?view=schema&module=crmSurvey#project=" + session);
      const b = (name) => page.getByRole("button", { name, exact: true });
      const dialog = page.getByRole("dialog");
      const inspect = async () => {
        const search = page.getByLabel("Search schema", { exact: true });
        await search.fill("crmSurvey.rating");
        await search.press("Enter");
        await b("Inspect selection").press("Enter");
        await dialog
          .getByText(/crmSurvey\.rating/)
          .first()
          .waitFor();
      };
      const rating = b("Edit crmSurvey.rating");
      assert.match(await b("Open crmSurvey fields").getAttribute("aria-description") || "", /Key · crmSurveyId/);
      assert.doesNotMatch(await rating.innerText(), /Pending/);
      await rating.click();
      await b("Advanced settings").press("Enter");
      await dialog.getByText("Indexed", { exact: true }).click();
      await b("Apply settings").click();
      await b("Done").click();
      assert.match(await rating.innerText(), /Pending/);
      assert.match(await rating.getAttribute("aria-description"), /Pending edit/);
      await inspect();
      const capture = async (slug) => {
        if (process.env.KP_EVIDENCE)
          await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, runtime + "-" + slug + ".png") });
      };
      await capture("field");
      await dialog.getByText("Pending edit", { exact: true }).waitFor();
      await b("Changes").press("Enter");
      assert.match(await dialog.innerText(), /Indexed/);
      assert.match(await dialog.innerText(), /Saved source/);
      await capture("changes");
      await b("Generated code").click();
      await dialog.getByText("Proposed declaration", { exact: true }).waitFor({ timeout: 30000 });
      assert.match(await dialog.innerText(), /index"?\s*:\s*true/);
      assert.match(await dialog.innerText(), runtime === "go" ? /module_gen\.go/ : /_generated\/schema\.js/);
      await capture("code");
      for (const [width, height, scale, scheme, forced] of [
        [1807, 1315, 100, "light", "none"],
        [1120, 780, 100, "dark", "none"],
        [768, 900, 100, "light", "active"],
        [320, 740, 200, "dark", "none"],
      ]) {
        await page.setViewportSize({ width, height });
        await page.emulateMedia({ colorScheme: scheme, forcedColors: forced, reducedMotion: "reduce" });
        const font = await page.evaluate((scale) => {
          document.documentElement.style.fontSize = scale + "%";
          return parseFloat(getComputedStyle(document.documentElement).fontSize);
        }, scale);
        assert.equal(font, (16 * scale) / 100);
        await page.waitForTimeout(140);
        const extra = await dialog.evaluate((d) =>
          Math.max(
            document.documentElement.scrollWidth - innerWidth,
            d.scrollWidth - d.clientWidth,
            ...[...d.querySelectorAll(".body, .inspector-actions, button")]
              .filter((x) => x.clientWidth > 0)
              .map((x) => x.scrollWidth - x.clientWidth),
          ),
        );
        assert.ok(extra <= 2, "Inspector should fit at " + width + "px, overflow " + extra);
        await dialog.getByText("Proposed declaration", { exact: true }).scrollIntoViewIfNeeded();
        await capture("code-" + width + "-" + scheme);
      }
      await page.evaluate(() => (document.documentElement.style.fontSize = "100%"));
      await page.setViewportSize({ width: 1120, height: 780 });
      await b("Migration plan").click();
      if (runtime === "go") assert.match(await dialog.innerText(), /CREATE INDEX.*rating/i);
      else assert.match(await dialog.innerText(), /SQL preview unavailable/);
      await capture("plan");
      assert.equal(project.read().revision, revision);
      await page.keyboard.press("Escape");
      assert.ok(await b("Inspect selection").evaluate((el) => el === document.activeElement));
      await b("Undo").click();
      assert.doesNotMatch(await rating.innerText(), /Pending/);
      await inspect();
      assert.equal(await dialog.getByText("Pending edit", { exact: true }).count(), 0);
      await b("Generated code").click();
      await dialog.getByText("Proposed declaration", { exact: true }).waitFor({ timeout: 30000 });
      assert.doesNotMatch(await dialog.innerText(), /index"?\s*:\s*true/);
      assert.equal(project.read().revision, revision);
      assert.deepEqual(errors, []);
    },
  );
}
