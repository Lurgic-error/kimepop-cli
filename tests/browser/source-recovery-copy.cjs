const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { browserType } = require("./fixture-engine.cjs");
const { fixture } = require("../fixtures/database-review.cjs");
const { host, privateHome, interrupt } = require("../fixtures/source-history.cjs");
const files = require("../../gui/project").sourceFiles;
for (const runtime of process.env.KIMEPOP_GO ? ["node", "go"] : ["node"])
  test(
    runtime +
      " interrupted source recovery previews a separate copy and reconciles a lost reply without resending",
    { timeout: 185000 },
    async (t) => {
      const { root } = fixture(t, runtime, "index-pair", "sqlite");
      const parent = fs.realpathSync(path.dirname(root));
      privateHome(t, parent);
      const before = files(root);
      const { id, total } = interrupt(root);
      const after = files(root);
      let choices = 0;
      const app = await host(root, async () => {
        ++choices;
        if (choices === 1) return null;
        if (choices === 3) return root;
        return parent;
      });
      t.after(app.close);
      const browser = await browserType.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(20000);
      if (process.env.KP_RECOVERY_AXE)
        await page.addInitScript({ path: require.resolve("axe-core/axe.min.js") });
      const failures = [],
        writes = [];
      page.on("pageerror", (e) => failures.push(e.name));
      page.on("request", (r) => {
        const p = new URL(r.url()).pathname;
        if (["/apply", "/apply/copy", "/source/recovery"].includes(p)) writes.push([p, r.postDataJSON()]);
      });
      const button = (name, scope = page) =>
        scope.getByRole("button", { name, exact: typeof name === "string" }).first();
      const drawer = page.getByRole("dialog", { name: "Source history", exact: true });
      const confirm = page.getByRole("dialog", { name: "Recover a separate copy", exact: true });
      const review = button("Review recovery", drawer);
      const choose = button("Choose folder and copy", confirm);
      const open = async () => {
        await button("Project tools").press("Enter");
        await button("Source history").press("Enter");
        await button(/^Inspect .*save/, drawer).press("Enter");
        await drawer.getByRole("heading", { name: "File comparison" }).waitFor();
      };
      const check = async (label, scope) => {
        if (process.env.KP_EVIDENCE)
          await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, runtime + "-" + label + ".png") });
        assert.deepEqual(
          await scope.evaluate((d) =>
            [d, ...d.querySelectorAll("header,footer,button,.body,.save-row,dl")]
              .filter((e) => e.clientWidth && e.scrollWidth > e.clientWidth + 1)
              .map((e) => e.tagName),
          ),
          [],
        );
        if (process.env.KP_RECOVERY_AXE && !label.includes("forced"))
          assert.deepEqual(
            await scope.evaluate(async (d) =>
              (
                await axe.run(d, {
                  runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
                })
              ).violations.map((v) => v.id),
            ),
            [],
          );
      };
      await page.goto(app.origin + "/?view=schema&module=crmSurvey#project=" + app.session);
      await open();
      assert.ok(await review.count(), "missing recovery action on a verified partial save");
      await review.press("Enter");
      await choose.waitFor();
      assert.ok((await confirm.innerText()).includes(id));
      assert.match(await confirm.innerText(), new RegExp(before.size + " files"));
      assert.ok((await confirm.innerText()).includes(String(total)));
      assert.ok((await confirm.innerText()).includes("field-review"));
      assert.equal(choices, 0);
      for (const [width, text, mode] of [
        [1440, 100, "light"],
        [768, 100, "dark"],
        [768, 100, "forced"],
        [320, 200, "dark"],
      ]) {
        await page.setViewportSize({ width, height: width === 320 ? 720 : 900 });
        await page.emulateMedia({
          colorScheme: mode === "dark" ? "dark" : "light",
          forcedColors: mode === "forced" ? "active" : "none",
        });
        await page.evaluate((scale) => (document.documentElement.style.fontSize = scale + "%"), text);
        await choose.scrollIntoViewIfNeeded();
        await check("review-" + width + "-" + mode, confirm);
        if (width !== 320) {
          const [a, b] = await confirm
            .locator("footer button")
            .evaluateAll((nodes) => nodes.map((n) => n.getBoundingClientRect().height));
          assert.equal(a, b);
        }
      }
      await page.keyboard.press("Escape");
      await confirm.waitFor({ state: "detached" });
      await page.waitForFunction(() => document.activeElement?.textContent.includes("Review recovery"));
      assert.equal(choices, 0);
      const beforeCancel = writes.length;
      await review.click();
      await button("Cancel", confirm).click();
      await confirm.waitFor({ state: "detached" });
      await page.waitForFunction(() => document.activeElement?.textContent.includes("Review recovery"));
      assert.deepEqual(writes.slice(beforeCancel).map(([, d]) => [d.action, d.id === id]), [
        ["review", true],
        ["cancel", true],
      ]);
      assert.equal(choices, 0);
      assert.deepEqual(files(root), after);
      await review.click();
      await choose.click();
      await drawer.getByText(/Folder selection cancelled/).waitFor();
      assert.equal(choices, 1);
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.evaluate(() => (document.documentElement.style.fontSize = "100%"));
      let dropped = false;
      await page.route("**/source/recovery", async (r) => {
        if (r.request().postDataJSON().action !== "publish") return r.continue();
        const rename = fs.renameSync;
        const attempt = r.request().postDataJSON().attempt;
        try {
          fs.renameSync = (from, to) => {
            rename(from, to);
            if (runtime === "go" && to === path.join(parent, "Kimepop-" + attempt, "source")) {
              dropped = true;
              throw Error("simulate losing the disk receipt too");
            }
          };
          const response = await r.fetch();
          assert.equal(response.status(), 200);
        } finally {
          fs.renameSync = rename;
        }
        await r.abort();
      });
      await review.click();
      await choose.click();
      await drawer.getByText("Outcome unknown", { exact: true }).last().waitFor();
      await button("Check copy status", drawer).waitFor();
      await check("unknown", drawer);
      assert.equal(choices, 2);
      await button("Check copy status", drawer).press("Enter");
      if (runtime === "go") {
        assert.ok(dropped);
        const verify = button("Verify copy", drawer);
        await verify.waitFor();
        assert.equal(await review.count(), 0);
        await verify.press("Enter");
        await verify.waitFor();
        assert.match(await drawer.innerText(), /did not match/);
        await check("mismatch", drawer);
        await verify.click();
      }
      await drawer.getByText("Recovery copy created", { exact: true }).waitFor();
      assert.ok(
        await drawer.evaluate(
          (d) =>
            document.activeElement?.textContent.includes("Recovery copy created") &&
            d.contains(document.activeElement),
        ),
      );
      await page.reload();
      await open();
      await drawer.getByText("Recovery copy created", { exact: true }).waitFor();
      const published = writes.filter(([p, d]) => p === "/source/recovery" && d.action === "publish");
      assert.equal(published.length, 2);
      const folder = "Kimepop-" + published[1][1].attempt + "/source";
      assert.ok((await drawer.innerText()).includes(folder));
      assert.equal(await review.count(), 0);
      assert.deepEqual(files(path.join(parent, folder)), before);
      assert.deepEqual(files(root), after);
      assert.equal(choices, runtime === "go" ? 4 : 2);
      assert.equal(
        writes.some(([p]) => p !== "/source/recovery"),
        false,
      );
      assert.doesNotMatch(
        JSON.stringify(writes),
        /sourceFile|destination|field-review|localhost|file:|\/Users|\/var\/|\.env/i,
      );
      await drawer.getByText("Recovery copy created", { exact: true }).scrollIntoViewIfNeeded();
      await check("complete", drawer);
      await page.keyboard.press("Escape");
      await drawer.waitFor({ state: "detached" });
      assert.deepEqual(failures, []);
    },
  );
