const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { browserType } = require("./fixture-engine.cjs");
const workspace = require("../workspace-fixture.cjs");
const host = require("../../gui/server");
const blocked = "Blocked by external dependency";
const omitted = "Not applicable";
const evidence = "Assess from evidence";
const reason = "Awaiting an approved partner environment.";

async function browser(t) {
  const agent = await browserType.launch();
  t.after(() => agent.close());
  const page = await agent.newPage({ viewport: { width: 1440, height: 850 }, reducedMotion: "reduce" });
  if (process.env.KP_AXE) await page.addInitScript({ path: process.env.KP_AXE });
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.name));
  t.after(() => assert.deepEqual(errors, []));
  page.setDefaultTimeout(15000);
  const button = (name, root = page) => root.getByRole("button", { name, exact: true }).first();
  const dialog = page.locator("dialog[open]").last();
  const assessment = page.getByRole("button", { name: /^Assessment ·/ });
  const choose = async (name, value, root = dialog) => {
    await root.getByRole("button", { name: new RegExp("^" + name + " ·") }).press("Enter");
    await page.getByRole("option", { name: value, exact: true }).press("Enter");
  };
  const capture = async (name, root) => {
    if (process.env.KP_EVIDENCE) await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, name + ".png") });
    if (!root) return;
    const check = await root.evaluate(async (host) => {
      const issues = window.axe ? await window.axe.run(host, {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
      }) : null;
      const wide = [host, ...host.querySelectorAll(".body,.link-chip,.link-section,button,form,textarea,footer")]
        .filter((n) => n.clientWidth && n.scrollWidth > n.clientWidth + 1)
        .map((n) => n.getAttribute("aria-label") || n.className || n.nodeName);
      const ids = Array.from(document.querySelectorAll("[id]"), (n) => n.id);
      return { duplicates: ids.length - new Set(ids).size, wide, violations: issues?.violations.map((i) => i.id) || [] };
    });
    assert.deepEqual(check, { duplicates: 0, wide: [], violations: [] }, name);
  };
  const download = async (type, root = page) => {
    const downloading = page.waitForEvent("download");
    await button("Download " + type, root).click();
    const file = await downloading;
    assert.equal(await file.failure(), null);
    const bytes = fs.readFileSync(await file.path(), "utf8");
    return type === "JSON" ? JSON.parse(bytes) : bytes;
  };
  return { page, dialog, button, assessment, choose, capture, download };
}

