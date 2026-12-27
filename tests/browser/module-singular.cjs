const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { unzipSync } = require("fflate");
const gui = require("../../gui/server");
const { browserType } = require("./fixture-engine.cjs");

for (const runtime of ["go", "node"]) {
  test(
    runtime + " schema and wizard preview the explicit entity, role grant and persisted identifier",
    { timeout: 180000 },
    async (t) => {
      const { starter } = await import("../../gui/web/design.mjs");
      const host = await gui({ port: "0", chooseFolder: null });
      t.after(() => host.close());
      const browser = await browserType.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({
        viewport: { width: 1440, height: 940 },
        colorScheme: "light",
        reducedMotion: "reduce",
        acceptDownloads: true,
      });
      page.setDefaultTimeout(16000);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.name));
      const design = { ...starter(), runtime, nodeDatabase: "sqlite", database: "sqlite" };
      await page.addInitScript((d) => {
        if (!localStorage.getItem("kimepop.design.1"))
          localStorage.setItem("kimepop.design.1", JSON.stringify(d));
      }, design);
      const button = (name, root = page) => root.getByRole("button", { name, exact: true });
      const shot = (name) =>
        process.env.KP_EVIDENCE
          ? page.screenshot({ path: path.join(process.env.KP_EVIDENCE, runtime + "-" + name + ".png") })
          : undefined;
      const base = "http://127.0.0.1:" + host.address().port;
      await page.goto(base + "/?view=schema");
      await button("Add module", page.locator(".diagram-tools")).click();
      const dialog = page.locator("dialog[open]");
      const name = dialog.getByLabel("Module name", { exact: true });
      await name.fill("crmSurvey");
      const toggle = dialog.locator("summary").filter({ hasText: "Customize names" });
      if (!(await toggle.count())) await shot("before");
      assert.equal(await toggle.count(), 1, "Custom entity settings are available for an ordinary noun");
      await toggle.press("Enter");
      const singular = (root) => root.getByLabel("Singular name (optional)", { exact: true });
      const plural = (root) => root.getByLabel("Plural name (optional)", { exact: true });
      await singular(dialog).fill("customerNote");
      await plural(dialog).fill("replies");
      await name.fill("crmFeedback");
      assert.match(await dialog.innerText(), /customerNoteId/);
      assert.match(await dialog.innerText(), /customerNote:read/);
      assert.match(await dialog.innerText(), /\/replies/);
      for (const [width, theme, forced, size] of [
        [1440, "light", "none", 100],
        [768, "dark", "none", 100],
        [768, "light", "active", 100],
        [320, "dark", "none", 200],
      ]) {
        await page.setViewportSize({ width, height: width === 320 ? 720 : 940 });
        await page.emulateMedia({ colorScheme: theme, forcedColors: forced });
        await page.evaluate((size) => (document.documentElement.style.fontSize = size + "%"), size);
        await singular(dialog).focus();
        assert.ok(
          await dialog.evaluate((el) =>
            [el, ...el.querySelectorAll(".module-naming,summary,input,button")].every(
              (x) => x.scrollWidth <= x.clientWidth + 1 || x.tagName === "INPUT",
            ),
          ),
        );
        assert.equal(
          await singular(dialog).evaluate((el) => el.offsetHeight),
          await plural(dialog).evaluate((el) => el.offsetHeight),
        );
        await shot("singular-" + width + "-" + (forced === "active" ? "forced" : theme));
      }
      await button("Create module", dialog).click();
      await page.setViewportSize({ width: 1440, height: 940 });
      await page.evaluate(() => (document.documentElement.style.fontSize = ""));
      await button("Edit module crmFeedback").click();
      assert.equal(await singular(dialog).inputValue(), "customerNote");
      assert.equal(await plural(dialog).inputValue(), "replies");
      await singular(dialog).fill("crmCase");
      await button("Apply changes", dialog).click();
      const preview = page.locator("#preview");
      assert.match(await preview.innerText(), /crmFeedback --singular crmCase --plural replies/);
      await page.reload();
      await button("Edit module crmFeedback").waitFor();
      await page.goto(base + "/?view=create-module");
      const main = page.locator("#editor");
      await main.getByLabel("Module name", { exact: true }).fill("equipment");
      await singular(main).fill("--invalid");
      await button("Continue", main).click();
      assert.equal(await singular(main).getAttribute("aria-invalid"), "true");
      assert.ok(await singular(main).evaluate((el) => el === document.activeElement));
      await singular(main).fill("device");
      await button("Continue", main).click();
      await button("Review module", main).click();
      await main.getByText("device", { exact: true }).waitFor();
      await shot("review");
      await button("Back", main).click();
      await button("Back", main).click();
      assert.equal(await singular(main).inputValue(), "device");
      await button("Continue", main).click();
      await button("Review module", main).click();
      await button("Add module", main).click();
      await button("Edit fields", main).click();
      assert.match(await preview.innerText(), /equipment --singular device/);
      const file = page.waitForEvent("download", { timeout: 90000 });
      await button("Generate project", page.locator("#top")).click();
      const files = unzipSync(fs.readFileSync(await (await file).path()));
      for (const [module, entity] of [
        ["crmFeedback", "crmCase"],
        ["equipment", "device"],
      ]) {
        const key = Object.keys(files).find((k) =>
          k.endsWith("/" + module + "/" + entity + ".spec." + (runtime === "go" ? "json" : "js")),
        );
        assert.ok(key, entity + " source definition in generated service");
        const raw = Buffer.from(files[key]).toString();
        assert.match(raw, new RegExp('"singular":\\s*"' + entity + '"'));
        assert.ok(Object.values(files).some((data) => Buffer.from(data).includes(entity + "Id")));
      }
      assert.deepEqual(errors, []);
    },
  );
}

