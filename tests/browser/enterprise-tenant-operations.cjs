const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const gui = require("../../gui/server");
const { browserType } = require("./fixture-engine.cjs");
const fixture = require("../fixtures/tenant-operation.cjs");

for (const action of ["export", "import", "provision"])
  test(
    "Enterprise tenant " + action + " binds the reviewed scope and recovers one committed write",
    {
      skip: !process.env.KIMEPOP_GUI_TEST_GO || (action === "provision" && !process.env.KP_PRIVATE_PG_BIN),
      timeout: 160000,
    },
    async (t) => {
      const provision = action === "provision";
      const {
        root,
        original,
        archive,
        publicOnly,
        transfers,
        digest,
        env,
        prepareImport,
        imported,
        verifyCopy,
        prepareProvision,
        verifyProvision,
        provisioned,
      } = await fixture(t, { postgres: provision });
      const restore = action === "import",
        verb = restore ? "Import" : "Export";
      if (provision) await prepareProvision();
      if (restore) prepareImport();
      const changes = provision ? provisioned : restore ? imported : transfers;
      const host = await gui({ port: "0", chooseFolder: async () => root });
      const origin = "http://127.0.0.1:" + host.address().port;
      t.after(() => host.close());
      const privateEnv = { ...env };
      delete privateEnv.KIMEPOP_GUI_TENANT_OPERATIONS;
      delete privateEnv.DATABASE_URL;
      if (original.CFFIXED_USER_HOME) privateEnv.CFFIXED_USER_HOME = original.CFFIXED_USER_HOME;
      const browser = await browserType.launch({ env: privateEnv });
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(12000);
      const button = (name, ctx = page) => ctx.getByRole("button", { name, exact: true }).first();
      const dialog = page.locator("dialog[open]");
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.name));
      await page.goto(origin);
      await button("Open project").click();
      await button("Choose folder…").click();
      await button("Review changes").waitFor();
      const project = new URL(page.url()).hash;
      let writes = 0,
        policyCalls = 0;
      await page.route("**/admin", (route) => {
        if (route.request().postDataJSON().action === "tenantShow") {
          // The operator must not implicitly start project code to export a database.
          policyCalls++;
          return route.fulfill({ status: 422, body: "Open the policy separately." });
        }
        return route.continue();
      });
      await page.route("**/database", async (route) => {
        const data = route.request().postDataJSON();
        if (data.action !== "tenant-operations") return route.continue();
        publicOnly(data);
        if (data.operation !== "commit") return route.continue();
        writes++;
        assert.deepEqual(Object.keys(data).sort(), ["action", "confirmed", "id", "operation"]);
        const response = await route.fetch();
        assert.equal(response.status(), 200);
        publicOnly(await response.text());
        await route.abort();
      });
      await page.goto(origin + "/?view=tenants" + project);
      const review = button(provision ? "Review schema" : "Review " + action);
      await review.waitFor();
      const setup = page.locator("summary").filter({ hasText: "Offline tenant operations" });
      await setup.waitFor({ timeout: 3000 });
      assert.equal(await setup.locator('svg[aria-hidden="true"]').count(), 1);
      await setup.focus();
      await page.keyboard.press("Enter");
      const note = page.getByText(/KIMEPOP_GUI_TENANT_OPERATIONS/);
      await note.waitFor();
      publicOnly(await note.innerText());
      if (original.KP_EVIDENCE && action === "export")
        await page.screenshot({ path: path.join(original.KP_EVIDENCE, "tenant-setup.png") });
      await page.keyboard.press("Space");
      await note.waitFor({ state: "hidden" });
      assert.equal(writes, 0);
      assert.equal(policyCalls, 0);
      await review.focus();
      await page.keyboard.press("Enter");
      const save = button(provision ? "Create schema" : verb + " tenant", dialog);
      await save.waitFor();
      const body = await dialog.innerText();
      const expected = provision
        ? ["kp_active/offline_north", "kp_active/public", "offline_service", "NOLOGIN", "Modules"]
        : ["records.db", "offline.kpt", "Records"];
      for (const word of ["north", "registry", "inventory", "1", ...expected])
        assert.ok(body.includes(word), "Named scope and actual counts must be visible");
      if (restore)
        for (const word of ["restored.db", "empty", digest(archive)])
          assert.ok(body.includes(word), "Empty destination and exact file must be clear");
      publicOnly(body);
      assert.equal(fs.existsSync(archive), restore);
      assert.equal(await changes(), 0);
      const shot = async (name) => {
        if (original.KP_EVIDENCE)
          await page.screenshot({ path: path.join(original.KP_EVIDENCE, action + "-" + name + ".png") });
      };
      const modes = [];
      for (const [width, dark, forced] of [
        [1440, false, false],
        [768, true, false],
        [768, false, true],
        [320, true, false],
      ]) {
        await page.setViewportSize({ width, height: width === 320 ? 620 : forced ? 670 : 870 });
        await page.evaluate(
          (size) => (document.documentElement.style.fontSize = size),
          width === 320 ? "200%" : "",
        );
        await page.emulateMedia({
          colorScheme: dark ? "dark" : "light",
          forcedColors: forced ? "active" : "none",
        });
        assert.ok(
          await dialog.evaluate((el) =>
            [el, el.querySelector(".body"), document.documentElement].every(
              (x) => x.scrollWidth <= x.clientWidth + 1,
            ),
          ),
          "Review fits at " + width,
        );
        await save.focus();
        await save.click({ trial: true });
        assert.ok(await save.evaluate((el) => el === document.activeElement));
        const bodyArea = dialog.getByRole("region", { name: "Review details" });
        await bodyArea.focus();
        await page.keyboard.press("End");
        await dialog.locator(".adm-note").last().scrollIntoViewIfNeeded();
        await save.focus();
        await save.click({ trial: true });
        assert.ok(
          await dialog.evaluate((el) => el.querySelector("header").getBoundingClientRect().top >= 0),
          "Keep the operation and tenant visible at confirmation",
        );
        const metrics = await dialog.evaluate((el) => {
          const style = getComputedStyle(el);
          const box = (node) => node.getBoundingClientRect();
          const header = box(el.querySelector("header"));
          const body = box(el.querySelector(".body"));
          const [cancel, save] = [...el.querySelectorAll("footer button")].map(box);
          return {
            uniform:
              new Set([
                style.borderTopWidth,
                style.borderRightWidth,
                style.borderBottomWidth,
                style.borderLeftWidth,
              ]).size === 1,
            flush: Math.abs(header.left - body.left) <= 1 && Math.abs(header.right - body.right) <= 1,
            matched: Math.abs(cancel.top - save.top) > 1 || cancel.height === save.height,
            reachable:
              body.height > 60 && save.bottom <= innerHeight && save.right <= innerWidth && save.left >= 0,
            reduced: matchMedia("(prefers-reduced-motion: reduce)").matches,
            forced: matchMedia("(forced-colors: active)").matches,
          };
        });
        for (const key of ["uniform", "flush", "matched", "reachable", "reduced"])
          assert.ok(metrics[key], key + " at " + width);
        if (forced) modes.push(metrics.forced ? "forced-colors" : "simulated only");
        await shot(width + (forced ? "-forced" : ""));
      }
      if (action === "export") t.diagnostic("Checked reduced motion and " + modes.join(", "));
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      assert.ok(await review.evaluate((el) => el === document.activeElement));
      assert.equal(writes, 0);
      assert.equal(fs.existsSync(archive), restore);
      assert.equal(await changes(), 0);
      assert.ok(
        await review.evaluate(
          (el) => el.closest("section").scrollWidth <= el.closest("section").clientWidth + 1,
        ),
        "Tenant operation summary reflows at 320 px",
      );
      await page.setViewportSize({ width: 1180, height: 915 });
      await page.evaluate(() => (document.documentElement.style.fontSize = ""));
      await page.emulateMedia({ colorScheme: "light" });
      await review.click();
      await save.click();
      await button("Check status").waitFor();
      await page.reload();
      await button("Check status").click();
      const complete = provision ? "Schema created" : verb + " complete";
      await page.getByText(complete, { exact: true }).waitFor();
      assert.equal(await changes(), 1);
      if (restore) verifyCopy();
      if (provision) await verifyProvision();
      assert.equal(writes, 1);
      assert.equal(policyCalls, 0);
      if (!provision) assert.ok((await page.locator("main").innerText()).includes(digest(archive)));
      await page.getByRole("button", { name: /^Copy [0-9a-f]{8}-/ }).waitFor();
      await shot("receipt");
      await page.reload();
      await page.getByText(complete, { exact: true }).waitFor();
      publicOnly(
        await page.evaluate(() =>
          JSON.stringify([
            JSON.stringify(localStorage),
            JSON.stringify(sessionStorage),
            document.body.innerText,
          ]),
        ),
      );
      assert.equal(await review.count(), 0);
      assert.deepEqual(errors, []);
    },
  );

