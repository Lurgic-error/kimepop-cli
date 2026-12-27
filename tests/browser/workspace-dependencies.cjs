const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { browserType } = require("./fixture-engine.cjs");
const linked = require("../workspace-links-fixture.cjs");

test(
  "reviewing local dependencies preserves filters, explains blockers and never authorizes a service command",
  {
    timeout: 180000,
  },
  async (t) => {
    const { KP_EVIDENCE: evidence, KP_AXE: axe } = process.env;
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const app = await linked(t, "node");
    const page = await browser.newPage({ viewport: { width: 1440, height: 920 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(13000);
    const issues = [],
      calls = [];
    page.on("pageerror", (error) => issues.push(error.name));
    page.on("request", (req) => {
      if (req.url() === app.origin + "/service" && req.method() === "POST")
        calls.push(req.postDataJSON().verb);
    });
    if (axe) await page.addInitScript({ path: axe });
    const by = (role, name, parent = page) => parent.getByRole(role, { name, exact: true }).first();
    const click = (name, parent) => by("button", name, parent).click();
    const task = async (from, to) => {
      await by("button", "Task · " + from).press("Enter");
      await by("option", to).press("Enter");
    };
    const search = by("searchbox", "Find a service");
    const counts = page.locator(".ws-ops .ws-controls .ws-count");
    const selected = (n) => counts.getByText(n + " selected", { exact: true }).waitFor();
    const review = by("button", "Review dependencies");
    const dialog = by("dialog", "Review dependencies");
    const add = by("button", "Include 1 service", dialog);
    const focused = async (locator) => {
      await locator.waitFor();
      assert.ok(await locator.evaluate((el) => document.activeElement === el));
    };
    const inspect = async (name, width, theme, large = false) => {
      await page.setViewportSize({ width, height: 890 });
      await page.emulateMedia({
        colorScheme: theme === "dark" ? "dark" : "light",
        forcedColors: theme === "forced" ? "active" : "none",
      });
      await page.evaluate(
        (isLarge) => (document.documentElement.style.fontSize = isLarge ? "200%" : ""),
        large,
      );
      if (await add.isVisible()) {
        if (large && evidence) {
          await dialog.evaluate((d) => (d.scrollTop = 0));
          await page.screenshot({ path: path.join(evidence, name + "-top.png") });
        }
        await add.focus();
        await add.scrollIntoViewIfNeeded();
        await focused(add);
      }
      const result = await page.evaluate(
        async (audit) => {
          const scope = document.querySelector("dialog[open]") || document.querySelector(".ws-ops");
          const widths = [
            ...document.querySelectorAll(
              "html,body,#editor,#module,.ws-ops, .ws-ops header,.ws-ops .ws-buttons,dialog[open],dialog[open] .body,dialog[open] .ws-steps,dialog[open] footer,.ws-ops button,dialog[open] button",
            ),
          ]
            .filter((el) => el.clientWidth && el.scrollWidth > el.clientWidth + 1)
            .map((el) => [el.className, el.scrollWidth - el.clientWidth]);
          const groups = [
            ...document.querySelectorAll(".ws-ops header .ws-buttons, dialog[open] footer"),
          ].map(
            (group) =>
              [...new Set([...group.querySelectorAll(":scope > button")].map((el) => el.offsetHeight))]
                .length,
          );
          const violations = audit
            ? (
                await window.axe.run(scope, {
                  runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
                })
              ).violations.map((v) => [v.id, v.nodes[0].target])
            : [];
          return { widths, groups, violations };
        },
        !!axe && theme !== "forced",
      );
      if (evidence) await page.screenshot({ path: path.join(evidence, name + ".png") });
      assert.deepEqual(result.widths, [], name);
      assert.deepEqual(result.violations, [], name);
      assert.ok(
        result.groups.every((size) => size <= 1),
        name + " sibling actions",
      );
      if (name === "review-768") {
        const wrapping = await review
          .locator("span")
          .evaluate(
            (label) =>
              label.getBoundingClientRect().height >
              Number.parseFloat(getComputedStyle(label).lineHeight) + 1,
          );
        assert.equal(wrapping, false, "The action label should fit the available header width");
        const box = await dialog.boundingBox();
        assert.ok(
          box.height < 810 && Math.abs(box.x * 2 + box.width - width) < 2,
          "A short dependency review should use a compact centered dialog",
        );
      }
    };
    await page.goto(app.origin + "/?view=workspace&task=operations#project=" + app.token);
    await search.waitFor();
    assert.equal(await review.count(), 0);
    const chooseTask = by("button", "Task · Validate");
    await chooseTask.click();
    await by("option", "Validate").waitFor();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Escape");
    await focused(chooseTask);
    assert.equal(await chooseTask.getAttribute("aria-expanded"), "false");
    await click("Service");
    await search.fill("orders");
    await task("Validate", "Start");
    assert.equal(await review.count(), 1, "A local server task needs a dependency review");
    assert.ok(await review.isDisabled());
    await click("Select visible");
    await inspect("services-1440", 1440, "light");
    await review.press("Enter");
    await add.waitFor();
    const body = await dialog.innerText();
    assert.match(body, /Development/);
    assert.match(body, /[Ss]tart/);
    assert.match(body, /invoicing/);
    assert.match(body, /[Rr]equired by orders/);
    assert.match(body, /1 outside the current filter/);
    // The review badge and the roster both show the current selection, even
    // briefly after Escape while the browser dispatches the close event.
    await dialog.getByText("1 selected", { exact: true }).waitFor();
    await selected(1);
    await inspect("review-1440", 1440, "light");
    await inspect("review-768", 768, "forced");
    await inspect("review-320", 320, "dark", true);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await focused(review);
    assert.equal(await search.inputValue(), "orders");
    await selected(1);
    await inspect("services-320", 320, "dark", true);
    await inspect("services-768", 768, "light");
    await task("Start", "Restart");
    await review.click();
    await dialog.getByText(/Start orders first/).waitFor();
    assert.equal(await dialog.getByRole("button", { name: /^Include/ }).count(), 0);
    await inspect("blocked", 768, "light");
    await page.keyboard.press("Escape");
    await task("Restart", "Start");
    await review.click();
    await add.waitFor();
    // A failed read leaves the selected service intact. Reopen explicitly.
    await page.route("**/service", (route) => route.abort("failed"), { times: 1 });
    await add.click();
    await dialog.getByText(/Could not check dependencies/).waitFor();
    assert.equal(await add.count(), 0);
    await page.keyboard.press("Escape");
    await selected(1);
    await review.click();
    await add.waitFor();
    // Only the status digest is simulated. The host test changes actual
    // listeners and independently checks that they change this digest.
    await page.route(
      "**/service",
      async (route) => {
        const response = await route.fetch();
        const json = await response.json();
        await route.fulfill({ response, json: { ...json, snapshot: "changed" } });
      },
      { times: 1 },
    );
    await add.click();
    await dialog.getByText(/selection or service status changed/i).waitFor();
    assert.equal(await add.count(), 0);
    await page.keyboard.press("Escape");
    await selected(1);
    await review.click();
    await add.waitFor();
    // A late recheck on a dismissed dialog cannot affect a later selection.
    let resume;
    const waiting = new Promise((resolve) => {
      resume = resolve;
    });
    await page.route("**/service", async (route) => {
      if (route.request().postDataJSON()?.verb !== "dependencies") return route.continue();
      const response = await route.fetch();
      await waiting;
      await route.fulfill({ response });
    });
    const sent = page.waitForRequest(
      (req) => req.url() === app.origin + "/service" && req.postDataJSON()?.verb === "dependencies",
    );
    await add.click();
    const recheck = await sent;
    await page.keyboard.press("Escape");
    await click("Clear selection");
    resume();
    await recheck.response();
    await page.unroute("**/service");
    await selected(0);
    await click("Select visible");
    await review.click();
    await add.press("Enter");
    await dialog.waitFor({ state: "hidden" });
    await selected(2);
    await counts.getByText("1 outside the current filter", { exact: true }).waitFor();
    await focused(by("button", "Review startup"));
    assert.equal(await search.inputValue(), "orders");
    assert.equal(await page.locator(".ws-roster th[aria-sort]").getAttribute("aria-sort"), "descending");
    await search.fill("");
    for (const order of ["descending", "ascending"]) {
      if (order === "ascending") await click("Service");
      assert.equal(await page.locator(".ws-roster th[aria-sort]").getAttribute("aria-sort"), order);
      for (const name of ["orders", "invoicing"])
        assert.ok(await by("checkbox", "Select " + name).isChecked());
    }
    await search.fill("orders");
    await page.reload();
    await selected(2);
    assert.equal(await search.inputValue(), "orders");
    assert.deepEqual(
      calls.filter((verb) => ["plan", "commit", "profile"].includes(verb)),
      [],
    );
    await click("Review startup");
    const command = by("dialog", "Review startup");
    await by("button", "Start 2 services", command).waitFor();
    assert.deepEqual(await command.locator(".ws-steps strong").allTextContents(), [
      "Start · invoicing",
      "Start · orders",
    ]);
    await page.keyboard.press("Escape");
    await command.waitFor({ state: "hidden" });
    const startup = by("button", "Review startup");
    await focused(startup);
    await startup.click();
    await by("button", "Start 2 services", command).waitFor();
    await click("Cancel", command);
    await command.waitFor({ state: "hidden" });
    await focused(startup);
    await selected(2);
    assert.equal(await search.inputValue(), "orders");
    assert.deepEqual(await app.call("read").then((s) => s.recent), []);
    await review.click();
    await dialog.getByText("No services to add", { exact: true }).waitFor();
    assert.equal(await add.count(), 0);
    await page.keyboard.press("Escape");
    await click("Clear selection");
    await click("Select visible");
    await review.click();
    await add.waitFor();
    const original = path.join(app.root, "services", "invoicing");
    const old = path.join(app.root, "previous-invoicing");
    fs.renameSync(original, old);
    fs.cpSync(old, original, { recursive: true });
    await add.click();
    await by("button", "Reload workspace").waitFor();
    await selected(1);
    await inspect("stale", 1440, "light");
    assert.deepEqual(
      calls.filter((verb) => ["plan", "commit", "profile"].includes(verb)),
      ["plan", "plan"],
    );
    assert.equal((await app.call("read")).recent.length, 0);
    assert.deepEqual(issues, []);
  },
);