test("Go design owner exceptions preserve edits, isolate evidence and round-trip through local drafts", async (t) => {
  const { scenario } = await import("../../examples/designer/scenario.mjs");
  const data = scenario();
  data.runtime = "go";
  data.architecture.requirements = [];
  const server = await host({ port: 0, chooseFolder: null });
  t.after(() => server.close());
  const { page, dialog, button, choose, assessment, capture, download } = await browser(t);
  await page.addInitScript((d) => {
    if (!localStorage.getItem("kimepop.design.1")) localStorage.setItem("kimepop.design.1", JSON.stringify(d));
  }, data);
  const read = () => page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")).architecture);
  await page.goto("http://127.0.0.1:" + server.address().port + "/?view=architecture");
  await button("Project catalogue").click();
  await button("Requirements").click();
  const before = await read();
  await button("Add requirement").press("Enter");
  if (!(await assessment.count())) await capture("requirement-before");
  assert.equal(await assessment.count(), 1);
  await dialog.getByLabel("Requirement ID").fill("EXT-1");
  await dialog.getByLabel("Acceptance criteria").fill("Send approved sample data.");
  await choose("Service", "beta");
  await choose("Module", "entry");
  await choose("API operation", "list");
  await assessment.press("Enter");
  assert.deepEqual(await dialog.getByRole("option").allTextContents(), [evidence, omitted, blocked]);
  await page.keyboard.press("Escape");
  assert.ok(await assessment.evaluate(n => document.activeElement === n));
  await choose("Assessment", blocked);
  await button("Save requirement", dialog).click();
  await dialog.getByRole("alert").filter({ hasText: /owner/i }).waitFor();
  await dialog.getByLabel("Owner", { exact: true }).fill("Partner team");
  await button("Save requirement", dialog).press("Enter");
  await dialog.getByRole("alert").filter({ hasText: /reason/i }).waitFor();
  const input = dialog.getByLabel("Reason", { exact: true });
  await input.fill("Bearer private-marker");
  await button("Save requirement", dialog).click();
  await dialog.getByRole("alert").filter({ hasText: /private|credential/i }).waitFor();
  assert.equal((await read()).requirements.length, 0);
  await input.fill(reason);
  await choose("Assessment", evidence);
  assert.equal(await input.count(), 0);
  await choose("Assessment", blocked);
  assert.equal(await input.inputValue(), reason);
  if (await page.evaluate(() => Boolean(window.navigation))) {
    const url = page.url();
    await page.evaluate(() => history.back());
    await button("Keep editing").click();
    assert.equal(page.url(), url);
    assert.equal(await input.inputValue(), reason);
  }
  for (const [width, colorScheme, forcedColors] of [[1440, "light", "none"], [768, "dark", "active"], [320, "dark", "none"]]) {
    await page.setViewportSize({ width, height: 820 });
    await page.emulateMedia({ colorScheme, forcedColors, reducedMotion: "reduce" });
    await page.evaluate((w) => document.documentElement.style.setProperty("font-size", w === 320 ? "200%" : "100%", "important"), width);
    await assessment.evaluate(n => n.scrollIntoView({ block: "center" }));
    await capture("edit-" + width, dialog);
    assert.ok(await dialog.locator("textarea").evaluateAll(nodes => nodes.every(n => {
      const style = getComputedStyle(n);
      const height = n.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
      return height <= (n.rows + 1) * parseFloat(style.lineHeight);
    })), "Short answers use the declared number of rows");
    assert.ok(await assessment.locator(".choice").evaluate(n => n.scrollWidth <= n.clientWidth + 1), "Full assessment at " + width);
    await assessment.click();
    await dialog.getByRole("option", { name: blocked }).waitFor();
    assert.ok(await dialog.getByRole("option").evaluateAll(nodes => nodes.every(n => {
      const title = n.querySelector(".choice");
      return title && title.clientWidth && title.scrollWidth <= title.clientWidth + 1;
    })), "Full option labels at " + width);
    if (width === 320) await capture("options-320");
    await page.keyboard.press("Escape");
    assert.ok(await assessment.evaluate(n => document.activeElement === n));
  }
  await page.keyboard.press("Escape");
  await button("Keep editing").click();
  assert.equal(await input.inputValue(), reason);
  await button("Save requirement", dialog).click();
  await button("Edit EXT-1").waitFor();
  assert.deepEqual(await read(), { ...before, requirements: [
    { id: "EXT-1", service: "beta", module: "entry", operation: "list", workflow: "", rule: "",
      test: "", owner: "Partner team", criteria: "Send approved sample data.", disposition: "externalBlock", reason },
  ] });
  const prompt = page.getByRole("searchbox", { name: "Find requirements" });
  assert.ok(await prompt.evaluate(n => {
    const c = getComputedStyle(n);
    const ctx = document.createElement("canvas").getContext("2d");
    ctx.font = c.font;
    return ctx.measureText(n.placeholder).width <= n.clientWidth - parseFloat(c.paddingLeft) - parseFloat(c.paddingRight);
  }), "Search hint fits");
  await button("Edit EXT-1").evaluate(n => n.scrollIntoView({ block: "center" }));
  await capture("saved-320", page.locator(".project-catalogue"));
  await page.setViewportSize({ width: 1440, height: 850 });
  await page.reload();
  await button("Edit EXT-1").click();
  assert.equal(await input.inputValue(), reason);
  await button("Cancel", dialog).click();
  await button("Add requirement").click();
  await dialog.getByLabel("Requirement ID").fill("EXT-2");
  await dialog.getByLabel("Acceptance criteria").fill("Allow secondary parties.");
  await dialog.getByLabel("Owner", { exact: true }).fill("Intake");
  await choose("Service", "alpha");
  await choose("Assessment", omitted);
  await input.fill("No secondary parties in this service.");
  await button("Save requirement", dialog).click();
  const search = page.getByRole("searchbox", { name: "Find requirements" });
  await search.fill("blocked by external");
  assert.equal(await button("Edit EXT-2").count(), 0);
  await search.fill("EXT-");
  await button("Review evidence").press("Enter");
  await button("All", dialog).waitFor();
  const gaps = await download("JSON", dialog);
  assert.deepEqual(gaps.rows.map(r => r.id), ["EXT-1"]);
  assert.deepEqual(gaps.counts, { requirements: 2, reviewed: 2, responses: 0, gaps: 1, notApplicable: 1, exported: 1 });
  await button("All", dialog).click();
  const all = await download("JSON", dialog);
  assert.deepEqual(all.rows.map(r => r.state), [blocked, omitted]);
  assert.doesNotMatch(JSON.stringify(all), /Partner team|approved partner/);
  await capture("evidence-dark", dialog);
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Review evidence");
  assert.equal(await search.inputValue(), "EXT-");
  await search.fill(omitted);
  await button("Review evidence").click();
  await button("Download JSON", dialog).waitFor();
  assert.match(await dialog.innerText(), /No applicable requirements/);
  assert.doesNotMatch(await dialog.innerText(), /No evidence gaps/);
  const excluded = await download("JSON", dialog);
  assert.deepEqual(excluded.counts, { requirements: 2, reviewed: 1, responses: 0, gaps: 0, notApplicable: 1, exported: 1 });
  assert.equal(excluded.scope, "all");
  assert.deepEqual(excluded.rows.map(r => r.id), ["EXT-2"]);
  await capture("no-applicable-results", dialog);
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Review evidence");
  await button("Documentation").click();
  await button("Prepare report").click();
  await page.getByText(reason, { exact: true }).waitFor();
  const full = await download("JSON");
  assert.deepEqual(full.rows.map(r => [r.verdict, r.assertion]), [[blocked, "Not verified"], [omitted, "Not verified"]]);
  assert.match(await download("CSV"), /Awaiting an approved partner/);
  assert.equal(full.counts.observations, 0);
  await capture("report-dark", page.locator(".project-catalogue"));
  await button("Requirements").click();
  await search.fill("blocked by external");
  await button("Edit EXT-1").click();
  await dialog.getByLabel("Owner", { exact: true }).fill("Payments");
  await button("Save requirement", dialog).click();
  await button("Edit EXT-1").waitFor();
  assert.equal(await search.inputValue(), "blocked by external");
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Edit EXT-1", null, { timeout: 2000 });
  await button("Edit EXT-1").press("Enter");
  await choose("Assessment", evidence);
  await button("Save requirement", dialog).press("Enter");
  await page.getByText("No matching requirements", { exact: true }).waitFor();
  assert.equal(await search.inputValue(), "blocked by external");
  await page.getByText(/EXT-1.*no longer matches/i).waitFor();
  assert.ok(await search.evaluate(n => document.activeElement === n));
  const saved = await read();
  assert.ok(!Object.hasOwn(saved.requirements[0], "reason") && !Object.hasOwn(saved.requirements[0], "disposition"));
  assert.equal(saved.requirements[0].owner, "Payments");
  assert.equal(saved.requirements[1].disposition, "notApplicable");
  await capture("cleared-filter");
});