for (const runtime of ["go", "node"]) {
  test(
    runtime +
      " existing service review shows exact named parent and child definitions and locks them on reopen",
    { timeout: 210000 },
    async (t) => {
      const go = runtime === "go";
      const f = require("../fixtures/source-graph.cjs").fixture(t, go);
      f.run("m", "journal", "-f", "title:string!");
      const { origin, session } = await f.open();
      const browser = await browserType.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({
        viewport: { width: 1366, height: 850 },
        colorScheme: "dark",
        reducedMotion: "reduce",
      });
      page.setDefaultTimeout(16000);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.name));
      const button = (name, root = page) => root.getByRole("button", { name, exact: true });
      const dialog = page.locator("dialog[open]").last();
      const shot = (name) =>
        process.env.KP_EVIDENCE
          ? page.screenshot({
              path: path.join(process.env.KP_EVIDENCE, runtime + "-existing-" + name + ".png"),
            })
          : undefined;
      const modules = go ? "internal/modules/" : "src/modules/";
      const target = (mod, entity) => modules + mod + "/" + entity + ".spec." + (go ? "json" : "js");
      const source = path.join(f.root, modules, "journal", go ? "hooks.go" : "use-cases/listJournals.js");
      fs.appendFileSync(source, "\n// Preserve my authored policy.\n");
      const authored = fs.readFileSync(source);
      await page.goto(origin + "/?view=schema&module=journal#project=" + session);
      const parent = target("crmFeedback", "customerNote");
      const child = target("crmFeedback/equipment", "device");
      for (const [name, singular, plural] of [
        ["crmFeedback", "customerNote", "replies"],
        ["equipment", "device", ""],
      ]) {
        await button("Add module", page.locator(".diagram-tools")).click();
        await dialog.getByLabel("Module name", { exact: true }).fill(name);
        if (singular === "device") {
          const choose = dialog.getByRole("button", { name: /^Parent module/ });
          await choose.press("Enter");
          await page.keyboard.press("Escape");
          assert.ok(await choose.evaluate((el) => el === document.activeElement));
          await choose.click();
          await page.getByRole("option", { name: "crmFeedback", exact: true }).click();
          assert.ok(await choose.evaluate((el) => el === document.activeElement));
        }
        await dialog.getByLabel("Singular name (optional)", { exact: true }).fill(singular);
        if (plural) await dialog.getByLabel("Plural name (optional)", { exact: true }).fill(plural);
        await button("Create module", dialog).click();
        await dialog.waitFor({ state: "hidden" });
      }
      await button("Review changes").click();
      await button("Apply changes", dialog).waitFor({ timeout: 90000 });
      const files = await dialog.locator(".files").innerText();
      for (const rel of [parent, child]) {
        assert.ok(files.includes(rel));
        assert.equal(fs.existsSync(path.join(f.root, rel)), false);
      }
      assert.equal(files.includes(path.relative(f.root, source)), false);
      await shot("review");
      await button("Apply changes", dialog).click();
      await button("Done", dialog).click({ timeout: 60000 });
      assert.ok(fs.readFileSync(path.join(f.root, child), "utf8").includes('"customerNote"'));
      assert.deepEqual(fs.readFileSync(source), authored);
      await page.reload();
      await button("Edit module crmFeedback").click();
      assert.equal(await dialog.getByLabel("Module name", { exact: true }).evaluate((el) => el.readOnly), true);
      assert.equal(await dialog.getByLabel("Singular name (optional)", { exact: true }).count(), 0);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      await shot("saved");
      assert.deepEqual(errors, []);
    },
  );
}
