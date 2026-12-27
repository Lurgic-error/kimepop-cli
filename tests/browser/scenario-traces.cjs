const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path");
const { tracedProject, expected, hidden } = require("../fixtures/scenario-traces.cjs");
const { browserType } = require("./fixture-engine.cjs");
for (const runtime of ["node", "go"]) {
  const skip = process.env.KP_OPERATIONS_LIVE !== "1" || (runtime === "go" && !process.env.KIMEPOP_GUI_TEST_GO);
  test(
    runtime + " private generated trace preserves failure filters, keyboard disclosure and download scope",
    { skip, timeout: 250000 },
    async (t) => {
      const { root } = await tracedProject(t, runtime);
      const host = await require("../../gui/server")({ port: "0", chooseFolder: async () => root });
      t.after(() => host.close());
      const browser = await browserType.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width: 1440, height: 980 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(11000);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.name));
      const origin = "http://127.0.0.1:" + host.address().port;
      const result = await page.request.post(origin + "/choose", { headers: { Origin: origin }, data: {} });
      const session = (await result.json()).session;
      assert.ok(session);
      await page.goto(origin + "/?view=rules&module=claim#project=" + session);
      const button = (name) => page.getByRole("button", { name, exact: true });
      const dialog = page.getByRole("dialog", { name: "Scenario coverage", exact: true });
      const trace = (id) => dialog.locator("summary").filter({ hasText: "Rule trace · " + id });
      const shot = async (label, target) => {
        await target.scrollIntoViewIfNeeded();
        if (process.env.KP_EVIDENCE)
          await dialog.screenshot({
            path: path.join(process.env.KP_EVIDENCE, browserType.name() + "-" + runtime + "-" + label + ".png"),
          });
        assert.deepEqual(
          await dialog.evaluate((d) =>
            [d, ...d.querySelectorAll(".body,.coverage-rows,.coverage-actions,details,summary,li,button")]
              .filter((e) => e.scrollWidth > e.clientWidth + 2)
              .map((e) => e.tagName + "." + e.className),
          ),
          [],
          label + " fits horizontally",
        );
        assert.doesNotMatch(await dialog.innerText(), hidden);
      };
      await button("Scenario coverage").click();
      await button("Run generated tests").click();
      await button("Start tests").press("Enter");
      await dialog.getByText("6 passed · 2 failed · 0 skipped", { exact: true }).waitFor({ timeout: 160000 });
      assert.equal(await trace("wrong").count(), 1, "show the trace for the failed generated rule");
      assert.equal(
        await dialog.locator("details:not([open]) li").count(),
        0,
        "Do not render thousands of collapsed comparisons",
      );
      assert.ok(
        await dialog.evaluate((d) => d.querySelector('[role="status"]') === document.activeElement),
        "Return focus to the run outcome",
      );
      const pinnedHeader = async () => {
        assert.ok(
          await dialog.evaluate((d) => {
            const box = d.getBoundingClientRect(),
              head = d.querySelector("header").getBoundingClientRect();
            return (
              d.scrollTop === 0 && Math.abs(head.top - box.top) < 2 && Math.abs(box.right - window.innerWidth) < 2
            );
          }),
          "Keep the coverage header fixed while inspecting results",
        );
      };
      await trace("wrong").press("Enter");
      await dialog.getByText("Condition 2 · False", { exact: true }).waitFor();
      await shot("wide", trace("wrong"));
      await pinnedHeader();
      assert.ok(
        await dialog.evaluate((d) => {
          const list = d.querySelector("details[open]"),
            step = list.querySelector("li");
          return (
            Math.abs(list.clientWidth - step.clientWidth) <= 1 &&
            [...d.querySelectorAll(".coverage-actions")].every(
              (bar) => new Set([...bar.querySelectorAll("button")].map((b) => b.offsetHeight)).size === 1,
            )
          );
        }),
        "Full-width steps and matching action heights",
      );
      assert.match(await dialog.innerText(), /Observed · Deny · Condition not met/);
      assert.match(await dialog.innerText(), /Condition 2 · False/);
      if (runtime === "go") assert.match(await dialog.innerText(), /Condition 3 · Skipped/);
      await trace("wrong").press("Enter");
      await page.setViewportSize({ width: 960, height: 756 });
      await page.emulateMedia({ forcedColors: "active" });
      await trace("missing").click();
      await dialog.getByText("Condition 2 · Unknown", { exact: true }).waitFor();
      await shot("unknown", trace("missing"));
      assert.match(await dialog.innerText(), /Condition 2 · Unknown/);
      await trace("missing").click();
      await page.emulateMedia({ colorScheme: "dark", forcedColors: "none" });
      await page.setViewportSize({ width: 768, height: 840 });
      await trace("first").click();
      await dialog.getByText("Observed · Allow · Case 1", { exact: true }).waitFor();
      await shot("first", trace("first"));
      assert.match(await dialog.innerText(), /Observed · Allow · Case 1/);
      await button("Failures only").click();
      assert.equal(await trace("first").count(), 0);
      await trace("sameOutcome").click();
      await dialog.getByText("Observed · Deny · No matching case", { exact: true }).waitFor();
      assert.match(await dialog.innerText(), /Expected · Deny · Case 2/);
      assert.match(await dialog.innerText(), /Observed · Deny · No matching case/);
      await page.setViewportSize({ width: 320, height: 720 });
      await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
      await shot("narrow", trace("sameOutcome"));
      await pinnedHeader();
      await shot("narrow-outcome", dialog.getByText("Observed · Deny · No matching case", { exact: true }));
      await pinnedHeader();
      const [download] = await Promise.all([page.waitForEvent("download"), button("Export results").click()]);
      await button("Failures only").click();
      const raw = fs.readFileSync(await download.path(), "utf8");
      assert.doesNotMatch(raw, hidden);
      const summary = JSON.parse(raw);
      assert.equal(summary.scope, "failed");
      assert.equal(summary.requests, 0);
      const rows = expected(runtime).filter(([, result]) => result === "fail");
      assert.deepEqual(
        summary.checks.map((c) => c.id),
        rows.map(([id]) => id),
      );
      for (const [id, , outcome, path, steps] of rows) {
        const item = summary.checks.find((c) => c.id === id);
        assert.deepEqual(item.trace, { outcome, path, steps });
      }
      assert.equal(await trace("first").count(), 1);
      require("../../scripts/acceptance/control-receipt.cjs").confirm("scenario-json");
      await page.keyboard.press("Escape");
      assert.ok(!(await dialog.count()));
      assert.deepEqual(errors, []);
    },
  );
}
