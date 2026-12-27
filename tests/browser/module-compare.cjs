const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { example, runtimes } = require("../fixtures/module-compare.cjs");
const { browserType } = require("./fixture-engine.cjs");
const { chooseLocalJSON } = require("../fixtures/local-file-picker.cjs");
for (const runtime of runtimes)
  test(
    runtime + " inspector compares an earlier module without saving files or losing selection",
    { timeout: 150000 },
    async (t) => {
      const { gui, base, changed, current, raw, file, go } = await example(t, runtime);
      const browser = await browserType.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width: 1440, height: 920 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(18000);
      if (process.env.KP_SPEC_AXE) await page.addInitScript({ path: require.resolve("axe-core/axe.min.js") });
      const errors = [],
        requests = [];
      page.on("pageerror", (e) => errors.push(e.name));
      page.on("request", (request) => {
        if (request.postData()?.includes("prior-only-marker")) requests.push(request.url());
      });
      const shot = async (id) => {
        if (process.env.KP_EVIDENCE)
          await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, runtime + "-" + id + ".png") });
      };
      await page.goto(gui.origin + "/?view=schema&module=claim#project=" + gui.session);
      const find = page.getByLabel("Search schema", { exact: true });
      await find.fill("claim.rating");
      await find.press("Enter");
      const inspect = page.getByRole("button", { name: "Inspect selection", exact: true });
      await inspect.press("Enter");
      const drawer = page.getByRole("dialog");
      await drawer.getByText("claim.rating", { exact: true }).first().waitFor();
      const button = (name) => drawer.getByRole("button", { name, exact: true });
      await button("Changes").press("Enter");
      const launch = button("Compare specification");
      await shot("changes");
      assert.equal(await launch.count(), 1, "source comparison missing in Changes");
      await launch.press("Enter");
      const previous = drawer.getByLabel("Previous specification", { exact: true });
      const compare = button("Compare with saved module");
      const input = async (text, name = "previous.json") =>
        previous.setInputFiles({ name, mimeType: "application/json", buffer: Buffer.from(text) });
      const result = drawer.locator(".si-spec-result");
      assert.ok(await compare.isDisabled());
      await input("{}", "unsafe.txt");
      await drawer.getByRole("alert").filter({ hasText: /JSON/i }).waitFor();
      assert.ok(await compare.isDisabled());
      await input(JSON.stringify({ ...current, name: "wrong" }));
      await compare.click();
      await drawer
        .getByRole("alert")
        .filter({ hasText: /same module|match|identity/i })
        .waitFor();
      await chooseLocalJSON(t, page, button("Replace file"), previous, "previous.json", JSON.stringify(changed));
      assert.equal(await drawer.getByRole("alert").count(), 0);
      await compare.press("Enter");
      await result.getByText("fields.title", { exact: true }).waitFor();
      assert.equal(await result.getByRole("listitem").count(), 3);
      assert.match(await result.innerText(), /2 .*review/i);
      assert.doesNotMatch(await drawer.innerText(), /prior-only-marker/);
      assert.deepEqual(requests, [gui.origin + "/source/compare"]);
      assert.equal(
        await page.evaluate(() =>
          Object.values({ ...localStorage, ...sessionStorage }).some((s) => s.includes("prior-only-marker")),
        ),
        false,
      );
      for (const [w, pct, theme] of [
        [1440, 100, "light"],
        [768, 100, "dark"],
        [320, 200, "light"],
        [768, 100, "forced"],
      ]) {
        await page.setViewportSize({ width: w, height: 900 });
        await page.emulateMedia({
          colorScheme: theme === "dark" ? "dark" : "light",
          forcedColors: theme === "forced" ? "active" : "none",
        });
        await page.evaluate((n) => (document.documentElement.style.fontSize = n + "%"), pct);
        await result.scrollIntoViewIfNeeded();
        await shot(w + "-" + theme);
        if (process.env.KP_SPEC_AXE && theme !== "forced") {
          const violations = await page.evaluate(async () =>
            (
              await axe.run(".si-spec", {
                runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
              })
            ).violations.map((v) => [v.id, v.nodes.map((n) => n.target)]),
          );
          assert.deepEqual(violations, []);
          t.diagnostic(w + "px · " + pct + "% text · " + theme + " · no axe violations in the comparison");
        }
        assert.deepEqual(
          await drawer
            .locator(".si-spec, .si-spec li, .si-spec button, .si-spec p, .si-spec code")
            .evaluateAll((nodes) =>
              nodes
                .filter((item) => item.clientWidth && item.scrollWidth > item.clientWidth + 1)
                .map((item) => item.tagName + " " + item.scrollWidth + "/" + item.clientWidth),
            ),
          [],
        );
        assert.equal(
          await drawer.evaluate(
            (d) =>
              d.scrollWidth > d.clientWidth + 1 || d.querySelector(".body").scrollWidth > d.clientWidth + 1,
          ),
          false,
        );
      }
      await page.emulateMedia({ forcedColors: "none" });
      await page.setViewportSize({ width: 1440, height: 920 });
      await page.evaluate(() => (document.documentElement.style.fontSize = "100%"));
      await button("Remove previous file").click();
      assert.ok(await compare.isDisabled());
      assert.equal(await result.getByRole("listitem").count(), 0);
      await input(base.baseline);
      await compare.click();
      await result.getByText("fields.rating", { exact: true }).waitFor();
      assert.match(await result.innerText(), /compatible/i);
      const many = structuredClone(current);
      for (let i = 0; i < 11; i++) many.fields["other" + i] = { type: "integer" };
      await input(JSON.stringify(many), "prior-" + "v".repeat(120) + ".json");
      await compare.click();
      const filter = result.getByRole("searchbox", { name: "Filter changes by path" });
      await filter.fill("other9");
      assert.equal(await result.getByRole("listitem").count(), 1);
      assert.match(await result.innerText(), /fields\.other9/);
      await filter.fill("missing");
      await result.getByText("No matching changes.").waitFor();
      await filter.fill("");
      assert.equal(await result.getByRole("listitem").count(), 11);
      assert.equal(await drawer.evaluate((d) => d.scrollWidth > d.clientWidth + 1), false);
      await input(raw, go ? "claim.spec.json" : "claim.spec.js");
      await compare.click();
      await result.getByText(/No changes/).waitFor();
      await button("Back to changes").press("Enter");
      assert.ok(await launch.evaluate((b) => b === document.activeElement));
      await launch.click();
      assert.ok(await compare.isDisabled());
      // Do not display a late comparison after switching inspectors.
      let respond;
      const wait = new Promise((r) => (respond = r));
      let began;
      const start = new Promise((r) => (began = r));
      const late = "**/source/compare";
      await page.route(
        late,
        async (route) => {
          const response = await route.fetch();
          began();
          await wait;
          await route.fulfill({ response }).catch(() => {});
        },
        { times: 1 },
      );
      await input(base.baseline);
      await compare.click();
      await start;
      await button("Definition").click();
      respond();
      await drawer.getByText("Draft definition", { exact: true }).waitFor();
      assert.equal(await result.count(), 0);
      await button("Changes").press("Enter");
      await launch.click();
      assert.ok(await compare.isDisabled());
      fs.appendFileSync(file, "\n");
      await input(base.baseline);
      await compare.click();
      await drawer
        .getByRole("alert")
        .filter({ hasText: /[Cc]hanged|[Rr]efresh/ })
        .waitFor();
      assert.equal(fs.readFileSync(file, "utf8"), raw + "\n");
      await page.keyboard.press("Escape");
      await drawer.waitFor({ state: "detached" });
      assert.ok(await inspect.evaluate((b) => document.activeElement === b));
      assert.deepEqual(errors, []);
    },
  );
