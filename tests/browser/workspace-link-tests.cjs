const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { browserType } = require("./fixture-engine.cjs");
const linked = require("../workspace-links-fixture.cjs");

test(
  "a workspace failure leads to the original service link suite and keeps the local selection on return",
  {
    skip: process.env.KP_OPERATIONS_LIVE !== "1",
    timeout: 180000,
  },
  async (t) => {
    const { KP_EVIDENCE: evidence, KP_AXE: axe } = process.env;
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const app = await linked(t, "node");
    const file = app.moduleFile("orders", "client.test.cjs");
    const marker = "private-browser-contract";
    fs.writeFileSync(
      file,
      fs.readFileSync(file, "utf8").replace('cfg.service, "orders"', 'cfg.service, "' + marker + '"'),
    );
    const page = await browser.newPage({ viewport: { width: 1440, height: 850 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(12000);
    const issues = [];
    page.on("pageerror", (err) => issues.push(err.name));
    if (axe) await page.addInitScript({ path: axe });
    const by = (role, name, parent = page) => parent.getByRole(role, { name, exact: true }).first();
    const click = (name, parent) => by("button", name, parent).click();
    const shot = async (name) => {
      if (evidence) await page.screenshot({ path: path.join(evidence, "links-" + name + ".png") });
    };
    await page.goto(app.origin + "/?view=workspace&task=operations#project=" + app.token);
    await click("Environment · Development");
    await by("option", "Testing").click();
    await by("searchbox", "Find a service").fill("orders");
    await click("Select visible");
    await by("button", "Task · Validate").press("Enter");
    await by("option", "Run integration tests").press("Enter");
    await click("Review integration tests");
    const review = by("dialog", "Review integration tests");
    const before = await review.innerText();
    assert.match(before, /orders/);
    assert.match(before, /Testing/);
    await shot("review");
    await click("Run integration tests for 1 service", review);
    const inspect = by("button", "Inspect orders");
    await inspect.waitFor({ timeout: 110000 });
    const receipt = page.locator(".ws-current");
    assert.doesNotMatch(await receipt.innerText(), new RegExp(marker));
    await shot("result");
    const resultButtons = receipt.locator(".ws-steps").getByRole("button");
    const layoutIssues = [];
    for (const width of [1440, 768, 320]) {
      await page.setViewportSize({ width, height: 850 });
      await page.evaluate(
        (w) => (document.documentElement.style.fontSize = w === 320 ? "200%" : "100%"),
        width,
      );
      await inspect.scrollIntoViewIfNeeded();
      const layout = await resultButtons.evaluateAll((actions) => {
        const boxes = actions.map((action) => action.getBoundingClientRect());
        const line = actions[0].closest(".ws-line").getBoundingClientRect();
        const wordsFit = actions.every((action) => {
          const text = action.querySelector("span").firstChild;
          for (const word of text.data.matchAll(/\S+/g)) {
            const range = document.createRange();
            range.setStart(text, word.index);
            range.setEnd(text, word.index + word[0].length);
            if (range.getClientRects().length > 1) return false;
          }
          return true;
        });
        const aligned = boxes.every((box) => box.top === boxes[0].top && box.height === boxes[0].height);
        const stacked = boxes.every(
          (box, index) =>
            box.left === boxes[0].left &&
            box.width === boxes[0].width &&
            (!index || box.top >= boxes[index - 1].bottom),
        );
        return {
          count: boxes.length,
          fillsRow: Math.abs(boxes.at(-1).right - line.right) < 1,
          wordsFit,
          fits: boxes.every((box) => box.left >= 0 && box.right <= innerWidth),
          aligned,
          stacked,
        };
      });
      await shot("result-" + width);
      assert.equal(layout.count, 3);
      assert.ok(layout.fits);
      assert.ok(width === 320 ? layout.stacked : layout.aligned, "Group receipt actions at " + width);
      if (!layout.wordsFit) layoutIssues.push("Broken action label at " + width);
      if (!layout.fillsRow) layoutIssues.push("Unused receipt action space at " + width);
    }
    assert.deepEqual(layoutIssues, []);
    await page.setViewportSize({ width: 1440, height: 850 });
    await page.evaluate(() => (document.documentElement.style.fontSize = "100%"));
    const log = by("button", "View integration log for orders");
    await log.press("Enter");
    const detail = by("dialog", "Run log · orders");
    await detail.getByText("Tests", { exact: true }).waitFor();
    const proof = await detail.innerText();
    for (const [width, colorScheme, forcedColors] of [
      [1440, "light", "none"],
      [768, "dark", "active"],
      [320, "dark", "none"],
    ]) {
      await page.setViewportSize({ width, height: 850 });
      await page.emulateMedia({ colorScheme, forcedColors, reducedMotion: "reduce" });
      await page.evaluate(
        (w) => (document.documentElement.style.fontSize = w === 320 ? "200%" : "100%"),
        width,
      );
      assert.ok(
        await detail.evaluate((d) =>
          [d, ...d.querySelectorAll(".body,.ws-steps,.ws-line")].every(
            (el) => !el.clientWidth || el.scrollWidth <= el.clientWidth + 1,
          ),
        ),
      );
      if (axe) {
        const violations = await detail.evaluate(async (root) =>
          (
            await window.axe.run(root, {
              runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
            })
          ).violations.map((v) => v.id),
        );
        assert.deepEqual(violations, []);
      }
      await shot("log-" + width);
      if (width === 320) {
        const row = detail.getByRole("listitem").filter({ hasText: "Service link tests" });
        await row.scrollIntoViewIfNeeded();
        assert.match(await row.innerText(), /Failed/);
        assert.ok(
          await row.evaluate((item) => {
            const rect = item.getBoundingClientRect();
            return rect.top >= 0 && rect.bottom <= innerHeight && rect.left >= 0 && rect.right <= innerWidth;
          }),
        );
        await shot("log-320-status");
      }
    }
    await page.keyboard.press("Escape");
    assert.ok(await log.evaluate((el) => el === document.activeElement));
    await page.setViewportSize({ width: 1440, height: 850 });
    await page.evaluate(() => (document.documentElement.style.fontSize = "100%"));
    await inspect.click();
    await by("button", "Run tests").waitFor();
    await shot("tests");
    const content = await page.locator("body").innerText();
    assert.ok(
      content.includes("Last integration test run"),
      "The service page must include the failed integration receipt.",
    );
    assert.match(before, /Service link tests/);
    assert.match(proof, /Service link tests/);
    await click("View details");
    const suite = by("dialog", "Run details");
    await suite.getByText("integrations/client.test.cjs", { exact: true }).waitFor();
    assert.doesNotMatch(await suite.innerText(), new RegExp(marker));
    await shot("suite");
    await page.keyboard.press("Escape");
    await page.goBack();
    await by("button", "Environment · Testing").waitFor();
    assert.equal(await by("searchbox", "Find a service").inputValue(), "orders");
    assert.ok(await by("checkbox", "Select orders").isChecked());
    assert.deepEqual(issues, []);
  },
);
