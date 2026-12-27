const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { unzipSync } = require("fflate");
const { browserType } = require("./fixture-engine.cjs");
const gui = require("../../gui/server");

for (const [runtime, label, theme] of [
  ["go", "Go", "light"],
  ["node", "Node.js", "dark"],
]) {
  test(
    runtime + " first visit creates a module and continues from the ZIP into real project setup",
    { timeout: 110000 },
    async (t) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-first-run-"));
      t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
      const root = path.join(dir, "library");
      const host = await gui({ port: "0", chooseFolder: async () => root });
      t.after(() => host.close());
      const browser = await browserType.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({
        viewport: { width: 1280, height: 860 },
        reducedMotion: "reduce",
        colorScheme: theme,
      });
      const base = "http://127.0.0.1:" + host.address().port + "/";
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.name));
      page.setDefaultTimeout(7000);
      await page.goto(base);
      const main = page.locator("#editor"),
        drawer = page.getByRole("dialog").last();
      const button = (name, ctx = main) => ctx.getByRole("button", { name, exact: true });
      const step = async (name) => {
        if (process.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(process.env.KP_EVIDENCE, "welcome-" + runtime + "-" + name + ".png"),
          });
      };
      await button("New project").waitFor();
      const sample = await page.evaluate(() => localStorage.getItem("kimepop.design.1"));
      await button("New project").click();
      await main.getByLabel("Project name", { exact: true }).fill("library");
      await button(label).click();
      await main.getByRole("button", { name: /^Database ·/ }).click();
      await page.getByRole("option", { name: "SQLite", exact: true }).press("Enter");
      await button("Continue").click();
      await button("Embedded").click();
      await button("Continue").click();
      await button("Create project").click();
      await button("Add module").waitFor();
      const draft = new URL(page.url()).searchParams.get("service");
      assert.ok(draft);
      await button("Add module").click();
      await main.getByLabel("Module name", { exact: true }).fill("book");
      await button("Continue").click();
      await button("Add field").click();
      await main.getByLabel("Field name 1", { exact: true }).fill("title");
      await button("Review module").click();
      await button("Add module").click();
      await button("Edit field title").waitFor();
      const save = page.waitForEvent("download", { timeout: 60000 });
      await button("Generate project", page.locator("#top")).click();
      const zip = await save;
      assert.equal(zip.suggestedFilename(), "library.zip");
      const files = unzipSync(fs.readFileSync(await zip.path()));
      for (const [name, data] of Object.entries(files)) {
        const target = path.resolve(dir, name);
        assert.ok(target.startsWith(root + path.sep));
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, data);
      }
      assert.ok(fs.existsSync(path.join(root, runtime === "go" ? "kimepop.json" : "package.json")));
      await drawer.getByText("Project generated", { exact: true }).waitFor();
      await step("generated");
      const instructions = await drawer.innerText();
      await button("Open extracted project", drawer).click();
      await button("Choose folder…", drawer).waitFor();
      assert.equal(await drawer.locator("pre:visible").count(), 0);
      const terminal = drawer.getByText("Open from a terminal", { exact: true });
      const manifest = drawer.getByText("Open a Go manifest workspace", { exact: true });
      await terminal.press("Enter");
      await drawer.getByText(/kimepop gui --project/).waitFor();
      await terminal.click();
      await manifest.click();
      await drawer.getByText(/workspace\.json.*go\.work.*release\.json/).waitFor();
      assert.equal(await drawer.locator("pre:visible").count(), 0);
      await manifest.press("Enter");
      await step("choose-folder");
      await button("Choose folder…", drawer).click();
      await button("View module book").waitFor();
      const url = new URL(page.url());
      assert.equal(url.searchParams.get("view"), "overview");
      assert.equal(url.searchParams.get("service"), null);
      assert.ok(url.hash.startsWith("#project="));
      const mainService = button("View service library");
      assert.match(await mainService.innerText(), /IAM owner/);
      await mainService.click();
      assert.match(await main.innerText(), /Owns accounts and roles/);
      assert.doesNotMatch(await main.innerText(), /Connected to library/);
      await page.goBack();
      await mainService.waitFor();
      await step("folder");
      await button("Check setup").click();
      await page.getByRole("list", { name: "Setup checklist" }).waitFor();
      assert.match(await main.innerText(), /administrator|signing key|sign-in/i);
      await step("checklist");
      await button(/^Switch project · .+/, page).click();
      await page.getByRole("option", { name: /library · Draft/ }).click();
      await button("View module book").waitFor();
      assert.equal(new URL(page.url()).searchParams.get("service"), draft);
      assert.ok(!new URL(page.url()).hash);
      assert.equal(await page.evaluate(() => localStorage.getItem("kimepop.design.1")), sample);
      await button(/^Switch project · .+/, page).click();
      await page.getByRole("option", { name: /library · Project folder/ }).click();
      await button("Return to draft", page.locator("#rail")).click();
      await main.locator("h1").waitFor();
      assert.deepEqual(
        {
          wrongDraft: new URL(page.url()).searchParams.get("service") !== draft,
          missingText: /\b(null|undefined)\b/.test(instructions),
        },
        { wrongDraft: false, missingText: false },
      );
      await button("View module book").waitFor();
      assert.deepEqual(errors, []);
    },
  );
}
