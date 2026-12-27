const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { browserType } = require("./fixture-engine.cjs");
const { setup, marker, files, field } = require("../workspace-preview-fixture.cjs");

test(
  "a direct Go project displays checked field changes and explains withheld generated text",
  {
    skip: !process.env.KIMEPOP_GO,
    timeout: 170000,
  },
  async (t) => {
    const fs = require("node:fs");
    const { root } = require("../fixtures/database-review.cjs").fixture(t, "go", "index-pair", "sqlite");
    const paths = ["internal/modules/crmSurvey/module_gen.go", "internal/domain/crmSurvey/entity_gen.go"];
    for (const rel of paths) fs.appendFileSync(path.join(root, rel), "\n// " + marker + "\n");
    const host = await require("../../gui/server")({ port: 0, chooseFolder: async () => root });
    t.after(() => host.close());
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1240, height: 865 } });
    page.setDefaultTimeout(24000);
    const origin = "http://127.0.0.1:" + host.address().port;
    const response = await page.request.post(origin + "/choose", { data: {}, headers: { origin } });
    assert.equal(response.status(), 200);
    const { session } = await response.json();
    const b = (name) => page.getByRole("button", { name, exact: true }).first();
    const dialog = page.locator("dialog[open]").last();
    await page.goto(origin + "/?view=schema&module=crmSurvey#project=" + session);
    await b("Edit crmSurvey.rating").click();
    await b("Advanced settings").press("Enter");
    await dialog.getByText("Indexed", { exact: true }).click();
    await b("Apply settings").click();
    await b("Done").click();
    await b("Review changes").click();
    await b("Apply changes").waitFor({ timeout: 60000 });
    assert.ok(!(await dialog.textContent()).includes(marker));
    for (const [index, rel] of paths.entries()) {
      const item = dialog.locator("li details").filter({ hasText: rel });
      await item.locator("summary").press("Enter");
      if (index === 0) {
        assert.match(await item.innerText(), /Only verified public field changes/);
        assert.match(await item.locator("pre").textContent(), /rating.*index/);
      } else {
        assert.match(await item.innerText(), /No verified field comparison/);
        assert.equal(await item.locator("pre").count(), 0);
      }
    }
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "go-direct.png") });
    await page.keyboard.press("Escape");
    assert.ok(paths.every((rel) => fs.readFileSync(path.join(root, rel), "utf8").includes(marker)));
    assert.equal(fs.existsSync(path.join(root, ".kimepop", ".gui-backups")), false);
  },
);

test(
  "mixed owner review shows the complete checked field set for each selected runtime",
  { skip: !process.env.KIMEPOP_GO, timeout: 220000 },
  async (t) => {
    const evidence = process.env.KP_EVIDENCE;
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const app = await setup(t);
    const before = app.snapshot();
    const page = await browser.newPage({ viewport: { width: 768, height: 940 } });
    page.setDefaultTimeout(25000);
    let writes = 0;
    page.on("request", (req) => {
      if (req.url() === app.origin + "/apply") writes++;
    });
    const by = (role, name, parent = page) => parent.getByRole(role, { name, exact: true }).first();
    await page.goto(app.origin + "/?view=workspace&task=operations#project=" + app.token);
    await by("button", "Select visible").click();
    await by("button", "Task · Validate").click();
    await by("option", "Generate source").click();
    await by("button", "Preview source changes").click();
    const review = by("dialog", "Review generated source");
    await review.waitFor({ timeout: 90000 });
    const search = by("searchbox", "Find a changed file", review);
    const apply = review.getByRole("button", { name: /^Apply \d+ files$/ });
    const wanted = Array.from({ length: app.count }, (_, i) => field(i));
    for (const owner of app.services) {
      await search.fill(files[owner]);
      const item = review.locator("details");
      assert.equal(await item.count(), 1);
      await item.locator("summary").press("Enter");
      const seen = [];
      const pre = item.locator("pre");
      for (;;) {
        const text = await pre.innerText();
        assert.ok(!text.includes(marker));
        assert.match(text, owner === "invoicing" ? /: string/ : /type: String/);
        seen.push(...text.match(/line\d{3}/g));
        const next = by("button", "Next comparison page", item);
        if (await next.isDisabled()) break;
        await next.press("Enter");
        await pre.filter({ hasText: wanted[seen.length] }).waitFor();
      }
      assert.deepEqual(seen, wanted);
      assert.ok(await apply.isDisabled());
      if (evidence) await page.screenshot({ path: path.join(evidence, owner + ".png") });
    }
    await search.fill("");
    assert.ok(await apply.isEnabled());
    await by("button", "Cancel", review).click();
    assert.equal(writes, 0);
    assert.equal(app.snapshot(), before);
  },
);

