const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const host = require("../../gui/server");
const { browserType } = require("./fixture-engine.cjs");

test("documentation exports one captured project and withholds a denied replacement", async (t) => {
  const { scenario } = await import("../../examples/designer/scenario.mjs");
  const { ownersOf } = await import("../../gui/web/project-model.mjs");
  const design = scenario();
  const a = design.architecture;
  const saved = {
    id: "PRINT-1", service: "beta", module: "entry", workflow: "", rule: "",
    operation: "GET /api/v1/entries", test: randomUUID(), owner: "Billing", criteria: "Verify access.",
  };
  a.requirements = [saved, { ...saved, id: "PRINT-2" }];
  const library = { revision: "a".repeat(64), tests: [{
    id: saved.test, module: saved.module, route: saved.operation, stale: false,
    result: { runId: randomUUID(), at: new Date().toISOString(), source: "a".repeat(64), status: 401, passed: true },
  }] };
  const server = await host({ port: "0", chooseFolder: null });
  t.after(() => server.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 880 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.name));
  if (process.env.KP_AXE) await page.addInitScript({ path: process.env.KP_AXE });
  await page.addInitScript((d) => localStorage.setItem("kimepop.design.1", JSON.stringify(d)), design);
  await page.goto("http://127.0.0.1:" + server.address().port +
    "/?view=architecture&catalogue=documentation&projectId=" + a.project.id);
  await page.getByRole("button", { name: "Prepare report", exact: true }).waitFor();
  // Use the real report component and downloads. Only the timing and outcome of
  // its read-only lookup are controlled here. service-activity covers live runs.
  await page.evaluate(async ({ a, modules, services, library }) => {
    const { projectCatalogue } = await import("/project-catalogue.js");
    const mounted = document.querySelector(".project-catalogue");
    const root = mounted.parentElement;
    mounted.remove();
    const ctx = {
      root, a, modules, services, signal: new AbortController().signal,
      async evidence() {
        if (window.deny) throw Object.assign(Error("private-provider-error"), { httpStatus: 403 });
        await new Promise((resolve) => { window.resumeReport = resolve; });
        return library;
      },
    };
    window.changeSelection = () => {
      ctx.a.requirements.pop();
      ctx.a.project.name = "Edited while preparing";
      window.resumeReport();
    };
    projectCatalogue(ctx, "documentation", () => {});
  }, { a, modules: design.modules, services: ownersOf(design), library });
  const area = page.locator(".project-catalogue");
  const button = (name) => area.getByRole("button", { name, exact: true });
  const capture = async (name) => {
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "full-" + name + ".png") });
  };
  await button("Prepare report").press("Enter");
  await page.waitForFunction(() => !!window.resumeReport);
  assert.ok(await button("Prepare report").isDisabled());
  await page.evaluate(() => window.changeSelection());
  await button("Download JSON").waitFor();
  await capture("prepared");
  const download = async (format) => {
    const next = page.waitForEvent("download");
    await button("Download " + format).click();
    return fs.readFileSync(await (await next).path(), "utf8");
  };
  const report = JSON.parse(await download("JSON"));
  assert.equal(report.project.name, a.project.name);
  assert.deepEqual(report.rows.map((r) => r.id), ["PRINT-1", "PRINT-2"]);
  assert.equal(report.counts.checks, 1);
  assert.equal(report.counts.observations, 2);
  const csv = await download("CSV");
  assert.ok(csv.includes(report.id) && csv.includes(a.project.id));
  assert.deepEqual(csv.split(/\r?\n/).filter(Boolean).slice(1).map((r) => r.split('"')[3]), ["PRINT-1", "PRINT-2"]);
  for (const type of ["HTML", "Markdown"]) {
    const published = await download(type);
    for (const id of [report.id, a.project.id, saved.test, a.resources[0].id, "PRINT-1", "PRINT-2"]) {
      assert.ok(published.includes(id));
    }
    assert.match(published, /Service checks/);
    assert.doesNotMatch(published, /Edited while preparing|private-provider-error/);
  }
  assert.match(await area.innerText(), /Design with saved API checks/);
  assert.match(await area.innerText(), /1 distinct check/);
  const sections = area.locator("summary").filter({ hasText: "Included sections" });
  await sections.press("Enter");
  await area.getByText("Service checks", { exact: true }).waitFor();
  await sections.press("Enter");
  for (const [width, colorScheme, forcedColors] of [
    [1440, "light", "none"], [768, "light", "active"], [320, "dark", "none"],
  ]) {
    await page.setViewportSize({ width, height: 840 });
    await page.emulateMedia({ colorScheme, forcedColors, reducedMotion: "reduce" });
    await page.evaluate((w) => { document.documentElement.style.fontSize = w === 320 ? "200%" : "100%"; }, width);
    await area.getByText("Report ready", { exact: true }).scrollIntoViewIfNeeded();
    assert.ok(await area.evaluate((root) => [root, ...root.querySelectorAll(".catalogue-results,.link-section,.catalogue-actions")]
      .every((n) => !n.getBoundingClientRect().width || n.scrollWidth <= n.clientWidth + 1)));
    const heights = await area.getByRole("button", { name: /^Download / }).evaluateAll((buttons) =>
      buttons.map((button) => button.getBoundingClientRect().height));
    assert.equal(heights.length, 4);
    assert.equal(new Set(heights).size, 1);
    if (process.env.KP_AXE) {
      const violations = await area.evaluate(async (root) => (await window.axe.run(root, {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
      })).violations.map((v) => v.id));
      assert.deepEqual(violations, [], "report " + width);
    }
    await capture(width);
  }
  await page.evaluate(() => { window.deny = true; });
  await button("Prepare report").click();
  await area.getByText("Report unavailable", { exact: true }).evaluate((el) => el.scrollIntoView({ block: "center" }));
  assert.equal(await area.getByRole("button", { name: /^Download / }).count(), 0);
  assert.doesNotMatch(await area.innerText(), /private-provider-error/);
  await capture("denied");
  assert.deepEqual(errors, []);
});
