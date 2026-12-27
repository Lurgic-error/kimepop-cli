const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const { service } = require("../fixtures/workflow-service.cjs");
for (const runtime of ["go", "node"])
  test(
    runtime + " visual query spans authorized pages without silently showing an incomplete result",
    async (t) => {
      const { root, design, env, server, request } = await service(t, runtime, (m) => {
        m.behavior = { recordScope: "creator" };
        m.statuses = [];
        m.fields = [m.fields[0]];
      });
      const base = server.origin(),
        dir = path.join(root, "client"),
        spec = path.join(root, "design.json");
      fs.writeFileSync(spec, JSON.stringify(design));
      await require("../../commands/adminApp").generateAdmin(spec, dir);
      const browser = await browserType.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width: 1440, height: 850 } });
      page.setDefaultTimeout(5500);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.name));
      await page.route(base + "/client/*", (route) =>
        route.fulfill({ path: path.join(dir, path.basename(new URL(route.request().url()).pathname)) }),
      );
      const ids = new Map();
      for (let i = 1; i <= 27; i++) {
        const result = await request("maker", "POST", "", { quantity: i });
        assert.equal(result.code, 201);
        ids.set(result.data.claimId, i);
      }
      assert.equal((await request("peer", "POST", "", { quantity: 99 })).code, 201);
      const signIn = async () => {
        await page.goto(base + "/client/index.html");
        const token = require("jsonwebtoken").sign(
          { userId: "maker", permissions: ["claim:*"] },
          env.JWT_SECRET,
          { expiresIn: "3m" },
        );
        await page.locator("#access input").fill(token);
        await page.locator("#access button").click();
        await page.locator("#results tbody tr").first().waitFor();
      };
      await signIn();
      const button = (name) => page.getByRole("button", { name, exact: true });
      const scope = button("All pages");
      const keys = () =>
        page.locator("#results [data-record]").evaluateAll((els) => els.map((e) => e.dataset.record));
      const first = await keys();
      assert.equal(first.length, 25);
      const evidence = async (width, text, label) => {
        await page.setViewportSize({ width, height: 660 });
        await page.emulateMedia({ colorScheme: width === 768 ? "dark" : "light" });
        await page.evaluate((text) => (document.documentElement.style.fontSize = text + "%"), text);
        await page.locator("#scope").scrollIntoViewIfNeeded();
        assert.ok(
          await page.evaluate(
            () =>
              document.documentElement.scrollWidth <= innerWidth + 1 &&
              [...document.querySelectorAll("#scope button")].every(
                (el) => el.scrollWidth <= el.clientWidth + 1,
              ),
          ),
        );
        await page.locator(width <= 480 ? "#scope .picker > button" : "#scope .query-match").waitFor();
        const pills = page.locator(".query-match:visible");
        assert.equal(await pills.count(), width <= 480 ? 0 : 2);
        if (width > 480)
          assert.ok(
            await pills.evaluateAll((groups) =>
              groups.every((group) => {
                const r = group.getBoundingClientRect(),
                  b = group.querySelector('[aria-pressed="true"]').getBoundingClientRect();
                return Math.min(b.top - r.top, r.bottom - b.bottom, b.left - r.left, r.right - b.right) >= 3;
              }),
            ),
            "leave an inset around every active choice",
          );
        if (process.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(
              process.env.KP_EVIDENCE,
              runtime + "-" + label + "-" + width + "-" + text + ".png",
            ),
          });
      };
      if (!(await scope.count()) && process.env.KP_EVIDENCE)
        await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, runtime + "-before.png") });
      assert.equal(await scope.count(), 1, "need a register-wide query control");
      await button("Add condition").click();
      const value = page.getByLabel("Value", { exact: true });
      await value.fill(String(ids.get([...ids.keys()].find((id) => !first.includes(id)))));
      await button("Apply query").click();
      assert.equal((await keys()).length, 0);
      await value.fill("99");
      await scope.press("Enter");
      await page.locator("#results [data-record]").waitFor();
      assert.equal(await scope.getAttribute("aria-pressed"), "true");
      assert.equal(await value.inputValue(), "99");
      const target = (await keys())[0];
      assert.ok(!first.includes(target));
      const open = page.locator('[data-record="' + target + '"]');
      await open.press("Enter");
      await page.locator("#editor[open]").waitFor();
      await button("Close").click();
      assert.ok(await open.evaluate((el) => el === document.activeElement));
      assert.equal(await value.inputValue(), "99");
      assert.deepEqual(await keys(), [target]);
      await button("Apply query").click();
      assert.equal((await keys()).length, 0);
      await button("Clear query").click();
      assert.deepEqual(new Set(await keys()), new Set(ids.keys()));
      assert.equal(await page.locator("#selection").isVisible(), false);
      await page.getByRole("button", { name: /^Total/ }).click();
      await page.getByRole("option", { name: "Quantity", exact: true }).click();
      await button("Apply query").click();
      assert.match(await page.locator("#query [role=status]").innerText(), /378/);
      for (const [w, s] of [
        [1440, 100],
        [768, 100],
        [481, 100],
        [480, 100],
        [390, 100],
        [320, 200],
      ])
        await evidence(w, s, "all");
      const compact = page.getByRole("button", { name: /^Query scope/ });
      assert.equal(await compact.innerText(), "All pages");
      await compact.click();
      const options = page.getByRole("listbox", { name: "Query scope" });
      const list = await options.boundingBox(),
        control = await compact.boundingBox();
      assert.ok(
        Math.abs(list.x - control.x) < 1 &&
          Math.abs(list.width - control.width) < 1 &&
          list.y >= 0 &&
          list.y + list.height <= 660,
      );
      assert.equal(await options.getByRole("option", { selected: true }).innerText(), "All pages");
      if (process.env.KP_EVIDENCE)
        await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, runtime + "-scope-open.png") });
      await page.keyboard.press("Home");
      await page.keyboard.press("Escape");
      assert.ok(await compact.evaluate((el) => el === document.activeElement));
      assert.equal(await compact.innerText(), "All pages");
      await compact.press("Enter");
      await page.keyboard.press("Home");
      await page.keyboard.press("Enter");
      assert.equal(await compact.innerText(), "This page");
      await page.setViewportSize({ width: 1280, height: 750 });
      await page.evaluate(() => (document.documentElement.style.fontSize = "100%"));
      await button("This page").waitFor();
      assert.equal(await button("This page").getAttribute("aria-pressed"), "true");
      await page.locator("#results [data-record]").first().waitFor();
      assert.deepEqual(await keys(), first);
      await page.getByLabel("Select this page").check();
      const url = base + "/api/v1/claims?page=2&limit=25";
      await page.route(
        url,
        async (route) => {
          const response = await route.fetch();
          const body = await response.json();
          body.data[0].claimId = first[0];
          await route.fulfill({ response, json: body });
        },
        { times: 1 },
      );
      await scope.click();
      await page
        .locator("#status")
        .filter({ hasText: /incomplete/i })
        .waitFor();
      assert.equal((await keys()).length, 0);
      assert.ok(!(await page.locator("#selection").isVisible()));
      assert.match(await page.locator("#status").innerText(), /Selection cleared/);
      await button("Reload").click();
      await page.locator("#results [data-record]").first().waitFor();
      assert.deepEqual(new Set(await keys()), new Set(ids.keys()));
      await page.route(
        base + "/api/v1/claims?page=1&limit=25",
        async (route) => {
          const response = await route.fetch(),
            body = await response.json();
          body.meta.total = 501;
          body.meta.pages = 21;
          await route.fulfill({ response, json: body });
        },
        { times: 1 },
      );
      await button("Reload").click();
      await page.locator("#status").filter({ hasText: /500/ }).waitFor();
      assert.equal((await keys()).length, 0);
      await button("This page").click();
      await page.locator("#results [data-record]").first().waitFor();
      assert.deepEqual(await keys(), first);
      await page.route(url, (route) => route.fulfill({ status: 403, json: {} }), { times: 1 });
      await scope.click();
      await page
        .locator("#status")
        .filter({ hasText: /permission/ })
        .waitFor();
      assert.equal((await keys()).length, 0);
      assert.ok(!(await page.locator("#query").isVisible()));
      await button("This page").click();
      await page.locator("#results [data-record]").first().waitFor();
      let release, loading;
      const blocked = new Promise((resolve) => (release = resolve));
      const started = new Promise((resolve) => (loading = resolve));
      await page.route(
        url,
        async (route) => {
          const response = await route.fetch();
          loading();
          await blocked;
          await route.fulfill({ response });
        },
        { times: 1 },
      );
      await scope.click();
      await started;
      await button("This page").click();
      await page.locator("#results [data-record]").first().waitFor();
      const late = page.waitForResponse(url);
      release();
      await late;
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
      );
      assert.deepEqual(await keys(), first);
      assert.equal(await button("This page").getAttribute("aria-pressed"), "true");
      assert.deepEqual(errors, []);
    },
  );
