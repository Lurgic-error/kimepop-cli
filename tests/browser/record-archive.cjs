const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { browserType } = require("./fixture-engine.cjs");
const holdDirectory = require("./fixture-held-list.cjs");
const { signAccessToken } = require("../../templates/core/iam/tokens");
const gui = require("../../gui/server");

for (const runtime of ["go", "node"])
  test(
    runtime + " bulk archive previews stale records, protects the reason and reconciles one receipt per ID",
    { timeout: 160000 },
    async (t) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-archive-"));
      const root = path.join(dir, "inventory");
      const db = path.join(dir, "fixture.db");
      const secret = randomBytes(36).toString("hex");
      Object.assign(process.env, {
        KIMEPOP_GUI_HOME: path.join(dir, "state"),
        AUTH_MODE: "jwt",
        JWT_SECRET: secret,
        NODE_ENV: "test",
        LOG_LEVEL: "silent",
        DATABASE_URL: db,
        DB_DRIVER: "sqlite",
      });
      const node = runtime === "node";
      const cli = (cwd, ...args) =>
        execFileSync(
          node ? process.execPath : process.env.KIMEPOP_GO || "kimepop-go",
          node ? [require.resolve("../../bin/cli"), ...args] : args,
          { cwd, stdio: "pipe" },
        );
      t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
      cli(dir, "new", "inventory", "--db", "sqlite");
      cli(root, "m", "product", "-f", "name:string!,cost:integer");
      if (node) execFileSync(process.execPath, ["src/db.js", "migrate"], { cwd: root, stdio: "pipe" });
      else {
        cli(root, "migrate", "create", "baseline");
        cli(root, "migrate", "apply");
      }
      const server = await gui({ port: "0", chooseFolder: async () => root });
      const browser = await browserType.launch();
      const page = await browser.newPage({ viewport: { width: 1440, height: 920 } });
      const errors = [];
      page.on("pageerror", (err) => errors.push(err.message));
      page.setDefaultTimeout(8000);
      const btn = (name) => page.getByRole("button", { name, exact: true }).first();
      const click = (name) => btn(name).click();
      const box = (record) => page.getByRole("checkbox", { name: "Select record " + record.productId });
      const select = async (rows) => {
        for (const r of rows) await box(r).check({ force: true });
      };
      const dialog = (name) => page.getByRole("dialog", { name, exact: true });
      const reason = dialog("Archive selected records").getByLabel("Reason", { exact: true });
      const post = (data, url = "/admin") =>
        page.evaluate(
          async ({ data, url }) => {
            const headers = {
              "Content-Type": "application/json",
              "X-Kimepop-Session": new URLSearchParams(location.hash.slice(1)).get("project"),
            };
            const { revision } = await (
              await fetch("/project", { method: "POST", headers, body: "{}" })
            ).json();
            const r = await fetch(url, {
              method: "POST",
              headers,
              body: JSON.stringify({ revision, id: crypto.randomUUID(), confirmed: true, ...data }),
            });
            if (!r.ok) throw Error("Console HTTP " + r.status);
            return r.json();
          },
          { data, url },
        );
      const ops = (action) => post({ action }, "/operations");
      t.after(async () => {
        await ops("stop").catch(() => {});
        await browser.close();
        server.close();
      });
      const sign = async (permissions) =>
        post({
          action: "bearer",
          token: signAccessToken({ userId: "archive-operator", permissions }, { secret }),
        });
      const call = async (route, body, params = {}) => {
        const result = await post({ action: "call", route, params, body });
        assert.ok(result.status >= 200 && result.status < 300, route + " " + result.status);
        return result.body.data;
      };
      const update = (r) =>
        call(
          "PATCH /api/v1/products/{productId}",
          { version: r.version, cost: r.cost + 1 },
          { productId: r.productId },
        );
      const permissions = ["product:create", "product:read", "product:update", "product:archive"];
      await page.goto("http://127.0.0.1:" + server.address().port + "/");
      await click("Open project");
      await click("Choose folder…");
      await btn("Review changes").waitFor();
      await ops("start");
      for (let i = 0; i < 120; i++) {
        if ((await ops("status")).server.status === "Running") break;
        if (i === 119) throw Error("Could not start generated service");
        await page.waitForTimeout(500);
      }
      await sign(permissions);
      const rows = [];
      for (const [name, cost] of [
        ["Bolt", 10],
        ["Washer", 2],
        ["Pump", 3],
        ["Hinge", 5],
      ])
        rows.push(await call("POST /api/v1/products", { name, cost }));
      const [a, b, c, d] = rows;
      await click("Console");
      await page.locator('[data-view="records"]').first().click();
      await select([a, b]);
      const sorted = () =>
        page
          .locator("tbody tr")
          .evaluateAll((rows) => rows.map((r) => r.querySelector('[data-label="cost"]').textContent));
      await click("cost");
      assert.deepEqual(await sorted(), ["2", "3", "5", "10"]);
      await page.getByRole("columnheader", { name: /cost/ }).getByRole("button").click();
      assert.deepEqual(await sorted(), ["10", "5", "3", "2"]);
      assert.equal(await box(a).isChecked(), true);
      assert.equal(await box(b).isChecked(), true);
      const filter = page.getByLabel("Search Records");
      await filter.fill("Bolt");
      assert.equal(await btn("Archive selected").isVisible(), false);
      await page.getByText("Selection cleared after filtering.").waitFor();
      await filter.fill("");
      await select([a, b, c]);
      await click("Archive selected");
      await reason.fill("Initial draft");
      for (const option of ["Escape", "Cancel", "Close", "Back"]) {
        if (option === "Escape") await page.keyboard.press("Escape");
        else if (option === "Back") await page.goBack();
        else
          await dialog("Archive selected records").getByRole("button", { name: option, exact: true }).click();
        await dialog("Unsaved changes").getByRole("button", { name: "Cancel" }).click();
        assert.equal(await reason.inputValue(), "Initial draft");
      }
      await update(a);
      await click("Review archive");
      const review = dialog("Review 3 records");
      await review.waitFor();
      const text = await review.innerText();
      for (const r of [a, b, c]) assert.ok(text.includes(r.productId));
      assert.match(text, /2 eligible/);
      assert.match(text, /1 excluded/);
      assert.match(text, /Version changed/);
      await review.getByRole("button", { name: "Cancel" }).click();
      assert.ok((await dialog("Archive selected records").innerText()).includes(a.productId));
      await reason.fill("Final reconciliation");
      await click("Review archive");
      await btn("Archive 2 records").waitFor();
      await update(b);
      await click("Archive 2 records");
      const results = dialog("Archive results");
      await results.waitFor();
      assert.match(await results.innerText(), /1 archived/);
      assert.match(await results.innerText(), /2 skipped/);
      for (const r of [a, b])
        assert.match(
          await results.getByRole("listitem").filter({ hasText: r.productId }).innerText(),
          /Version changed/,
        );
      assert.match(
        await results.getByRole("listitem").filter({ hasText: c.productId }).innerText(),
        /Archived/,
      );
      for (const [width, scale, theme] of [
        [320, 200, "dark"],
        [768, 100, "light"],
        [1440, 100, "light"],
      ]) {
        await page.setViewportSize({ width, height: 920 });
        await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
        await page.evaluate((v) => (document.documentElement.style.fontSize = v + "%"), scale);
        assert.ok(await results.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
        if (process.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(process.env.KP_EVIDENCE, runtime + "-archive-" + width + ".png"),
          });
      }
      await click("Done");
      await click("Last archive results");
      for (const r of [a, b, c]) assert.ok((await results.innerText()).includes(r.productId));
      await click("Done");
      await box(d).waitFor();
      assert.equal(await box(c).count(), 0);
      // Switching sessions between preview and confirmation must invalidate the draft.
      await select([d]);
      await click("Archive selected");
      await reason.fill("Stale credentials");
      await click("Review archive");
      await btn("Archive 1 record").waitFor();
      await sign(permissions);
      await click("Archive 1 record");
      assert.match(await results.innerText(), /1 skipped/);
      await click("Done");
      await btn("Last archive results").waitFor({ state: "detached" });
      await box(d).waitFor();
      assert.equal(await btn("Last archive results").count(), 0);
      // A denied call reaches the live service and cannot become a success.
      await sign(["product:read"]);
      await page.reload();
      await select([d]);
      await click("Archive selected");
      await reason.fill("Should be denied");
      await click("Review archive");
      await click("Archive 1 record");
      assert.match(await results.innerText(), /1 failed/);
      assert.match(await results.innerText(), /403/);
      // Closing results triggers a list read. An out-of-band token change must
      // still be refused, and the visible control should wait for that read.
      const disconnects = [];
      page.on("response", (response) => {
        if (response.url().endsWith("/admin") && response.request().postDataJSON()?.action === "disconnect")
          disconnects.push(response.status());
      });
      await holdDirectory(
        page,
        (await ops("status")).server.origin,
        async (release) => {
          await assert.rejects(sign(permissions), /Console HTTP 409/);
          const disconnect = btn("Disconnect token");
          await disconnect.click();
          assert.ok(await disconnect.isDisabled(), "Keep one disconnect pending during refresh");
          release();
          await btn("Use token").waitFor();
          assert.deepEqual(disconnects, [200]);
        },
        () => click("Done"),
      );
      // A dropped acknowledgement blocks all subsequent submissions until reconciled.
      await sign(permissions);
      await page.reload();
      let attempts = 0;
      await page.route("**/admin", async (route) => {
        const body = route.request().postDataJSON();
        if (body.action === "call" && body.route === "PATCH /api/v1/products/{productId}/archive") {
          attempts++;
          await route.fetch();
          return route.abort("failed");
        }
        return route.continue();
      });
      await select([d, b]);
      await click("Archive selected");
      await reason.fill("Lost response");
      await click("Review archive");
      await click("Archive 2 records");
      assert.match(await results.innerText(), /1 unknown/);
      assert.match(await results.innerText(), /1 skipped/);
      await click("Done");
      await btn("Check status").waitFor();
      await page.reload();
      await select([b]);
      assert.equal(await btn("Archive selected").isDisabled(), true);
      await click("Check status");
      await btn("Refresh results").waitFor();
      await click("Last archive results");
      assert.match(await results.innerText(), /1 archived/);
      assert.match(await results.innerText(), /1 skipped/);
      assert.doesNotMatch(await results.innerText(), /1 unknown/);
      assert.equal(attempts, 1);
      assert.equal(
        await page.evaluate(() => JSON.stringify(sessionStorage).includes("Lost response")),
        false,
      );
      const source = new (require("node:sqlite").DatabaseSync)(db, { readOnly: true });
      let events;
      if (node) {
        // The durable Node journal intentionally contains metadata only.
        // Check the final reason at its source and correlate by immutable ID.
        const docs = source
          .prepare("SELECT payload FROM kp_documents ORDER BY rowid")
          .all()
          .map((r) => JSON.parse(r.payload));
        const products = docs.filter((doc) => doc.productId);
        assert.equal(products.length, 4);
        assert.deepEqual(
          products
            .filter((doc) => doc.isArchived)
            .map((doc) => doc.productId)
            .sort(),
          [c.productId, d.productId].sort(),
        );
        const journal = docs.filter((e) => e.action === "PRODUCT_ARCHIVED");
        assert.doesNotMatch(JSON.stringify(journal), /Final reconciliation|Lost response|Initial draft/);
        events = journal.map((e) => {
          assert.equal(e.reason, null);
          assert.equal(e.previousValue, null);
          assert.equal(e.newValue, null);
          const record = products.find((row) => row.productId === e.entityId);
          assert.ok(record?.isArchived);
          return { id: e.entityId, reason: record.archiveReason };
        });
      } else {
        events = source
          .prepare("SELECT id,event FROM kp_audit WHERE module='product' ORDER BY rowid")
          .all()
          .map((r) => JSON.parse(r.event))
          .filter((e) => e.eventName === "PRODUCT_ARCHIVED");
      }
      source.close();
      assert.deepEqual(
        events.map((e) => [e.id, e.reason]),
        [
          [c.productId, "Final reconciliation"],
          [d.productId, "Lost response"],
        ],
      );
      assert.deepEqual(errors, []);
    },
  );