test("existing Node.js workspace saves only the reviewed disposition and retains linked test safeguards", {
  timeout: 140000,
}, async (t) => {
  const app = await workspace(t, "node");
  const snapshot = await app.read();
  const { architecture } = await app.request("/architecture", { revision: snapshot.revision });
  const requirement = { id: "EXTERNAL", service: "catalog", module: "product", workflow: "", rule: "",
    operation: "GET /api/v1/products", test: randomUUID(), owner: "Partner", criteria: "Verify the approved connection." };
  const unrelated = { ...requirement, id: "UNCHANGED", service: "vendors", module: "", test: "", operation: "" };
  architecture.requirements = [requirement, unrelated];
  const plan = await app.review(snapshot, { operation: "architecture", architecture });
  await app.apply(plan);
  const saved = () => JSON.parse(fs.readFileSync(path.join(app.root, "project.kimepop.json"), "utf8"));
  const before = saved();
  const session = await app.pick();
  const { page, dialog, assessment, button, choose, capture } = await browser(t);
  const view = app.origin + "/?view=workspace&map=architecture&catalogue=requirements&projectId=" +
    architecture.project.id + "#project=" + session;
  await page.goto(view);
  await button("Edit EXTERNAL").click();
  assert.equal(await assessment.count(), 1);
  assert.ok(await assessment.isDisabled());
  await button("Unlink test", dialog).click();
  assert.ok(await assessment.isEnabled());
  await choose("Assessment", blocked);
  assert.equal(await button("Load API tests", dialog).count(), 0);
  await dialog.getByLabel("Reason", { exact: true }).fill(reason);
  await button("Save requirement", dialog).click();
  await button("Review architecture").click();
  const save = button("Save architecture", dialog);
  await save.waitFor();
  assert.match(await dialog.innerText(), /EXTERNAL.*Blocked by external dependency.*Awaiting an approved partner/);
  assert.deepEqual(saved(), before);
  await capture("workspace-review");
  const outcome = page.waitForResponse(r => r.url().endsWith("/apply"));
  await save.click();
  assert.equal((await outcome).status(), 200);
  const expected = { ...requirement, operation: "", test: "", disposition: "externalBlock", reason };
  assert.deepEqual(saved(), { ...before, requirements: [expected, unrelated] });
  await page.goto(view);
  await button("Edit EXTERNAL").click();
  assert.equal(await dialog.getByLabel("Reason", { exact: true }).inputValue(), reason);
  await choose("Assessment", evidence);
  await button("Load API tests", dialog).waitFor();
  await dialog.getByLabel("Owner", { exact: true }).fill("Deliberate draft");
  await page.keyboard.press("Escape");
  await button("Keep editing").click();
  assert.equal(await dialog.getByLabel("Owner", { exact: true }).inputValue(), "Deliberate draft");
  assert.deepEqual(saved(), { ...before, requirements: [expected, unrelated] });
  await dialog.getByLabel("Owner", { exact: true }).fill("Partner");
  await button("Save requirement", dialog).click();
  await button("Review architecture").click();
  await save.waitFor();
  assert.match(await dialog.innerText(), /Awaiting an approved partner.*→.*EXTERNAL/);
  const removal = page.waitForResponse(r => r.url().endsWith("/apply"));
  await save.click();
  assert.equal((await removal).status(), 200);
  assert.deepEqual(saved(), { ...before, requirements: [{ ...requirement, test: "", operation: "" }, unrelated] });
});

