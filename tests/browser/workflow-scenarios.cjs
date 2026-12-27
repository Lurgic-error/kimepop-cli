const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { browserType } = require("./fixture-engine.cjs");

for (const runtime of ["node", "go"])
  test(
    runtime +
      " copies a reviewed service rule, preserves test inputs and runs independent saved expectations",
    async (t) => {
      const { blank, field, moduleSpec, plan } = await import("../../gui/web/design.mjs");
      const source = moduleSpec("claim"),
        target = moduleSpec("request");
      source.fields = [field("quantity", "integer", true)];
      source.fields.push({ ...field("scores", "integer"), array: true });
      target.fields = [field("total", "integer", true), field("amount", "integer"), field("note", "string")];
      target.fields.push({ ...field("items", "integer"), array: true });
      const condition = (name, list) => ({
        all: [
          { field: name, op: "gt", value: "0" },
          { field: list, calc: "sum", op: "eq", value: "5" },
          { field: list, calc: "count", op: "eq", value: "2" },
        ],
      });
      source.statuses = [];
      target.statuses = [];
      source.behavior = {
        workflowPolicy: {
          version: 1,
          rules: [
            { id: "positive", onWrite: true, condition: condition("quantity", "scores") },
            {
              id: "tiers",
              match: "first",
              outcomes: ["deny", "allow", "deny"],
              condition: {
                any: ["1", "2", "3"].map((value) => ({ all: [{ field: "quantity", op: "eq", value }] })),
              },
            },
          ],
        },
      };
      const draft = {
        ...blank(),
        name: "practice",
        runtime,
        database: "sqlite",
        nodeDatabase: "sqlite",
        modules: [source, target],
      };
      plan(draft);
      const temp = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "kp-rule-ui-"));
      t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
      const project = path.join(temp, draft.name);
      const host = await require("../../gui/server")({ port: "0", chooseFolder: async () => project });
      t.after(() => host.close());
      const browser = await browserType.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width: 1440, height: 940 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(5500);
      const errors = [],
        writes = [];
      page.on("pageerror", (e) =>
        errors.push({
          name: e.name,
          message: e.message.replace(/https?:\/\/\S+/g, "local").slice(0, 120),
          frames: [...String(e.stack).matchAll(/\/([\w-]+\.m?js:\d+:\d+)/g)].slice(0, 4).map((x) => x[1]),
        }),
      );
      const base = "http://127.0.0.1:" + host.address().port;
      await page.addInitScript((d) => {
        if (!localStorage.getItem("kimepop.design.1"))
          localStorage.setItem("kimepop.design.1", JSON.stringify(d));
      }, draft);
      await page.goto(base + "/?view=rules&module=request");
      const b = (name) => page.getByRole("button", { name, exact: true });
      const f = (name) => page.getByLabel(name, { exact: true });
      const doc = () => page.evaluate(() => JSON.parse(localStorage.getItem("kimepop.design.1")));
      const dialog = page.locator("dialog[open]").last();
      const shot = async (name, width, theme = "light", forced = false, height = 940) => {
        await page.setViewportSize({ width, height });
        await page.emulateMedia({
          colorScheme: theme,
          forcedColors: forced ? "active" : "none",
          reducedMotion: "reduce",
        });
        await page.evaluate(
          (scale) => (document.documentElement.style.fontSize = scale),
          width === 320 ? "200%" : "100%",
        );
        await page.evaluate(
          () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
        );
        const measurements = await page.evaluate(() => {
          const root = document.querySelector("dialog[open]") || document.querySelector(".domain-rules");
          const lines = [...root.querySelectorAll(".wf-controls")].flatMap((g) => {
            const groups = new Map();
            for (const el of g.querySelectorAll("input:not([type=checkbox]),button.picker")) {
              if (!el.offsetHeight) continue;
              const top = Math.round(el.getBoundingClientRect().bottom);
              if (!groups.has(top)) groups.set(top, new Set());
              groups.get(top).add(el.offsetHeight);
            }
            return [...groups.values()].map((x) => x.size);
          });
          return {
            fit: [
              document.documentElement,
              root,
              ...root.querySelectorAll(".body,form,footer,.wf-controls,.domain-list"),
            ].every((n) => n.scrollWidth <= n.clientWidth + 1),
            lines,
          };
        });
        if (process.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(process.env.KP_EVIDENCE, runtime + "-" + name + "-" + width + ".png"),
          });
        assert.ok(measurements.fit, name + " at " + width);
        assert.ok(
          measurements.lines.every((size) => size === 1),
          "Neighboring controls match",
        );
      };
      await b("Add rule").waitFor();
      page.on("request", (r) => {
        if (r.method() !== "GET") writes.push(r.method());
      });
      await shot("before", 1440);
      await b("Copy rule").click();
      assert.equal(await f("New rule ID").inputValue(), "positive");
      assert.ok(
        await dialog.evaluate((n) => {
          const r = n.getBoundingClientRect();
          return Math.abs((r.left + r.right) / 2 - innerWidth / 2) < 2 && r.height < innerHeight;
        }),
        "Compact mappings use a centered dialog",
      );
      const mapping = dialog.getByRole("button", { name: /^Map quantity · / });
      assert.equal(await mapping.locator("svg").count(), 1);
      await mapping.click();
      assert.equal(await page.getByRole("option", { name: "note", exact: true }).count(), 0);
      await page.keyboard.press("Escape");
      assert.ok(await mapping.evaluate((n) => document.activeElement === n));
      await mapping.click();
      await page.getByRole("option", { name: "total", exact: true }).click();
      await f("New rule ID").fill("usable");
      await shot("copy", 768, "dark");
      await shot("copy", 320, "dark");
      await b("Review copy").click();
      await dialog.getByText("quantity → total", { exact: true }).waitFor();
      await dialog.getByText("scores → items", { exact: true }).waitFor();
      assert.equal((await doc()).modules[1].behavior?.workflowPolicy, undefined);
      await b("Save copy").click();
      await b("Test rule usable").waitFor();
      const stored = await doc();
      await b("Copy rule").click();
      await page.keyboard.press("Escape");
      assert.ok(await b("Copy rule").evaluate((n) => document.activeElement === n));
      assert.deepEqual(stored.modules[0].behavior, source.behavior);
      assert.deepEqual(stored.modules[1].behavior.workflowPolicy.rules, [
        { id: "usable", condition: condition("total", "items") },
      ]);
      await b("Add scenario").click();
      await page.keyboard.press("Escape");
      assert.ok(await b("Add scenario").evaluate((n) => document.activeElement === n));
      await b("Add scenario").click();
      await f("Scenario ID").fill("positiveCase");
      await f("Test total").fill("2");
      await f("Test time in UTC").fill("2026-12-24T00:00:00Z");
      assert.deepEqual(JSON.parse(await f("Fictional facts").inputValue()), { total: 2 });
      await page.keyboard.press("Escape");
      await b("Keep editing").click();
      await f("Fictional facts").fill('{"total":1.5}');
      await b("Review scenario").click();
      await dialog.getByRole("alert").filter({ hasText: /total/ }).waitFor();
      assert.equal(await f("Scenario ID").inputValue(), "positiveCase");
      await f("Test total").fill("1");
      await f("Test items").fill('[1,"2"]');
      await b("Review scenario").click();
      await dialog.getByRole("alert").filter({ hasText: /items/ }).waitFor();
      await f("Test items").fill("[2, 3]");
      assert.deepEqual(JSON.parse(await f("Fictional facts").inputValue()).items, [2, 3]);
      const reason = dialog.getByRole("button", { name: /^Expected reason · / });
      await reason.click();
      await page.keyboard.press("Escape");
      assert.ok(await reason.evaluate((el) => el === document.activeElement));
      await page.keyboard.press("Enter");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      assert.equal(await reason.getAttribute("aria-label"), "Expected reason · Condition not met");
      await shot("scenario", 320, "dark");
      await shot("scenario", 768, "light", true);
      await shot("scenario", 1440);
      const listSize = await f("Test items").evaluate((n) => ({
        full: n.clientWidth >= n.parentElement.clientWidth - 4,
        compact: n.offsetHeight <= 4 * parseFloat(getComputedStyle(n).lineHeight) + 28,
      }));
      assert.deepEqual(listSize, { full: true, compact: true }, "A short list fits in a compact full row");
      await b("Review scenario").click();
      await dialog.getByText(/Expected deny.*Observed allow/).waitFor();
      await dialog.getByText(/Expected reason.*Condition not met/).waitFor();
      await dialog.getByText(/Observed reason.*Condition met/).waitFor();
      await b("Save scenario").click();
      await b("Run scenarios").click();
      await page.getByText("1 mismatch", { exact: true }).waitFor();
      await b("Edit scenario positiveCase").click();
      await f("Test total").fill("0");
      await b("Review scenario").click();
      await b("Save scenario").click();
      await b("Run scenarios").waitFor();
      await page.reload();
      await b("Run scenarios").click();
      await page.getByText("1 passed", { exact: true }).waitFor();
      await page.getByText("The rule denied this case as expected.", { exact: true }).waitFor();
      const results = page.locator(".domain-rules .wf-results");
      assert.equal(
        await results.evaluate((n) => getComputedStyle(n).borderTopLeftRadius),
        "0px",
        "Results meet the panel edge",
      );
      await page
        .getByText(/total.*greater than.*false/i)
        .first()
        .waitFor();
      assert.equal(await results.getByText("Sum of items · Equals · true", { exact: true }).count(), 1);
      assert.equal(await results.getByText("Count of items · Equals · true", { exact: true }).count(), 1);
      await shot("verified", 1440);
      await shot("verified", 320, "dark");
      await results.scrollIntoViewIfNeeded();
      await shot("results", 320, "dark");
      await shot("verified", 768, "dark");
      const input = (await doc()).modules[1].behavior;
      assert.equal(input.workflowPolicy.version, 1);
      assert.equal(input.scenarios[0].facts.total, 0);
      assert.equal(input.scenarios[0].expected, "deny");
      assert.equal(input.scenarios[0].expectedPath, "condition:false");
      await b("Remove rule usable").click();
      await page.getByText(/positiveCase.*before removing/i).waitFor();
      assert.equal((await doc()).modules[1].behavior.scenarios.length, 1);
      await b("Remove scenario positiveCase").click();
      await dialog.getByText(/Remove 1 scenario.*positiveCase/).waitFor();
      await page.keyboard.press("Escape");
      assert.equal((await doc()).modules[1].behavior.scenarios.length, 1);
      assert.ok(await b("Remove scenario positiveCase").evaluate((n) => document.activeElement === n));
      await page.goto(base + "/?view=rules&module=claim");
      await b("Add scenario").click();
      await f("Scenario ID").fill("tierCheck");
      const pickRule = async (name) => {
        await dialog.getByRole("button", { name: /^Business rule · / }).click();
        await page.getByRole("option", { name, exact: true }).click();
      };
      await pickRule("tiers");
      await f("Test quantity").fill("3");
      await shot("path", 320, "light", true, 500);
      await reason.scrollIntoViewIfNeeded();
      await reason.click();
      await page.getByRole("option", { name: "Case 1 · Deny", exact: true }).waitFor();
      await shot("paths", 320, "dark", false, 500);
      const popup = page.getByRole("listbox", { name: "Expected reason" });
      assert.ok(await popup.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight + 1 && r.right <= innerWidth + 1;
      }), "Reason choices stay on screen");
      await page.getByRole("option", { name: "Case 1 · Deny", exact: true }).click();
      await pickRule("positive");
      assert.equal(await reason.getAttribute("aria-label"), "Expected reason · Check outcome only");
      await pickRule("tiers");
      assert.equal(await reason.getAttribute("aria-label"), "Expected reason · Case 1 · Deny");
      assert.equal(await f("Test quantity").inputValue(), "3");
      await b("Review scenario").click();
      await dialog.getByText(/Expected deny.*Observed deny/).waitFor();
      await dialog.getByText(/Expected reason.*Case 1 · Deny/).waitFor();
      await dialog.getByText(/Observed reason.*Case 3 · Deny/).waitFor();
      await shot("review-path", 768, "dark");
      await b("Save scenario").click();
      await b("Run scenarios").click();
      await page.getByText("1 mismatch", { exact: true }).waitFor();
      await page.getByText(/different reason/i).waitFor();
      assert.equal(await results.getByText("Case 1 · quantity · Equals · false", { exact: true }).count(), 1);
      assert.equal(await results.getByText("Case 3 · quantity · Equals · true", { exact: true }).count(), 1);
      await shot("mismatch", 1440);
      await b("Edit scenario tierCheck").click();
      await reason.click();
      await page.getByRole("option", { name: "Case 3 · Deny", exact: true }).click();
      await b("Review scenario").click();
      await b("Save scenario").click();
      await b("Run scenarios").waitFor();
      await page.reload();
      await b("Run scenarios").click();
      await page.getByText("1 passed", { exact: true }).waitFor();
      assert.equal((await doc()).modules[0].behavior.scenarios[0].expectedPath, "case:3");
      await page.goto(base + "/?view=rules&module=request");
      await b("Edit scenario positiveCase").waitFor();
      const download = page.waitForEvent("download");
      await b("Save design").click();
      const saved = JSON.parse(fs.readFileSync(await (await download).path()));
      assert.deepEqual(saved.modules[1].behavior, input);
      assert.equal(saved.modules[0].behavior.scenarios[0].expectedPath, "case:3");
      assert.deepEqual(errors, []);
      assert.deepEqual(writes, []);
      if (process.env.KP_RULES_PROJECT_LIVE !== "1") return;
      const go = runtime === "go";
      await page.setViewportSize({ width: 1440, height: 940 });
      const responses = [];
      page.on("response", (r) => {
        if (new URL(r.url()).pathname === "/generate") responses.push(r.status());
      });
      const archive = page.waitForEvent("download", { timeout: 60000 });
      await b("Generate project").click();
      const result = await archive.catch((err) => {
        t.diagnostic(
          runtime +
            " archive response codes " +
            JSON.stringify(responses) +
            " browser exceptions " +
            JSON.stringify(errors),
        );
        throw err;
      });
      assert.deepEqual(responses, [200]);
      const files = require("fflate").unzipSync(fs.readFileSync(await result.path()));
      for (const [name, bytes] of Object.entries(files)) {
        const dest = path.resolve(temp, name);
        assert.ok(dest.startsWith(project + path.sep));
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, bytes);
      }
      const dir = path.join(project, go ? "internal/modules/request" : "src/modules/request");
      const read = () => {
        const raw = fs.readFileSync(path.join(dir, go ? "request.spec.json" : "request.spec.js"), "utf8");
        return JSON.parse(go ? raw : require("../../gui/source-inspector").staticNodeSpec(raw).json);
      };
      assert.deepEqual(read().scenarios, input.scenarios);
      assert.deepEqual(read().workflowPolicy.rules[0], input.workflowPolicy.rules[0]);
      const file = path.join(dir, go ? "scenarios_gen_test.go" : "tests/_generated/actions.test.js");
      const before = fs.readFileSync(file);
      assert.ok(before.includes("positiveCase"));
      const hooks = path.join(dir, go ? "hooks.go" : "policies/request.policy.js");
      fs.appendFileSync(hooks, "\n// Local check preserved on edits.\n");
      const owned = fs.readFileSync(hooks);
      await page.goto(base + "/?view=overview");
      await b("Open project").click();
      await b("Choose folder…").click();
      await b("Review changes").waitFor({ timeout: 30000 });
      const open = () => page.goto(base + "/?view=rules&module=request" + new URL(page.url()).hash);
      await open();
      await b("Edit scenario positiveCase").click();
      await f("Test total").fill("-1");
      await b("Review scenario").click();
      await b("Save scenario").click();
      await b("Review changes").click();
      await b("Apply changes").waitFor({ timeout: 60000 });
      assert.equal(read().scenarios[0].facts.total, 0);
      assert.deepEqual(fs.readFileSync(file), before);
      await b("Apply changes").click();
      await b("Done").click({ timeout: 30000 });
      assert.equal(read().scenarios[0].facts.total, -1);
      assert.equal(read().scenarios[0].expectedPath, "condition:false");
      assert.equal(read().workflowPolicy.version, 1);
      assert.deepEqual(fs.readFileSync(hooks), owned);
      assert.notDeepEqual(fs.readFileSync(file), before);
      await open();
      await b("Run scenarios").click();
      await page.getByText("1 passed", { exact: true }).waitFor();
      await b("Edit scenario positiveCase").click();
      assert.equal(await f("Test total").inputValue(), "-1");
      assert.equal(await reason.getAttribute("aria-label"), "Expected reason · Condition not met");
      assert.deepEqual(JSON.parse(await f("Test items").inputValue()), [2, 3]);
      await page.keyboard.press("Escape");
      assert.deepEqual(errors, []);
      t.diagnostic(
        runtime +
          " verified generated ZIP, existing source review, edit, apply, hook preservation and reopening.",
      );
    },
  );
