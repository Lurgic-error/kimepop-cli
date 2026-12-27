const path = require("node:path");
const { chromium } = require("playwright");
const test = require("node:test");
const assert = require("node:assert/strict");
const setup = require("../fixtures/postgres-index-review.cjs");
const gui = require("../../gui/server");

for (const runtime of ["go", "node"])
  test(
    runtime + " read-only saved index check, filtered return and revoked PostgreSQL access",
    {
      skip: !process.env.KP_PRIVATE_PG_BIN || !process.env.KIMEPOP_GO,
      timeout: 300000,
    },
    async (t) => {
      const { root, table, sql } = await setup(t, runtime);
      const server = await gui({ port: "0", chooseFolder: async () => root });
      t.after(() => server.close());
      const browser = await chromium.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({
        viewport: { width: 1440, height: 900 },
        colorScheme: "light",
        reducedMotion: "reduce",
      });
      page.setDefaultTimeout(25000);
      const leaks = [],
        errors = [];
      const forbidden =
        /private-id|isolation-marker|hidden-code|kp_reader|postgres(ql)?:|SELECT |payload|data ->|::text/i;
      page.on("pageerror", (e) => errors.push(e.name));
      page.on("response", (r) => {
        if (r.url().endsWith("/database") && r.request().postDataJSON()?.action === "catalog")
          leaks.push(r.text().then((text) => forbidden.test(text)));
      });
      const shot = async (name) => {
        // The full-width list deliberately spans the padded text gutter. Check
        // overflow against its card (then the main scroller and the viewport).
        const over = await page.evaluate(() =>
          [
            document.documentElement,
            document.querySelector("main"),
            document.querySelector(".inspection-result").closest(".body"),
          ].some((el) => el.scrollWidth > el.clientWidth + 1),
        );
        assert.equal(over, false, name + " should fit document and main");
        if (process.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(process.env.KP_EVIDENCE, "saved-index-" + runtime + "-" + name + ".png"),
          });
        const layout = await results.evaluate((el) => {
          const body = el.closest(".body"),
            bounds = body.getBoundingClientRect();
          const edge = el.querySelector(".saved-indexes,.db-facts").getBoundingClientRect();
          const actions = [...body.querySelector(".data-actions").children].map((button) =>
            button.getBoundingClientRect(),
          );
          const same = actions.every((rect) =>
            actions.every(
              (other) =>
                Math.abs(rect.y - other.y) > 1 ||
                (Math.abs(rect.width - other.width) < 1 && rect.height === other.height),
            ),
          );
          return { same, flush: Math.abs(bounds.x - edge.x) < 1 && Math.abs(bounds.right - edge.right) < 1 };
        });
        assert.deepEqual(
          layout,
          { same: true, flush: true },
          name + " should align actions and join dividers",
        );
      };
      const button = (name) => page.getByRole("button", { name, exact: true }).first();
      const click = (name) => button(name).click();
      const main = page.locator("main");
      const results = main.locator(".inspection-result");
      const query = results.getByRole("searchbox", { name: "Search saved indexes" });
      const check = results.getByRole("button", { name: /^Check label ascending, rating descending/ });
      await page.goto("http://127.0.0.1:" + server.address().port + "/");
      for (const name of [
        "Open project",
        "Choose folder…",
        "Console",
        "Database connections",
        "Test connection",
      ])
        await click(name);
      await main.getByText("Reachable", { exact: true }).waitFor();
      assert.match(await main.innerText(), /Apply permission\s+Insufficient permission/i);
      await click("Review migrations");
      await main.getByText("PostgreSQL inspection", { exact: true }).waitFor();
      assert.equal(await button("Review saved indexes").count(), 1);
      assert.equal(await button("Review saved indexes").isDisabled(), true);
      const choose = async (name) => {
        await page.getByRole("button", { name: /^Inspect module/ }).click();
        await page.getByRole("option", { name, exact: true }).click();
      };
      const picker = page.getByRole("button", { name: /^Inspect module/ });
      await picker.focus();
      await page.keyboard.press("Enter");
      await page.getByRole("option", { name: "crmSurvey", exact: true }).waitFor();
      await page.keyboard.press("Escape");
      assert.equal(await picker.evaluate((el) => el === document.activeElement), true);
      assert.equal(await button("Review saved indexes").isDisabled(), true);
      await page.keyboard.press("Enter");
      await page.keyboard.press("End");
      await page.keyboard.press("Enter");
      assert.match(await picker.innerText(), /crmSurvey/);
      await click("Review saved indexes");
      await query.waitFor();
      assert.equal(await results.getByText(/Definition matched/).count(), 2);
      assert.match(await results.innerText(), /Low scans do not establish redundancy/);
      await shot("list");
      await query.fill("missing");
      await results.getByText("No matching indexes", { exact: true }).waitFor();
      await query.fill("rating");
      assert.equal(await results.getByText(/Definition matched/).count(), 1);
      await check.focus();
      await page.keyboard.press("Enter");
      await results.getByText(/Query not executed/).waitFor();
      assert.match(await results.innerText(), /Rows checked\s+5/);
      assert.match(await results.innerText(), /Missing or null keys\s+2/);
      assert.match(
        await results.innerText(),
        runtime === "go" ? /Duplicate groups\s+1/ : /Duplicate groups\s+2/,
      );
      assert.match(
        await results.innerText(),
        runtime === "go" ? /Rows in duplicate groups\s+2/ : /Rows in duplicate groups\s+4/,
      );
      assert.equal(forbidden.test(await results.innerText()), false);
      await shot("details");
      await page.setViewportSize({ width: 768, height: 930 });
      await page.emulateMedia({ colorScheme: "dark" });
      await shot("dark");
      await click("Back to saved indexes");
      await check.waitFor();
      assert.equal(await query.inputValue(), "rating");
      assert.equal(await check.evaluate((el) => el === document.activeElement), true);
      await page.setViewportSize({ width: 320, height: 740 });
      await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
      await page.emulateMedia({ forcedColors: "active" });
      await check.scrollIntoViewIfNeeded();
      await shot("compact");
      for (const field of [query, page.getByRole("searchbox", { name: "Search dictionary" })]) {
        assert.equal(
          await field.evaluate((el) => {
            const c = document.createElement("canvas").getContext("2d");
            const style = getComputedStyle(el);
            c.font = style.fontWeight + " " + style.fontSize + " " + style.fontFamily;
            return (
              c.measureText(el.placeholder).width +
                parseFloat(style.paddingLeft) +
                parseFloat(style.paddingRight) <=
              el.clientWidth
            );
          }),
          true,
          "Search hint should fit at 320px with 200% text",
        );
      }
      await check.click();
      await results.getByText(/Query not executed/).waitFor();
      await shot("compact-detail");
      await sql("REVOKE SELECT ON public." + table + " FROM kp_reader");
      await click("Check again");
      await results.getByText("Inspection unavailable", { exact: true }).waitFor();
      assert.doesNotMatch(await results.innerText(), /Rows checked|Duplicate groups/);
      await sql("GRANT SELECT ON public." + table + " TO kp_reader");
      await click("Retry inspection");
      await results.getByText(/Query not executed/).waitFor();
      // Hold a completed check in the browser until the next module has its
      // own fresh result. Releasing it must not reintroduce the old counts.
      let release, ready;
      const started = new Promise((resolve) => {
        ready = resolve;
      });
      const held = new Promise((resolve) => {
        release = resolve;
      });
      await page.route("**/database", async (route) => {
        if (route.request().postDataJSON().operation !== "index-check") return route.continue();
        const response = await route.fetch();
        ready();
        await held;
        await route.fulfill({ response });
      });
      const returned = page.waitForResponse(
        (r) => r.url().endsWith("/database") && r.request().postDataJSON().operation === "index-check",
      );
      try {
        await click("Check again");
        await started;
        await choose("crmRecord");
        assert.equal(await results.innerText(), "");
        await click("Review saved indexes");
        await results.getByText("No saved public indexes", { exact: true }).waitFor();
      } finally {
        release();
      }
      await (await returned).finished();
      await page.evaluate(
        () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
      );
      assert.match(await results.innerText(), /No saved public indexes/);
      assert.doesNotMatch(await results.innerText(), /crmSurvey|Duplicate groups/);
      assert.equal((await Promise.all(leaks)).some(Boolean), false);
      assert.deepEqual(errors, []);
    },
  );