test(
  "workspace source review finds every file and pages checked changes without writing source",
  {
    timeout: 210000,
  },
  async (t) => {
    const { KP_EVIDENCE: evidence, KP_AXE: axe } = process.env;
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const app = await setup(t, "node");
    const initial = app.snapshot();
    const page = await browser.newPage({ viewport: { width: 1440, height: 920 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(14000);
    const issues = [],
      writes = [];
    page.on("pageerror", (e) => issues.push(e.name));
    page.on("request", (req) => {
      if (req.url() === app.origin + "/apply") writes.push(true);
    });
    if (axe) await page.addInitScript({ path: axe });
    const by = (role, name, root = page) => root.getByRole(role, { name, exact: true }).first();
    const btn = (name, root) => by("button", name, root);
    await page.goto(app.origin + "/?view=workspace&task=operations#project=" + app.token);
    await by("searchbox", "Find a service").fill("orders");
    await btn("Select visible").click();
    await btn("Task · Validate").click();
    await by("option", "Generate source").press("Enter");
    const trigger = btn("Preview source changes");
    const firstPlan = page.waitForResponse((r) => r.url() === app.origin + "/review", { timeout: 70000 });
    await trigger.press("Enter");
    const review = by("dialog", "Review generated source");
    await review.waitFor({ timeout: 70000 });
    const approvedPlan = await (await firstPlan).json();
    assert.equal(app.snapshot(), initial);
    assert.ok(!(await review.innerText()).includes(marker));
    const query = by("searchbox", "Find a changed file", review);
    assert.equal(await query.count(), 1, "A project review needs a searchable list of file comparisons");
    const apply = review.getByRole("button", { name: /^Apply \d+ files?$/ });
    const inspect = async (name, width, mode, large = false) => {
      await page.setViewportSize({ width, height: 860 });
      await page.emulateMedia({
        colorScheme: mode === "dark" ? "dark" : "light",
        forcedColors: mode === "forced" ? "active" : "none",
      });
      await page.evaluate((big) => {
        document.documentElement.style.fontSize = big ? "200%" : "";
      }, large);
      if (evidence) await page.screenshot({ path: path.join(evidence, name + ".png") });
      const errors = await review.evaluate(
        async (dialog, audit) => {
          const widths = [
            dialog,
            ...dialog.querySelectorAll(".body,summary,details[open],.ws-steps,button,pre,footer"),
          ]
            .filter((el) => el.clientWidth && el.scrollWidth > el.clientWidth + 1)
            .map((el) => [el.localName, el.className, el.scrollWidth - el.clientWidth]);
          const violations = audit
            ? (
                await window.axe.run(dialog, {
                  runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
                })
              ).violations.map((v) => [v.id, v.nodes[0].target])
            : [];
          const heights = [...dialog.querySelectorAll(".ws-pages .ws-buttons,footer")]
            .map((group) =>
              [...group.querySelectorAll("button")].map((el) => el.offsetHeight).filter(Boolean),
            )
            .filter((values) => new Set(values).size > 1);
          return { widths, violations, heights };
        },
        !!axe && mode !== "forced",
      );
      assert.deepEqual(errors, { widths: [], violations: [], heights: [] }, name);
      if (name === "comparison") {
        const wrapped = await review
          .locator(".ws-pages button span")
          .evaluateAll((items) =>
            items.some(
              (item) =>
                item.getBoundingClientRect().height > parseFloat(getComputedStyle(item).lineHeight) + 1,
            ),
          );
        assert.equal(wrapped, false, "Desktop page labels should fit without breaking words");
        assert.ok(
          await query.evaluate((node) => parseFloat(getComputedStyle(node).borderRadius) >= 4),
          "The file search should use the shared control outline",
        );
      }
    };
    await inspect("register", 1440, "light");
    const total = Number((await apply.innerText()).match(/\d+/)[0]);
    assert.ok(total > 5);
    assert.equal(await review.locator("details").count(), total);
    await query.fill("impossible-no-match");
    await review.getByText("No matching files", { exact: true }).waitFor();
    assert.ok(await apply.isDisabled());
    await query.fill("order.swagger.js");
    const large = review.locator("details").filter({ hasText: files.document });
    await large.locator("summary").click();
    assert.match(await large.innerText(), /Saved/);
    assert.match(await large.innerText(), /Proposed/);
    assert.match(await large.innerText(), /bytes/);
    assert.match(await large.innerText(), /Review the complete file locally/);
    assert.ok(await apply.isDisabled());
    await inspect("metadata", 768, "forced");
    await query.fill("schema.js");
    const row = review.locator("details").filter({ hasText: files.orders });
    await row.locator("summary").press("Enter");
    const diff = row.locator("pre");
    await diff.waitFor();
    assert.match(await diff.innerText(), /line000/);
    assert.doesNotMatch(await diff.innerText(), /line096/);
    const next = btn("Next comparison page", row);
    const prior = btn("Previous comparison page", row);
    assert.ok(await prior.isDisabled());
    await next.press("Enter");
    await row.getByText(/line032/).waitFor();
    assert.ok(await next.evaluate((el) => document.activeElement === el));
    await inspect("comparison", 1440, "dark");
    await page.route("**/service", (route) => route.abort("failed"), { times: 1 });
    await next.click();
    await btn("Retry comparison", row).waitFor();
    assert.match(await diff.innerText(), /line032/);
    await query.fill("");
    assert.ok(await apply.isDisabled());
    await row.locator("summary").press("Enter");
    assert.equal(
      await btn("Retry comparison", row).count(),
      1,
      "Changing filters must not strand the failed comparison",
    );
    await btn("Retry comparison", row).click();
    await row.getByText(/line064/).waitFor();
    await next.press("Enter");
    await row.getByText(/line096/).waitFor();
    assert.ok(await next.isDisabled());
    await inspect("comparison-320", 320, "dark", true);
    await prior.press("Enter");
    await row.getByText(/line064/).waitFor();
    await prior.scrollIntoViewIfNeeded();
    await inspect("controls-320", 320, "dark", true);
    assert.ok(await apply.isEnabled());
    assert.ok(!(await review.textContent()).includes(marker));
    await page.route(
      "**/service",
      async (route) => {
        const response = await route.fetch();
        const approved = await response.json();
        await route.fulfill({
          response,
          json: { ...approved, index: approved.index + 1, diff: "wrongFileFixture" },
        });
      },
      { times: 1 },
    );
    await next.click();
    await row.getByText(/returned comparison does not match/).waitFor();
    assert.ok(!(await review.textContent()).includes("wrongFileFixture"));
    assert.ok(await apply.isDisabled());
    await page.keyboard.press("Escape");
    await review.waitFor({ state: "hidden" });
    assert.ok(await trigger.evaluate((el) => document.activeElement === el));
    assert.equal(await by("searchbox", "Find a service").inputValue(), "orders");
    // Substitute only the response identity after a genuine preview. Neither a
    // stale clean result nor another owner's plan may displace this selection.
    for (const response of [
      { ...approvedPlan, files: [], selectionScope: "different-folder" },
      { ...approvedPlan, regenerate: ["invoicing"] },
      { ...approvedPlan, files: [{ ...approvedPlan.files[0], path: files.invoicing }] },
    ]) {
      await page.route("**/review", (route) => route.fulfill({ json: response }), { times: 1 });
      await trigger.click();
      const wrong = page.getByText(/Review does not match the selected services/);
      await wrong
        .or(review)
        .or(page.getByText("Source is current", { exact: true }))
        .first()
        .waitFor();
      assert.ok(await wrong.isVisible(), "Unexpected review identity accepted");
      assert.equal(await review.count(), 0);
    }
    assert.equal(app.snapshot(), initial);
    assert.deepEqual(writes, []);
    assert.deepEqual(issues, []);
  },
);
