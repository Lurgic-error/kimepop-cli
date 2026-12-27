const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const { sample } = require("../fixtures/workflow-service.cjs");

for (const runtime of ["go", "node"])
  test(
    runtime +
      " offers only valid related statuses, preserves the draft and simulates without reading linked data",
    async (t) => {
      const { field, moduleSpec } = await import("../../gui/web/design.mjs");
      const host = await require("../../gui/server")({ port: "0", chooseFolder: null });
      t.after(() => host.close());
      const browser = await browserType.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width: 1440, height: 945 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(12000);
      const draft = await sample(runtime);
      const m = draft.modules[0];
      m.fields.push(
        { ...field("prior", "ref"), arg: "claim" },
        { ...field("others", "ref"), arg: "claim", array: true },
      );
      if (runtime === "node") {
        for (const [name, statuses, actions] of [
          ["label", [], ["find", "list"]],
          ["locked", ["draft"], ["create", "list"]],
        ]) {
          const record = moduleSpec(name);
          record.fields = [field("name", "string")];
          record.statuses = statuses;
          record.behavior = { actions };
          draft.modules.push(record);
          m.fields.push({ ...field(name + "Ref", "ref"), arg: name });
        }
      }
      await page.addInitScript((d) => {
        if (!localStorage.getItem("kimepop.design.1"))
          localStorage.setItem("kimepop.design.1", JSON.stringify(d));
      }, draft);
      const errors = [],
        writes = [];
      page.on("pageerror", (e) => errors.push(e.name));
      page.on("request", (r) => {
        if (r.method() !== "GET" || r.url().includes("/claims/")) writes.push(r.method());
      });
      await page.goto("http://127.0.0.1:" + host.address().port + "/?view=rules&module=claim");
      const modal = page.locator("dialog[open]").last();
      const btn = (name) => page.getByRole("button", { name, exact: true });
      const choice = modal.getByRole("button", { name: /^Field 1 · / });
      const option = page.getByRole("option", { name: "Related prior status · string", exact: true });
      const shot = async (label, element) => {
        await element.scrollIntoViewIfNeeded();
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
        assert.ok(
          await modal.evaluate((d) =>
            [d, ...d.querySelectorAll(".body,.wf-layout,button,input,.wf-block")].every(
              (el) => el.scrollWidth <= el.clientWidth + 2,
            ),
          ),
        );
        if (process.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(process.env.KP_EVIDENCE, [browserType.name(), runtime, label].join("-") + ".png"),
          });
      };
      await btn("Add rule").click();
      await modal.getByLabel("Rule ID").fill("priorReady");
      await choice.press("Enter");
      await option.waitFor();
      assert.equal(
        await page.getByRole("option", { name: /Related (labelRef|lockedRef|others) status/ }).count(),
        0,
      );
      const filter = page.getByLabel("Search Field 1", { exact: true });
      await filter.fill("related");
      assert.equal(await page.getByRole("option").count(), 1);
      await shot("wide", option);
      await page.keyboard.press("Escape");
      assert.ok(await choice.evaluate((el) => el === document.activeElement));
      await choice.click();
      await option.click();
      await modal.getByLabel("Value 1", { exact: true }).fill("submitted");
      await page.keyboard.press("Escape");
      await btn("Keep editing").click();
      assert.equal(await modal.getByLabel("Value 1", { exact: true }).inputValue(), "submitted");
      await page.setViewportSize({ width: 768, height: 900 });
      await page.emulateMedia({ colorScheme: "dark" });
      await shot("control", choice);
      assert.equal((await choice.boundingBox()).height,
        (await modal.getByRole("button", { name: /^Comparison 1 · / }).boundingBox()).height);
      await page.setViewportSize({ width: 320, height: 785 });
      await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
      await shot("narrow", choice);
      await choice.press("Enter");
      await filter.fill("related");
      assert.equal(await option.getAttribute("aria-selected"), "true");
      await shot("selected", option);
      await page.keyboard.press("Escape");
      assert.ok(await choice.evaluate((el) => el === document.activeElement));
      await btn("Review rule").click();
      await btn("Save rule").click();
      await btn("Test rule priorReady").waitFor();
      await page.reload();
      await btn("Test rule priorReady").click();
      const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")).modules[0]);
      assert.equal(stored.behavior.workflowPolicy.rules.at(-1).condition.all[0].field, "@related.prior.status");
      const fact = modal.getByLabel("Sample Related prior status", { exact: true });
      await fact.fill("draft");
      await btn("Run simulation").click();
      await modal.getByRole("status").filter({ hasText: "did not pass" }).waitFor();
      await fact.fill("submitted");
      await btn("Run simulation").click();
      const observed = modal.getByRole("status").filter({ hasText: "passed" });
      await observed.waitFor();
      await page.setViewportSize({ width: 960, height: 840 });
      await page.emulateMedia({ colorScheme: "light", forcedColors: "active" });
      await shot("outcome", observed);
      await page.keyboard.press("Escape");
      assert.deepEqual(writes, []);
      assert.deepEqual(errors, []);
    },
  );
