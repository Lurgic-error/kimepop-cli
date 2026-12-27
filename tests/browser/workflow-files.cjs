const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const { fixture } = require("../fixtures/source-graph.cjs");
for (const runtime of ["go", "node"])
  test(
    runtime +
      " workflow files check plans, keep selections, simulate, download exact formats and stop stale results",
    { timeout: 200000 },
    async (t) => {
      const f = fixture(t, runtime === "go");
      f.modules();
      const { origin, session } = await f.open();
      const browser = await browserType.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width: 1440, height: 930 }, reducedMotion: "reduce" });
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.name));
      page.setDefaultTimeout(23000);
      if (process.env.KP_RECOVERY_AXE)
        await page.addInitScript({ path: require.resolve("axe-core/axe.min.js") });
      await page.goto(origin + "/?view=workflow&module=product#project=" + session);
      const d = page.getByRole("dialog", { name: "Workflow files" });
      const btn = (name, scope = d) => scope.getByRole("button", { name, exact: true });
      const launch = btn("Workflow files", page);
      // The module toolbar renders before the workflow file and diagram imports finish.
      await page.locator(".domain-workflow").filter({ has: launch }).waitFor({ timeout: 68000 });
      assert.equal(await launch.count(), 1, "Missing workflow files action");
      const marker = JSON.stringify({
        name: "inspection",
        version: 5,
        stages: [{ id: "review", groups: [{ id: "team", permission: "unit:review", quorum: 1 }] }],
      });
      const file = (i, name, data) =>
        d
          .locator('input[type="file"]')
          .nth(i)
          .setInputFiles({
            name,
            mimeType: name.endsWith(".json") ? "application/json" : "application/xml",
            buffer: Buffer.from(data),
          });
      const capture = async (tag, width, mode, zoom = 100) => {
        await page.setViewportSize({ width, height: width === 320 ? 670 : 940 });
        await page.emulateMedia({
          colorScheme: mode === "dark" ? "dark" : "light",
          forcedColors: mode === "forced" ? "active" : "none",
        });
        await page.evaluate((n) => (document.documentElement.style.fontSize = n + "%"), zoom);
        await d.waitFor();
        if (process.env.KP_EVIDENCE)
          await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, runtime + "-" + tag + ".png") });
        const result = await d.evaluate((el) => {
          const overflow = [
            document.documentElement,
            el,
            ...el.querySelectorAll("header,.body,footer,button,.api-selected,.api-source,.views"),
          ]
            .filter((n) => n.clientWidth && n.scrollWidth > n.clientWidth + 1)
            .map((n) => n.tagName + "." + n.className);
          const unequal = ["footer", ".views"].filter(
            (sel) =>
              new Set(
                [...el.querySelectorAll(sel + " button")]
                  .filter((n) => n.offsetHeight)
                  .map((n) => n.offsetHeight),
              ).size > 1,
          );
          const css = getComputedStyle(el);
          return {
            overflow,
            unequal,
            sides: new Set(["Top", "Right", "Bottom", "Left"].map((s) => css["border" + s + "Width"])).size,
          };
        });
        assert.deepEqual(result, { overflow: [], unequal: [], sides: 1 }, tag);
        if (process.env.KP_RECOVERY_AXE && mode !== "forced")
          assert.deepEqual(
            await d.evaluate(async (el) =>
              (
                await axe.run(el, {
                  runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
                })
              ).violations.map((i) => i.id),
            ),
            [],
            tag,
          );
      };
      const save = async (name, expected) => {
        const [dl] = await Promise.all([page.waitForEvent("download"), btn(name).click()]);
        assert.equal(dl.suggestedFilename(), expected);
        return fs.readFileSync(await dl.path(), "utf8");
      };
      await launch.press("Enter");
      await d.waitFor();
      await btn("Check").focus();
      await page.keyboard.press("ArrowRight");
      assert.equal(await btn("Simulate").getAttribute("aria-pressed"), "true");
      await file(0, "inspection.json", marker);
      await file(1, "empty.json", '{"region":3}');
      await d
        .getByRole("alert")
        .filter({ hasText: /string values/ })
        .waitFor();
      assert.ok(await btn("Simulate plan").isDisabled());
      await file(1, "facts.json", "{}");
      await btn("Simulate plan").click();
      await d.getByText("1 stage · 1 group", { exact: false }).waitFor();
      const preview = d.getByRole("list", { name: "Selected review groups" });
      assert.equal(await preview.count(), 1, "Review groups must be visible before download");
      assert.match(await preview.innerText(), /review[\s\S]+team[\s\S]+1 vote/);
      await capture("simulate-1440", 1440, "light");
      await capture("simulate-768", 768, "dark");
      await capture("simulate-320", 320, "dark", 200);
      await page.keyboard.press("Escape");
      await d.waitFor({ state: "hidden" });
      assert.ok(await launch.evaluate((e) => document.activeElement === e));
      await launch.click();
      const stages = JSON.parse(await save("Download JSON", "review-plan.json"));
      assert.equal(stages[0].groups[0].id, "team");
      assert.equal(await preview.count(), 0);
      await btn("Workflow operation · Simulate").click();
      await d.getByRole("option", { name:"BPMN" }).click();
      await file(0, "inspection.json", marker);
      await btn("Convert file").click();
      await btn("Download BPMN").waitFor();
      await capture("bpmn-768", 768, "forced");
      const xml = await save("Download BPMN", "workflow.bpmn");
      assert.match(xml, /step_review/);
      await file(0, "manual.bpmn", xml.replace("userTask", "serviceTask"));
      await btn("Convert file").click();
      await d.getByText(/sequential human tasks/).waitFor();
      await file(0, "inspection.bpmn", xml);
      await btn("Convert file").click();
      assert.deepEqual(JSON.parse(await save("Download JSON", "workflow.json")), JSON.parse(marker));
      await btn("Editor").click();
      await btn("Prepare editor").click();
      assert.equal(
        await save("Download HTML", "workflow-editor.html"),
        fs.readFileSync(path.join(__dirname, "../../internal/scaffold/project/designer.html.tmpl"), "utf8"),
      );
      await btn("Check").click();
      await file(0, "inspection.json", marker);
      await btn("Check workflow").click();
      await d.getByText(/Valid workflow/).waitFor();
      await btn("Remove first file").click();
      assert.ok(await btn("Check workflow").isDisabled());
      await btn("BPMN").click();
      await file(0, "report.json", marker);
      let finish, received;
      const block = new Promise((resolve) => (finish = resolve));
      const arrived = new Promise((resolve) => (received = resolve));
      await page.route(
        "**/source/workflow",
        async (route) => {
          const r = await route.fetch();
          received();
          await block;
          await route.fulfill({ response: r }).catch(() => {});
        },
        { times: 1 },
      );
      await btn("Convert file").click();
      await arrived;
      await btn("Hide").click();
      await d.waitFor({ state: "hidden" });
      await launch.click();
      await btn("Cancel preparation").click();
      finish();
      assert.equal(await btn("Download BPMN").isVisible(), false);
      await file(0, "fresh.json", marker);
      await btn("Convert file").click();
      await btn("Download BPMN").waitFor();
      const before = f.read("product");
      before.fields.changed = { type: "string" };
      f.write("product", before);
      let staleFile = false;
      page.on("download", () => (staleFile = true));
      await btn("Download BPMN").click();
      await d.getByText(/service changed/i).waitFor();
      assert.equal(staleFile, false);
      assert.deepEqual(errors, []);
    },
  );
