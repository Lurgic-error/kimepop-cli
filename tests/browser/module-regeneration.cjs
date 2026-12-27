const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const { fixture } = require("../fixtures/module-regeneration.cjs");

for (const go of [false, true]) {
  const runtime = go ? "Go" : "Node";
  test(
    runtime + " reviews saved module changes, stays scoped and checks an uncertain apply",
    { timeout: 200000 },
    async (t) => {
      const f = fixture(t, go);
      f.change("product");
      f.change("product/note");
      const { session, origin } = await f.launch();
      const browser = await browserType.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width: 1440, height: 973 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(35000);
      const errors = [],
        reviews = [];
      let writes = 0,
        checks = 0;
      page.on("pageerror", (e) => errors.push(e.name));
      page.on("request", (r) => {
        if (r.url().endsWith("/review")) reviews.push(r.postDataJSON());
        if (r.url().endsWith("/apply")) writes++;
        if (r.url().endsWith("/apply/status")) checks++;
      });
      const url = origin + "/?view=module&module=product#project=" + session;
      const btn = (name, parent = page) => parent.getByRole("button", { name, exact: true }).first();
      const shot = async (name) => {
        if (process.env.KP_EVIDENCE)
          await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, runtime + "-" + name + ".png") });
      };
      const fit = async (panel) => {
        assert.ok(
          await panel.evaluate((el) => {
            const s = getComputedStyle(el);
            return (
              new Set(["Top", "Right", "Bottom", "Left"].map((side) => s["border" + side + "Width"])).size === 1
            );
          }),
          "The panel uses one perimeter width",
        );
        assert.ok(
          await panel.evaluate((el) =>
            [document.documentElement, el, ...el.querySelectorAll("header,button,footer,.body")].every(
              (n) => n.scrollWidth <= n.clientWidth + 1,
            ),
          ),
          "No horizontal overflow",
        );
        assert.ok(
          await panel.evaluate((el) =>
            [...el.querySelectorAll("header,footer")].every((header) => {
              const rects = [...header.querySelectorAll("button")]
                .filter((b) => b.offsetHeight)
                .map((b) => b.getBoundingClientRect());
              return rects.every(
                (a) =>
                  a.left >= -1 &&
                  a.right <= innerWidth + 1 &&
                  rects.every((b) => Math.abs(b.top - a.top) > 1 || b.height === a.height),
              );
            }),
          ),
          "Equal control heights on each action row",
        );
      };
      await page.goto(url);
      await btn("Edit module").waitFor();
      const entry = btn("Regenerate module");
      if (!(await entry.count())) await shot("before");
      assert.equal(await entry.count(), 1, "Saved module offers a separate scoped review");
      const panel = entry.locator("xpath=ancestor::section[1]");
      await fit(panel);
      assert.match(await panel.innerText(), /authored/i);
      const dialog = page.locator("dialog.source-review[open]");
      await shot("module-light-1440");
      await entry.press("Enter");
      const apply = btn("Apply changes", dialog);
      await apply.waitFor();
      assert.match(await dialog.innerText(), /product\/note/);
      assert.ok(!(await dialog.innerText()).includes("supplier/"));
      assert.equal(
        await dialog
          .locator(".reviewed-file")
          .filter({ hasText: f.output("product") })
          .count(),
        1,
      );
      await fit(dialog);
      await shot("review-light-1440");
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      assert.ok(await entry.evaluate((b) => document.activeElement === b));
      assert.equal(writes, 0);
      assert.ok(!fs.readFileSync(path.join(f.root, f.output("product"))).includes("memo"));
      await entry.click();
      await apply.waitFor();
      for (const [width, colorScheme, forcedColors, size] of [
        [768, "dark", "none", 100],
        [768, "light", "active", 100],
        [320, "dark", "none", 200],
      ]) {
        await page.setViewportSize({ width, height: width === 320 ? 720 : 960 });
        await page.emulateMedia({ colorScheme, forcedColors, reducedMotion: "reduce" });
        await page.evaluate((size) => (document.documentElement.style.fontSize = size + "%"), size);
        await fit(dialog);
        await shot("review-" + width + "-" + (forcedColors === "active" ? "forced" : colorScheme));
      }
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      await fit(panel);
      await shot("module-dark-320");
      assert.ok(
        await panel.locator("header h2").evaluate((title) => {
          const icon = title.querySelector("svg").getBoundingClientRect();
          if (!icon.width) return true;
          const range = document.createRange();
          range.selectNodeContents(
            [...title.childNodes].find((node) => node.nodeType === 3 && node.nodeValue.trim()),
          );
          const firstLine = range.getClientRects()[0];
          return icon.top < firstLine.bottom && icon.bottom > firstLine.top;
        }),
        "The module title never leaves a decorative icon on its own line",
      );
      await page.setViewportSize({ width: 1000, height: 900 });
      await page.evaluate(() => (document.documentElement.style.fontSize = ""));
      await entry.click();
      await apply.waitFor();
      await page.route(
        "**/apply",
        async (route) => {
          const response = await route.fetch();
          assert.equal(response.status(), 200);
          await route.abort();
        },
        { times: 1 },
      );
      await apply.press("Enter");
      await btn("Check status", dialog).waitFor();
      await shot("outcome-unknown");
      if (go) await page.reload();
      else await btn("Check status", dialog).click();
      await btn("Done", dialog).click();
      assert.equal(writes, 1);
      assert.equal(checks, 1);
      assert.equal(reviews.length, 3);
      assert.ok(
        reviews.every(
          (r) =>
            r.task === "regenerate-module" &&
            r.module === "product" &&
            Object.keys(r).sort().join() === "module,revision,task",
        ),
      );
      assert.ok(fs.readFileSync(path.join(f.root, f.output("product"))).includes("memo"));
      assert.equal(page.url(), url);
      await entry.click();
      await dialog.getByText(/already up to date/).waitFor();
      assert.equal(await apply.count(), 0);
      await btn("Done", dialog).click();
      await btn("Edit field memo").click();
      const field = page.locator("#module tbody input");
      await field.first().waitFor();
      const selected = page.locator("#module tbody input:focus");
      assert.equal(await selected.inputValue(), "memo");
      await selected.fill("laterEdit");
      await page.goBack();
      await entry.waitFor();
      assert.ok(await entry.isDisabled());
      assert.match(await panel.innerText(), /unsaved/i);
      await btn("Review changes").click();
      await apply.waitFor();
      assert.equal(reviews.at(-1).task, "generate");
      assert.ok(
        reviews
          .at(-1)
          .design.modules.find((m) => m.name === "product")
          .fields.some((f) => f.name === "laterEdit"),
      );
      await page.keyboard.press("Escape");
      assert.ok(await btn("Edit field laterEdit").isVisible());
      assert.equal(writes, 1);
      assert.deepEqual(errors, []);
    },
  );
}
