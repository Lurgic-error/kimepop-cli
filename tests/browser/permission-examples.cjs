const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const { go, example } = require("../fixtures/permission-examples.cjs");

for (const runtime of ["go", "node"])
  test(
    runtime + " explains synthetic access offline and keeps live permission checks separate",
    { skip: runtime === "go" && !go, timeout: 240000 },
    async (t) => {
      const axe = process.env.KP_AXE;
      const f = example(t, runtime, true);
      const gui = await require("../../gui/server")({ port: "0", chooseFolder: async () => f.root });
      f.cleanup.push(() => gui.close());
      const browser = await browserType.launch();
      f.cleanup.push(() => browser.close());
      const page = await browser.newPage({ viewport: { width: 1440, height: 940 }, reducedMotion: "reduce" });
      if (axe) await page.addInitScript({ path: axe });
      const origin = "http://127.0.0.1:" + gui.address().port;
      const errors = [],
        sent = [];
      page.setDefaultTimeout(20000);
      page.on("pageerror", (e) => errors.push(e.name));
      page.on("request", (req) => {
        const target = new URL(req.url());
        if (target.origin !== origin) errors.push("external request");
        if (target.pathname === "/admin") {
          const { action, archiveScope, revision, ...body } = req.postDataJSON();
          if (action === "explainPermission") {
            if (!archiveScope || !revision) errors.push("missing context");
            sent.push(body);
          } else if (!["describe", "activity", "status"].includes(action))
            errors.push("unexpected admin action");
        }
      });
      const button = (name, owner = page) => owner.getByRole("button", { name, exact: true }).first();
      const capture = async (name) => {
        if (f.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(f.env.KP_EVIDENCE, runtime + "-" + browserType.name() + "-" + name + ".png"),
          });
      };
      await page.goto(origin);
      await page.locator("#startup").waitFor({ state: "hidden", timeout: 30000 });
      await button("Open project").click();
      await button("Choose folder…").click();
      await button("Review changes").waitFor();
      await page.goto(origin + "/?view=docs" + new URL(page.url()).hash);
      const docsUrl = page.url();
      const list = page.getByRole("region", { name: "Generated routes" });
      const filter = page.getByLabel("Search Generated routes");
      const filterText = "/claims/{claimId}";
      await filter.fill(filterText);
      assert.equal(
        await list.locator("..").getByText(/Inspect → Explain access/).count(),
        1,
        "The offline documentation points to the supported permission examples",
      );
      await button("Path", list).press("Enter");
      const inspect = (id) => button("Inspect", page.locator('tr[data-return-key="' + id + '"]'));
      const route = "GET /local-api/claims/{claimId}";
      const trigger = inspect(route);
      await trigger.press("Enter");
      const details = page.getByRole("dialog", { name: route, exact: true });
      await details.waitFor();
      const explain = button("Explain access", details);
      if (!(await explain.count())) await capture("before");
      assert.equal(await explain.count(), 1, "An opened route has an offline permission example.");
      assert.equal(await button("Test request", details).count(), 1);
      await explain.press("Enter");
      const dialog = page.getByRole("dialog", { name: "Explain access", exact: true });
      const control = (name) => button(name, dialog);
      const check = control("Check example");
      await dialog.waitFor();
      assert.match(await dialog.innerText(), /synthetic|fictional/i);
      assert.match(await dialog.innerText(), /claim:read/);
      assert.match(await dialog.innerText(), /workflow:human/);
      assert.equal(await dialog.locator("input:not([type=checkbox]),textarea").count(), 0);
      assert.equal(sent.length, 0);
      const run = async (allow) => {
        await check.press("Enter");
        await dialog
          .getByText(allow ? "Allowed in this example" : "Denied in this example", { exact: true })
          .waitFor();
        assert.ok(
          await check.evaluate((el) => el === document.activeElement),
          "Keyboard focus stays on Check example",
        );
      };
      await run(false);
      assert.match(await dialog.innerText(), /missing|needs/i);
      await control("Exact").click();
      await run(false);
      assert.match(await dialog.innerText(), /assignment/i);
      await control("This record").click();
      await run(true);
      assert.deepEqual(sent.at(-1), {
        route,
        grants: "exact",
        principal: "human",
        creator: false,
        assignment: "matching",
        humanGrant: true,
      });
      await capture("allow");
      const fits = async (width, forced = false) => {
        await page.setViewportSize({ width, height: width === 320 ? 700 : 940 });
        await page.emulateMedia({
          colorScheme: width > 960 ? "light" : "dark",
          forcedColors: forced ? "active" : "none",
        });
        await page.evaluate(
          (width) => (document.documentElement.style.fontSize = width === 320 ? "200%" : ""),
          width,
        );
        if (width === 320) await control("Assignment · This record").waitFor();
        const valid = await dialog.evaluate((el) => ({
          fits: [el, ...el.querySelectorAll(".body,button,.views")].every(
            (e) => e.scrollWidth <= e.clientWidth + 1,
          ),
          joined: [...el.querySelectorAll(".views")].every((group) => {
            const visible = [...group.querySelectorAll("button")].filter(b => b.offsetWidth);
            if (innerWidth <= 480)
              return visible.length === 1 && visible[0].getAttribute("aria-haspopup") === "listbox";
            const segments = visible.map(b => b.getBoundingClientRect());
            return segments.length >= 2 && segments.every((r, i) =>
              Math.abs(r.width - segments[0].width) <= 1 &&
              r.height === segments[0].height &&
              (!i || Math.abs(r.left - segments[i - 1].right) <= 1));
          }),
          words: [...el.querySelectorAll(".views button span")].every((label) => {
            if (!label.offsetWidth) return true;
            const range = document.createRange();
            return [...label.textContent.matchAll(/\S+/g)].every(({ index, 0: word }) => {
              range.setStart(label.firstChild, index);
              range.setEnd(label.firstChild, index + word.length);
              return new Set([...range.getClientRects()].map((rect) => Math.round(rect.y))).size === 1;
            });
          }),
        }));
        if (width === 320) {
          await control("Assignment · This record").evaluate((el) => el.scrollIntoView({ block: "center" }));
          await capture("assignment-320");
        }
        if (!valid.joined) {
          const sizes = await dialog.evaluate((el) =>
            [...el.querySelectorAll(".views button")].map((button) => {
              const { width, height, top, left } = button.getBoundingClientRect();
              return {
                width,
                height,
                top,
                left,
                layout: button.offsetHeight,
                computed: getComputedStyle(button).height,
              };
            }),
          );
          t.diagnostic("Segment geometry " + JSON.stringify(sizes));
        }
        assert.deepEqual(
          valid,
          { fits: true, joined: true, words: true },
          "Full labels and matched choices at " + width,
        );
        if (axe && (width === 320 || width === 1440)) {
          const issues = await dialog.evaluate(async (el) =>
            (
              await window.axe.run(el, {
                runOnly: {
                  type: "tag",
                  values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"],
                },
              })
            ).violations.map((v) => v.id),
          );
          assert.deepEqual(issues, []);
        }
        await check.scrollIntoViewIfNeeded();
        await capture(String(width));
      };
      for (const width of [1440, 960, 768, 680, 320]) await fits(width, width === 680);
      await control("Request type · Human").press("Enter");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      await control("Request type · Service").waitFor();
      assert.equal(await dialog.getByText("Allowed in this example", { exact: true }).count(), 0);
      await run(false);
      assert.match(await dialog.innerText(), /service|human/i);
      await capture("machine");
      await control("Request type · Service").click();
      await dialog.getByRole("option", { name: "Human" }).click();
      await control("Assignment · This record").click();
      await dialog.getByRole("option", { name: "Other record" }).click();
      await run(false);
      await control("Who is making the request? · Someone else").click();
      await dialog.getByRole("option", { name: "Creator" }).click();
      await run(true);
      await dialog.getByRole("checkbox").uncheck();
      await run(false);
      await capture("missing-human");
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      assert.ok(await explain.evaluate((el) => el === document.activeElement));
      await page.keyboard.press("Escape");
      await details.waitFor({ state: "detached" });
      assert.ok(await trigger.evaluate((el) => el === document.activeElement));
      assert.equal(await filter.inputValue(), filterText);
      assert.equal(page.url(), docsUrl);
      assert.equal(await list.locator('th[aria-sort="ascending"]').count(), 1);
      await page.setViewportSize({ width: 1100, height: 925 });
      await page.evaluate(() => (document.documentElement.style.fontSize = ""));
      const audit = "GET /local-api/claims/{claimId}/audit";
      await inspect(audit).click();
      const history = page.getByRole("dialog", { name: audit, exact: true });
      await history.waitFor();
      assert.equal(await button("Explain access", history).count(), 0);
      assert.equal(await button("Test request", history).count(), 1);
      await page.keyboard.press("Escape");
      await history.waitFor({ state: "detached" });
      await filter.fill("/products/by-title");
      await inspect("GET /local-api/products/by-title").click();
      await button("Explain access").click();
      await control("Action only").click();
      await run(false);
      assert.match(await dialog.innerText(), /inventory:read/);
      await control("Close example").press("Enter");
      await dialog.waitFor({ state: "detached" });
      assert.ok(await button("Explain access").evaluate((el) => el === document.activeElement));
      assert.equal(await filter.inputValue(), "/products/by-title");
      await button("Explain access").click();
      await control("Exact").click();
      await run(true);
      await capture("query");
      // A late successful response must not attach to changed inputs.
      let held, release;
      const captured = new Promise((done) => (held = done)),
        delayed = new Promise((done) => (release = done));
      await page.route("**/admin", async (route) => {
        if (route.request().postDataJSON().action !== "explainPermission") return route.continue();
        const response = await route.fetch();
        held();
        await delayed;
        await route.fulfill({ response }).catch(() => {});
      });
      const prior = sent.length;
      await check.press("Enter");
      await captured;
      await dialog.getByText("Checking saved rules…", { exact: true }).waitFor();
      await page.keyboard.press("Enter");
      assert.equal(sent.length, prior + 1);
      await control("Read only").click();
      release();
      await page.unrouteAll({ behavior: "wait" });
      assert.equal(sent.length, prior + 1);
      await page.evaluate(
        () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
      );
      assert.equal(await dialog.getByText("Allowed in this example", { exact: true }).count(), 0);
      await run(false);
      fs.appendFileSync(f.spec("product"), "\n");
      await check.click();
      await dialog
        .getByRole("alert")
        .filter({ hasText: /refresh|reopen|changed/i })
        .waitFor();
      assert.equal(await dialog.getByText("Allowed in this example", { exact: true }).count(), 0);
      assert.equal(await control("Read only").getAttribute("aria-pressed"), "true");
      await control("Exact").click();
      assert.match(await dialog.getByRole("alert").innerText(), /refresh|reopen|changed/i);
      await capture("stale");
      const state = await page.evaluate(() =>
        JSON.stringify([localStorage, sessionStorage, location.href, history.state]),
      );
      assert.ok(!/explainPermission|humanGrant|fixtureRow|fixtureReader|otherRow/.test(state));
      assert.deepEqual(errors, []);
      t.diagnostic(sent.length + " synthetic checks without a live API request");
    },
  );
