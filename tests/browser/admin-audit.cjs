// Reuse a local generated service for independent administration journeys.
// Only the delay and the stale version in the receipt are simulated.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const { service } = require("../fixtures/workflow-service.cjs");
const setup = require("../fixtures/admin-app.cjs");

for (const runtime of ["go", "node"])
  test(runtime + " administration preserves identity, file context and draft feedback", async (t) => {
    const { root, env, design, server, request } = await service(t, runtime, (m) => {
      setup(m);
      m.behavior.files = true;
    });
    const base = server.origin();
    const dir = path.join(root, "admin");
    const source = path.join(root, "design.json");
    fs.writeFileSync(source, JSON.stringify(design));
    await require("../../commands/adminApp").generateAdmin(source, dir);
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const token = require("jsonwebtoken").sign(
      { userId: "maker", permissions: ["claim:*"] },
      env.JWT_SECRET,
      { expiresIn: "4m" },
    );
    const {
      data: { claimId: id },
    } = await request("maker", "POST", "", { title: "Sample", quantity: 20 });
    const api = base + "/api/v1/claims/" + id;
    const active = (el) => el === document.activeElement;
    const shot = async (page, state) => {
      if (process.env.KP_EVIDENCE)
        await page.screenshot({
          path: path.join(process.env.KP_EVIDENCE, "admin-" + runtime + "-" + state + ".png"),
        });
    };
    async function visit(sub, width = 1280) {
      const page = await browser.newPage({
        viewport: { width, height: 720 },
        colorScheme: runtime === "node" ? "dark" : "light",
      });
      page.setDefaultTimeout(4200);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.name));
      sub.after(async () => {
        await page.close();
        assert.deepEqual(errors, []);
      });
      await page.route(base + "/admin/*", (route) =>
        route.fulfill({ path: path.join(dir, path.basename(new URL(route.request().url()).pathname)) }),
      );
      await page.goto(base + "/admin/index.html");
      await page.locator("#access input").fill(token);
      await page.locator("#access button").click();
      const button = (name) => page.getByRole("button", { name, exact: true });
      await button("Open " + id).waitFor();
      return { page, button };
    }

    await t.test("choosing a query field retains keyboard focus", async (sub) => {
      const { page, button } = await visit(sub);
      await button("Add condition").click();
      const trigger = page.getByRole("button", { name: /^Field / });
      await trigger.press("Enter");
      await page.getByRole("option", { name: "Quantity" }).press("Enter");
      assert.equal(await trigger.innerText(), "Quantity");
      assert.ok(await trigger.evaluate(active));
    });

    await t.test("changing the query cancels a pending detail view", async (sub) => {
      const { page, button } = await visit(sub);
      await button("Add condition").click();
      await page.locator(".query-line input").fill("Other");
      let release;
      const delayed = new Promise((resolve) => (release = resolve));
      await page.route(
        api,
        async (route) => {
          const response = await route.fetch();
          await delayed;
          await route.fulfill({ response });
        },
        { times: 1 },
      );
      const start = page.waitForRequest(api);
      await button("Open " + id).click();
      await start;
      await button("Apply query").click();
      await page.getByText("No matching records on this page.").waitFor();
      const completed = page.waitForResponse(api);
      release();
      await (await completed).finished();
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
      );
      await shot(page, "filtered");
      assert.equal(await page.locator("#editor").isVisible(), false);
      assert.doesNotMatch(await page.locator("#status").innerText(), /Opening/);
      await button("Clear query").click();
      await button("Open " + id).press("Enter");
      await button("Close").press("Enter");
      assert.ok(await button("Open " + id).evaluate(active));
    });

    await t.test("equal actions and a counted answer stay connected to field feedback", async (sub) => {
      const { page, button } = await visit(sub, 785);
      await button("Design form").click();
      const row = page.locator(".layout-row").filter({ hasText: "Label for evidence" });
      await row.getByRole("button", { name: /^Component/ }).click();
      await page.getByRole("option", { name: "Counted paragraph" }).click();
      await button("Apply layout").click();
      await button("Add record").click();
      const answer = page.locator("#editor textarea");
      await answer.fill("Sample answer");
      await shot(page, "counter");
      const widths = await page
        .locator("#editor footer button:visible")
        .evaluateAll((list) => list.map((b) => b.offsetWidth));
      assert.ok(Math.max(...widths) - Math.min(...widths) <= 1, "peer actions have equal width");
      assert.equal(
        await answer.evaluate(
          (el) => document.getElementById(el.getAttribute("aria-describedby"))?.textContent,
        ),
        "13 characters",
      );
      await button("Save").click();
      assert.ok(await page.getByLabel("Title (required)").evaluate(active));
      assert.equal(await answer.inputValue(), "Sample answer");
      await page.getByLabel("Title (required)").fill("Draft");
    });

    await t.test("picker options survive a brief focus move to the dialog", async (sub) => {
      const { page, button } = await visit(sub);
      await button("Add record").click();
      const trigger = page.locator("#editor .picker > button");
      await trigger.press("Enter");
      await page.locator("#editor").evaluate((dialog) => {
        dialog.tabIndex = -1;
        dialog.focus();
      });
      assert.ok(await page.locator("#editor").evaluate(active));
      assert.ok(await page.getByRole("listbox").isVisible());
      await page.getByRole("option", { name: "Yes", exact: true }).click();
      assert.equal(await trigger.innerText(), "Yes");
      assert.ok(await trigger.evaluate(active));
    });

    await t.test("batch validation identifies the field and a correction clears its error", async (sub) => {
      const { page, button } = await visit(sub, 320);
      await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
      await page.getByLabel("Select this page").check();
      await button("Edit selected").click();
      await button("Review changes").click();
      const input = page.locator("#batch .fields input");
      await shot(page, "batch");
      assert.ok(await input.evaluate(active));
      assert.equal(await input.getAttribute("aria-invalid"), "true");
      assert.ok(
        await input.evaluate(
          (el) => document.getElementById(el.getAttribute("aria-describedby"))?.textContent,
        ),
      );
      await input.fill("Corrected");
      assert.equal(await input.getAttribute("aria-invalid"), null);
      assert.ok(await page.locator("#batch [role=alert]").isHidden());
      await button("Review changes").click();
      await button("Back").click();
      assert.equal(await input.inputValue(), "Corrected");
    });

    await t.test("closing after upload returns to Files with the new record version", async (sub) => {
      const { page, button } = await visit(sub, 790);
      const files = button("Files " + id);
      await files.press("Enter");
      const input = page.locator("#attachments input");
      await input.setInputFiles({
        name: "local.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("Audit sample"),
      });
      await button("Upload").click();
      await button("Download local.txt").waitFor();
      await shot(page, "files");
      const info = await page.locator("#attachments").innerText();
      const guide = await input.evaluate((el) =>
        el
          .getAttribute("aria-describedby")
          .split(" ")
          .map((id) => document.getElementById(id)?.textContent)
          .join(" "),
      );
      const [{ fileId }] = (await request("maker", "GET", "/" + id + "/files")).data;
      await button("Close").click();
      await page.getByText("Files updated.", { exact: true }).waitFor();
      assert.ok(await files.evaluate(active), "focus returns to the original Files action");
      assert.match(info, /Version 2/);
      assert.ok(!info.includes(fileId));
      assert.match(guide, /8 MiB/);
    });

    await t.test("a stale save receipt cannot confirm an edit or enable another submission", async (sub) => {
      const { page, button } = await visit(sub);
      const version = (await request("maker", "GET", "/" + id)).data.version;
      await page.getByLabel("Select this page").check();
      assert.ok(await button("Edit selected").isEnabled());
      await button("Open " + id).click();
      const title = page.getByLabel("Title (required)");
      await title.fill("Reconcile first");
      let writes = 0;
      await page.route(api, async (route) => {
        if (route.request().method() !== "PATCH") return route.continue();
        writes++;
        const response = await route.fetch();
        const json = await response.json();
        assert.equal(json.data.version, version + 1);
        json.data.version = version;
        await route.fulfill({ json });
      });
      await button("Save").click();
      await page.locator("#editor [role=alert]:visible, #status:has-text('Saved ')").first().waitFor();
      await shot(page, "receipt");
      assert.ok(await page.locator("#editor").isVisible());
      assert.match(await page.locator("#editor [role=alert]").innerText(), /unknown/);
      assert.equal(await page.locator("#changes").innerText(), "Awaiting verification");
      assert.equal(await title.inputValue(), "Reconcile first");
      assert.ok(await button("Save").isDisabled());
      page.once("dialog", (d) => d.accept());
      await button("Close").click();
      await page.locator("#pending").waitFor();
      await shot(page, "blocked");
      assert.ok(await page.locator("#selection").isHidden());
      assert.equal(await page.locator("#results [data-select]:visible").count(), 0);
      assert.equal(writes, 1);
      assert.equal((await request("maker", "GET", "/" + id)).data.version, version + 1);
    });
  });