test("saving an owner beyond the first 50 matches restores the matching row and filter", async (t) => {
  const { scenario } = await import("../../examples/designer/scenario.mjs");
  const design = scenario();
  design.runtime = "node";
  design.architecture.requirements = Array.from({ length: 58 }, (_, i) => ({
    id: "OUT-" + (i + 1), owner: "Finance", criteria: "Check eligibility.",
    service: "beta", module: "", workflow: "", rule: "", operation: "", test: "",
    disposition: "externalBlock", reason,
  }));
  const server = await host({ port: 0, chooseFolder: null });
  t.after(() => server.close());
  const { page, button, dialog } = await browser(t);
  await page.addInitScript(d => localStorage.setItem("kimepop.design.1", JSON.stringify(d)), design);
  await page.goto("http://127.0.0.1:" + server.address().port + "/?view=architecture");
  await button("Project catalogue").click();
  await button("Requirements").click();
  const search = page.getByRole("searchbox", { name: "Find requirements" });
  await search.fill("blocked by external");
  assert.equal(await button("Edit OUT-55").count(), 0);
  await button("Show more requirements").click();
  const top = await button("Edit OUT-55").evaluate(n => {
    n.scrollIntoView({ block: "center" });
    return n.getBoundingClientRect().top;
  });
  await button("Edit OUT-55").click();
  await dialog.getByLabel("Owner", { exact: true }).fill("Operations");
  await button("Save requirement", dialog).click();
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Edit OUT-55");
  assert.equal(await search.inputValue(), "blocked by external");
  assert.equal(await button("Edit OUT-58").count(), 1, "Keep the existing batch of rendered matches");
  const returned = await button("Edit OUT-55").evaluate(n => n.getBoundingClientRect().top);
  assert.ok(Math.abs(returned - top) <= 2, "Restore the edited row at its previous position");
  const records = await page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")).architecture.requirements);
  assert.equal(records.length, 58);
  assert.deepEqual(records.filter(r => r.owner === "Operations").map(r => r.id), ["OUT-55"]);
});
