const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { unzipSync } = require("fflate");
const gui = require("../../gui/server");
const { browserType } = require("./fixture-engine.cjs");

for (const runtime of ["node", "go"])
  test(
    runtime + " field conditions protect invalid drafts, generated projects and reviewed edits",
    {
      timeout: 300000,
    },
    async (t) => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-rule-editor-"));
      const root = path.join(tmp, "inventory-api");
      const host = await gui({ port: "0", chooseFolder: async () => root });
      const browser = await browserType.launch();
      t.after(async () => {
        await browser.close();
        host.close();
        fs.rmSync(tmp, { recursive: true, force: true });
      });
      const page = await browser.newPage({ viewport: { width: 1440, height: 950 }, reducedMotion: "reduce" });
      const errors = [];
      page.on("pageerror", () => errors.push("script"));
      page.setDefaultTimeout(25000);
      const btn = (name) => page.getByRole("button", { name, exact: true }).last();
      const pick = async (name, option) => {
        await page.getByRole("button", { name: new RegExp("^" + name + " ·") }).press("Enter");
        await page.getByRole("option", { name: option, exact: true }).press("Enter");
      };
      const settings = page.getByRole("dialog", { name: "Field settings", exact: true });
      const rules = settings.locator("summary", { hasText: "Field conditions" });
      const capture = async (tag) => {
        const bounds = await settings.evaluate((d) => {
          const rows = [...d.querySelectorAll(".condition-pair")].map((el) =>
            [...el.querySelectorAll(".picker")].map((b) => b.getBoundingClientRect()),
          );
          return (
            d.scrollWidth <= d.clientWidth + 1 &&
            d.getBoundingClientRect().width <= innerWidth &&
            [...d.querySelectorAll(".body, .field-conditions, .condition-pair")].every(
              (n) => n.scrollWidth <= n.clientWidth + 1,
            ) &&
            rows.every(
              (pair) => pair.length === 2 && (pair[0].top !== pair[1].top || pair[0].height === pair[1].height),
            )
          );
        });
        assert.ok(bounds, "Conditions should fit with equal control heights on each row");
        if (process.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(
              process.env.KP_EVIDENCE,
              runtime + "-" + browserType.name() + "-rules-" + tag + ".png",
            ),
          });
      };
      const open = async (name) => {
        await btn("Configure " + name).click();
        await settings.waitFor();
      };
      const add = async (type, source, value, index = 1) => {
        await btn("Add condition").click();
        await pick("Rule " + index, type);
        await pick("Field " + index, source);
        await pick("Value " + index, value);
      };
      await page.goto("http://127.0.0.1:" + host.address().port + "/?view=fields");
      await page.waitForFunction(() => !!localStorage.getItem("kimepop.design.1"));
      await page.evaluate((runtime) => {
        const d = JSON.parse(localStorage.getItem("kimepop.design.1"));
        d.database = d.nodeDatabase = "sqlite";
        d.runtime = runtime;
        const field = (name, type, required = false, arg = "") => ({ name, type, required, arg, array: false });
        d.modules = d.modules.slice(0, 1);
        d.modules[0].fields = [
          field("title", "string", true),
          field("paid", "boolean", true),
          field("channel", "enum", true, "east,west"),
          field("invoice", "string"),
          field("note", "string"),
          field("comment", "string"),
        ];
        localStorage.setItem("kimepop.design.1", JSON.stringify(d));
      }, runtime);
      await page.reload();
      await open("note");
      assert.equal(await rules.count(), 1, "Field settings must expose conditional rules");
      await rules.press("Enter");
      await btn("Add condition").click();
      await pick("Rule 1", "Visible when");
      await pick("Field 1", "paid");
      await btn("Apply settings").click();
      await settings
        .getByRole("alert")
        .filter({ hasText: /choose.*value/i })
        .waitFor();
      assert.equal(await btn("Value 1 · Choose value").getAttribute("aria-invalid"), "true");
      await pick("Value 1", "True");
      assert.equal(await btn("Value 1 · True").getAttribute("aria-invalid"), null);
      await add("Visible when", "channel", "east", 2);
      assert.equal(
        await settings
          .getByText("Include note in responses only when paid is True and channel is east.", { exact: true })
          .count(),
        1,
        "Each rule has one readable preview.",
      );
      await btn("Value 2 · east").scrollIntoViewIfNeeded();
      await capture("wide");
      await rules.click();
      await page.keyboard.press("Escape");
      const warning = page.getByRole("dialog", { name: /discard changes/i });
      await warning.waitFor();
      await page.keyboard.press("Escape");
      await warning.waitFor({ state: "hidden" });
      await rules.click();
      await btn("Value 2 · east").waitFor();
      await page.setViewportSize({ width: 768, height: 750 });
      await page.emulateMedia({ colorScheme: "dark" });
      await btn("Value 2 · east").scrollIntoViewIfNeeded();
      await capture("middle");
      await page.setViewportSize({ width: 320, height: 520 });
      await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
      await page.emulateMedia({ forcedColors: "active" });
      await btn("Value 2 · east").press("Enter");
      await page.getByRole("option", { name: "west", exact: true }).waitFor();
      await capture("narrow-open");
      await page.keyboard.press("Escape");
      assert.ok(await btn("Value 2 · east").evaluate((b) => b === document.activeElement));
      await btn("Apply settings").click();
      await settings.waitFor({ state: "hidden" });
      await page.evaluate(() => (document.documentElement.style.fontSize = ""));
      await page.emulateMedia({ colorScheme: "light", forcedColors: "none" });
      await page.setViewportSize({ width: 1440, height: 950 });
      for (const [name, kind, value] of [
        ["invoice", "Required when", "True"],
        ["comment", "Editable when", "False"],
      ]) {
        await open(name);
        await rules.click();
        await add(kind, "paid", value);
        await btn("Apply settings").click();
        await settings.waitFor({ state: "hidden" });
      }
      for (const hint of ["Required condition", "Visibility condition", "Edit condition"])
        assert.equal(await page.locator("tr .rules").filter({hasText:hint}).count(), 1, hint);
      await page.reload();
      await open("note");
      await btn("Value 2 · east").waitFor();
      await btn("Cancel").click();
      const download = page.waitForEvent("download", { timeout: 80000 });
      await btn("Generate project").click();
      const files = unzipSync(fs.readFileSync(await (await download).path()));
      let specFile;
      for (const [name, bytes] of Object.entries(files)) {
        const file = path.resolve(tmp, name);
        assert.ok(file.startsWith(root + path.sep));
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, bytes);
        if (/product\.spec\.(js|json)$/.test(name)) specFile = file;
      }
      const saved = () => {
        delete require.cache[require.resolve(specFile)];
        return require(specFile).fields;
      };
      assert.deepEqual(saved().invoice.requiredWhen, { paid: true });
      assert.deepEqual(saved().comment.mutableWhen, { paid: false });
      assert.deepEqual(saved().note.visibleWhen, { paid: true, channel: "east" });
      await btn("Close").click();
      await btn("Open project").click();
      await btn("Choose folder…").click();
      await btn("Review changes").waitFor();
      const url = new URL(page.url());
      url.searchParams.set("view", "fields");
      url.searchParams.set("module", "product");
      await page.goto(url.href);
      await open("invoice");
      await btn("Value 1 · True").waitFor();
      await add("Required when", "channel", "east", 2);
      await btn("Apply settings").click();
      await btn("Review changes").click();
      await btn("Apply changes").click({ timeout: 75000 });
      await btn("Done").click();
      assert.deepEqual(saved().invoice.requiredWhen, { paid: true, channel: "east" });
      assert.deepEqual(saved().note.visibleWhen, { paid: true, channel: "east" });
      await page.reload();
      await open("invoice");
      await page.getByRole("button", { name: /^Value [12] · east$/ }).waitFor();
      assert.deepEqual(errors, []);
    },
  );
