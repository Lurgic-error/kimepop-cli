const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter, once } = require("node:events");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const prepare = require("../fixtures/receipt-maintenance.cjs");
const gui = require("../../gui/server");

for (const runtime of ["go", "node"])
  test(
    runtime + " reviewed receipt cleanup survives response loss without sending twice",
    {
      skip: process.env.KP_OPERATIONS_LIVE !== "1" || (runtime === "go" && !process.env.KIMEPOP_GUI_TEST_GO),
      timeout: 360000,
    },
    async (t) => {
      const { root, keys, add } = await prepare(t, runtime);
      const server = await gui({ port: "0", chooseFolder: async () => root });
      t.after(() => server.close());
      const browser = await browserType.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(30000);
      const origin = "http://127.0.0.1:" + server.address().port;
      const chosen = await page.request.post(origin + "/choose", { data: {}, headers: { Origin: origin } });
      assert.equal(chosen.status(), 200);
      const { session } = await chosen.json();
      const errors = [];
      let previews = 0,
        writes = 0,
        lookups = 0;
      const requests = [];
      page.on("pageerror", (err) => errors.push(err.name));
      page.on("request", (req) => {
        if (req.method() !== "POST") return;
        const route = new URL(req.url()).pathname;
        if (route === "/fields/revision") {
          const body = req.postDataJSON();
          if (!body.wholeProject || !body.receiptCleanup || !body.settings || body.name || body.compareOnly)
            errors.push("scope");
          previews++;
        }
        if (route === "/fields/apply") {
          writes++;
          requests.push(req.postDataJSON());
        }
        if (route === "/fields/status") lookups++;
      });
      const button = (name) => page.getByRole("button", { name, exact: true });
      const dialog = (name) => page.getByRole("dialog", { name, exact: true });
      const wait = async (name) => dialog(name).waitFor({ timeout: 145000 });
      const shot = async (label) => {
        if (process.env.KP_EVIDENCE)
          await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, runtime + "-" + label + ".png") });
      };
      await page.goto(origin + "/?view=migrations#project=" + session);
      const trigger = button("Review receipts");
      await button("Refresh history").waitFor();
      await shot("entry");
      assert.equal(await trigger.count(), 1, "expose cleanup on saved project with request replay");
      assert.equal(previews, 0);
      const search = page.getByRole("searchbox", { name: "Search dictionary" });
      await search.fill("claim.quantity");
      await trigger.press("Enter");
      await wait("Retry receipts");
      assert.match(await dialog("Retry receipts").innerText(), /review\.db/);
      await shot("counts");
      assert.equal(writes, 0);
      await button("Review removal").click();
      await wait("Remove expired receipts?");
      const confirm = dialog("Remove expired receipts?");
      const remove = button("Remove 2 receipts");
      assert.equal(await remove.count(), 1);
      assert.deepEqual(keys(), [1, 1, 9999999999]);
      for (const [width, theme, text] of [
        [1440, "light", 100],
        [768, "dark", 100],
        [768, "forced", 100],
        [320, "light", 200],
      ]) {
        await page.setViewportSize({ width, height: 844 });
        await page.emulateMedia({
          colorScheme: theme === "dark" ? "dark" : "light",
          forcedColors: theme === "forced" ? "active" : "none",
        });
        await page.evaluate((n) => (document.documentElement.style.fontSize = n + "%"), text);
        await remove.focus();
        await remove.scrollIntoViewIfNeeded();
        const body = await confirm.innerText();
        assert.ok(
          body.includes("review.db") && !/private-example|_request_receipts|[a-f0-9]{64}|:\/\//.test(body),
        );
        const fit = await confirm.evaluate((el) => {
          const actions = [...el.querySelectorAll("footer button")].map((b) => b.getBoundingClientRect());
          const r = el.getBoundingClientRect();
          if (el.querySelector("header").getBoundingClientRect().top < r.top - 1) return false;
          const details = el.querySelector(".body");
          if (details.scrollWidth > details.clientWidth + 1) return false;
          if (innerWidth >= 768 && (Math.abs(r.left + r.right - innerWidth) > 2 || r.height > innerHeight - 60))
            return false;
          return (
            el.scrollWidth <= el.clientWidth + 1 &&
            actions.length === 2 &&
            actions.every(
              (a) =>
                a.left >= -1 &&
                a.right <= innerWidth + 1 &&
                actions.every((b) => Math.abs(a.top - b.top) > 1 || a.height === b.height),
            ) &&
            actions[1].bottom <= innerHeight + 1 &&
            actions[1].top > 0
          );
        });
        assert.ok(fit, "dialog reflows at " + width + "px and " + text + "%");
        await shot(width + "-" + theme + "-" + text);
      }
      await remove.press("Escape");
      await confirm.waitFor({ state: "detached" });
      assert.equal(writes, 0);
      assert.equal(await search.inputValue(), "claim.quantity");
      assert.equal(await trigger.evaluate((el) => document.activeElement === el), true);
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.evaluate(() => (document.documentElement.style.fontSize = ""));
      await trigger.click();
      await wait("Retry receipts");
      await button("Review removal").click();
      add(1, 1, "replaced");
      await remove.click();
      await wait("New review needed");
      assert.deepEqual(keys(), [1, 1, 9999999999]);
      assert.equal(writes, 1);
      await button("Review again").press("Enter");
      await wait("Retry receipts");
      await button("Review removal").click();
      await page.route(
        "**/fields/apply",
        async (route) => {
          const response = await route.fetch({ timeout: 145000 });
          assert.equal(response.status(), 200);
          const result = await response.json();
          assert.equal(result.status, "complete");
          await route.abort("failed");
        },
        { times: 1 },
      );
      await remove.press("Enter");
      await wait("Outcome unknown");
      await shot("unknown");
      assert.equal(await remove.count(), 0);
      assert.equal(writes, 2);
      assert.deepEqual(keys(), [9999999999]);
      assert.ok(
        requests.every(
          (r) => r.count === 2 && r.kind === "receipts" && r.confirmed === true && !r.approval && !r.actor,
        ),
      );
      // Simulate an unavailable status endpoint and then a pending lookup.
      // The original write and all final database observations are real.
      await page.route("**/fields/status", (route) => route.abort("failed"), { times: 1 });
      await button("Check status").click();
      await dialog("Outcome unknown")
        .getByText(/Status unavailable/)
        .waitFor();
      await page.route(
        "**/fields/status",
        (route) =>
          route.fulfill({
            json: {
              id: requests.at(-1).id,
              kind: "receipts",
              target: "review",
              status: "pending",
            },
          }),
        { times: 1 },
      );
      await button("Check status").press("Enter");
      await wait("Removal in progress");
      assert.equal(writes, 2);
      assert.equal(await remove.count(), 0);
      let release;
      const held = new Promise((resolve) => (release = resolve));
      const gate = new EventEmitter();
      await page.route(
        "**/fields/status",
        async (route) => {
          gate.emit("paused", route.request());
          await held;
          await route.abort("failed").catch(() => {});
        },
        { times: 1 },
      );
      // The request event can precede interception. Reload only after this
      // lookup owns the one-shot rule, or the recovery request can consume it.
      try {
        const [lookup, [paused]] = await Promise.all([
          page.waitForRequest((req) => req.url() === origin + "/fields/status"),
          once(gate, "paused", { signal: AbortSignal.timeout(30000) }),
          button("Check status").click(),
        ]);
        assert.ok(lookup === paused, "the in-flight status lookup is held across reload");
        await wait("Checking status");
        await page.reload();
      } finally {
        release();
      }
      await wait("Receipts removed");
      assert.equal(writes, 2);
      assert.equal(lookups, 4);
      assert.match(await dialog("Receipts removed").innerText(), /2 expired/);
      await shot("confirmed");
      await button("Done").click();
      await page.getByText("Retry cleanup · review", { exact: true }).first().waitFor();
      await trigger.click();
      await wait("Retry receipts");
      assert.equal(await button("Review removal").count(), 0);
      assert.match(await dialog("Retry receipts").innerText(), /No expired/);
      assert.equal(writes, 2);
      assert.equal(previews, 4);
      assert.deepEqual(keys(), [9999999999]);
      await button("Done").click();
      add(4, 1);
      await trigger.click();
      await wait("Retry receipts");
      await button("Review removal").click();
      let received;
      const committed = new Promise((resolve) => (received = resolve));
      let resume;
      const paused = new Promise((resolve) => (resume = resolve));
      await page.route(
        "**/fields/apply",
        async (route) => {
          const response = await route.fetch({ timeout: 145000 });
          received((await response.json()).status);
          await paused;
          await route.abort("failed").catch(() => {});
        },
        { times: 1 },
      );
      await button("Remove 1 receipt").click();
      await wait("Removing expired receipts");
      assert.equal(await committed, "complete");
      assert.deepEqual(keys(), [9999999999]);
      await page.reload();
      resume();
      await wait("Receipts removed");
      assert.match(await dialog("Receipts removed").innerText(), /1 expired receipt\./);
      assert.equal(writes, 3);
      assert.equal(lookups, 5);
      await button("Done").click();
      const stored = { id: requests.at(-1).id, kind: "receipts", count: 1, target: "review" };
      await page.evaluate(
        ({ session, stored }) => sessionStorage.setItem("kimepop.fields." + session, JSON.stringify(stored)),
        { session, stored },
      );
      await page.route(
        "**/fields/status",
        (route) => route.fulfill({ json: { ...stored, status: "unconfirmed" } }),
        { times: 1 },
      );
      await trigger.click();
      await wait("Outcome unknown");
      assert.equal(
        await button("Open migration history").count(),
        1,
        "operators can reconcile an interrupted host without reissuing a cleanup",
      );
      await button("Open migration history").press("Enter");
      await dialog("Outcome unknown").waitFor({ state: "detached" });
      await button("Refresh history").waitFor();
      assert.equal(
        await page.evaluate((key) => sessionStorage.getItem(key), "kimepop.fields." + session),
        null,
      );
      assert.equal(writes, 3);
      assert.deepEqual(errors, []);
    },
  );