test(
  "A changed tenant export and a lost request both return to the same project without blind retries",
  {
    skip: !process.env.KIMEPOP_GUI_TEST_GO,
    timeout: 120000,
  },
  async (t) => {
    const { root, original, env, db, archive, transfers } = await fixture(t);
    const host = await gui({ port: "0", chooseFolder: async () => root });
    t.after(() => host.close());
    const origin = "http://127.0.0.1:" + host.address().port;
    const privateEnv = { ...env };
    delete privateEnv.KIMEPOP_GUI_TENANT_OPERATIONS;
    delete privateEnv.DATABASE_URL;
    if (original.CFFIXED_USER_HOME) privateEnv.CFFIXED_USER_HOME = original.CFFIXED_USER_HOME;
    const browser = await browserType.launch({ env: privateEnv });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 820, height: 720 } });
    page.setDefaultTimeout(12000);
    const button = (name) => page.getByRole("button", { name, exact: true }).first();
    await page.goto(origin);
    await button("Open project").click();
    await button("Choose folder…").click();
    await button("Review changes").waitFor();
    const url = origin + "/?view=tenants" + new URL(page.url()).hash;
    let sends = 0;
    await page.route("**/database", async (route) => {
      const data = route.request().postDataJSON();
      if (data.action === "tenant-operations" && data.operation === "commit" && ++sends === 2)
        return route.abort();
      return route.continue();
    });
    await page.goto(url);
    await button("Review export").click();
    await button("Export tenant").waitFor();
    db((conn) =>
      conn
        .prepare("UPDATE kp_records SET data=? WHERE id='t1'")
        .run(JSON.stringify({ ticketId: "t1", version: 1, name: "changed" })),
    );
    await button("Export tenant").click();
    const focused = async (label) => {
      await button(label).waitFor();
      assert.ok(
        await button(label).evaluate((element) => element === document.activeElement),
        "Keep focus on " + label + " after a review replaces its panel",
      );
    };
    await focused("Check status");
    await page.keyboard.press("Enter");
    await focused("Review again");
    await page.keyboard.press("Enter");
    await button("Review export").waitFor({ timeout: 5000 });
    await focused("Review export");
    assert.equal(sends, 1);
    assert.equal(transfers(), 0);
    await button("Review export").click();
    await button("Export tenant").click();
    await button("Check status").click();
    await button("Withdraw request").click();
    await page.locator("dialog[open]").getByRole("button", { name: "Withdraw request", exact: true }).click();
    await button("Review again").click();
    await button("Review export").waitFor({ timeout: 5000 });
    assert.equal(sends, 2);
    assert.equal(transfers(), 0);
    assert.ok(!fs.existsSync(archive));
    await button("Review export").click();
    await button("Export tenant").click();
    await page.getByText("Export complete", { exact: true }).waitFor();
    assert.ok(
      await page
        .getByRole("heading", { name: "Tenant export", exact: true })
        .evaluate((element) => element === document.activeElement),
      "Return to the tenant receipt",
    );
    assert.equal(sends, 3);
    assert.equal(transfers(), 1);
  },
);
