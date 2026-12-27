// One private SQLite service and fresh browser context per runtime.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { randomUUID, randomBytes } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { DatabaseSync } = require("node:sqlite");
const gui = require("../../gui/server");
const { generate } = require("../fixtures/workflow-service.cjs");
const { browserType } = require("./fixture-engine.cjs");

for (const withStatus of [false, true]) for (const runtime of ["node", "go"])
  test(
    runtime + " Records moves one authorized record to trash and restores it" + (withStatus ? " with simple status" : ""),
    {
      timeout: 480000,
      skip: process.env.KP_OPERATIONS_LIVE !== "1" || (runtime === "go" && !process.env.KIMEPOP_GUI_TEST_GO),
    },
    async (t) => {
      // Keep the generated service and its state available through shutdown.
      const cleanup = [];
      const owned = { after: (fn) => cleanup.unshift(fn) };
      t.after(async () => {
        let failure;
        for (const close of cleanup) {
          try {
            await close();
          } catch (error) {
            failure ??= error;
          }
        }
        if (failure) throw failure;
      });
      const { root, run, env, workspace } = await generate(owned, runtime, (m) => {
        delete m.behavior;
        m.statuses = withStatus ? ["draft", "active"] : [];
        m.fields = [{ name: "title", type: "string", required: true, array: false, arg: "" }];
      });
      const saved = process.env;
      process.env = {
        ...env,
        KIMEPOP_ACCOUNT_POLICY: "{}",
        KIMEPOP_GO: saved.KIMEPOP_GO,
        KIMEPOP_GUI_TEST_GO: saved.KIMEPOP_GUI_TEST_GO,
        ...(saved.CFFIXED_USER_HOME && { CFFIXED_USER_HOME: saved.CFFIXED_USER_HOME }),
        GOPROXY: "off",
        GOFLAGS: "-p=1",
      };
      let host, browser, stop, db;
      owned.after(async () => {
        db?.close();
        if (stop) await stop().catch(() => {});
        await workspace.console.close();
        await browser?.close();
        host?.close();
        process.env = saved;
      });
      run("add-iam");
      run("generate");
      host = await gui({ port: "0", chooseFolder: async () => root });
      browser = await browserType.launch();
      const page = await browser.newPage({ viewport: { width: 1440, height: 920 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(25000);
      const origin = "http://127.0.0.1:" + host.address().port;
      const headers = { Origin: origin };
      const send = async (endpoint, data = {}) => {
        const res = await page.request.post(origin + endpoint, { headers, data, timeout: 120000 }).catch(() => {
          throw Error("Fixture request timed out");
        });
        if (!res.ok()) throw Error("Fixture " + (data.action || endpoint) + " HTTP " + res.status());
        return res.json();
      };
      headers["X-Kimepop-Session"] = (await send("/choose")).session;
      const view = (key) =>
        page.goto(origin + "/?view=" + key + "&module=claim#project=" + headers["X-Kimepop-Session"]);
      const button = (name, where = page) => where.getByRole("button", { name, exact: true }).first();
      const dialog = (name) => page.getByRole("dialog", { name, exact: true });
      const errors = [],
        writes = [];
      page.on("pageerror", () => errors.push("script"));
      page.on("request", (r) => {
        if (r.method() !== "POST" || new URL(r.url()).pathname !== "/admin") return;
        const { action, route, body } = r.postDataJSON();
        if (action === "call" && /^(PATCH|DELETE) .*claims\//.test(route)) writes.push(body);
      });
      const capture = async (name, where) => {
        const layout = await where.evaluate((area) => {
          const nodes = [area, ...area.querySelectorAll("button, input, .adm-actions, .domain-checks, footer")];
          const controls = [...area.querySelectorAll("footer")].every((group) => {
            const boxes = [...group.querySelectorAll("button")]
              .map((el) => el.getBoundingClientRect())
              .filter((r) => r.width);
            return boxes.every((a) => boxes.every((b) => Math.abs(a.y - b.y) > 1 || a.height === b.height));
          });
          return (
            controls &&
            nodes.every((n) => n.scrollWidth <= n.clientWidth + 1) &&
            area.getBoundingClientRect().width <= innerWidth + 1
          );
        });
        if (process.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(process.env.KP_EVIDENCE, runtime + (withStatus ? "-state-" : "-") + browserType.name() + "-" + name + ".png"),
          });
        assert.ok(layout, "Dialog and controls fit " + name);
      };
      await view("endpoints");
      await button("Edit endpoints").click();
      if (withStatus) await page.getByText(/Restoring from trash keeps the previous status/).waitFor();
      const option = page.getByRole("checkbox", { name: "Allow moving records to trash", exact: true });
      assert.equal(await option.count(), 1, "Opt-in trash control belongs beside archive and restore");
      await option.check();
      const restoreSetting = page.getByRole("checkbox", { name: "Restore", exact: true });
      await restoreSetting.uncheck();
      await button("Review endpoints").click();
      await page
        .locator("dialog[open]")
        .getByRole("alert")
        .filter({ hasText: /trash requires/i })
        .waitFor();
      assert.ok(await option.isChecked());
      await restoreSetting.check();
      await capture("settings", page.locator("dialog[open]").last());
      await button("Review endpoints").click();
      await page.getByText("Trash · Enabled", { exact: true }).waitFor();
      await button("Apply endpoints").click();
      await button("Review changes").click();
      await button("Apply changes").click({ timeout: 90000 });
      await button("Done").click();
      assert.equal(workspace.read().design.modules.find((m) => m.name === "claim").behavior.softDelete, true);
      if (runtime === "go") {
        run("migrate", "create", "initial");
        run("migrate", "apply");
      } else execFileSync(process.execPath, ["src/db.js", "migrate"], { cwd: root, env, stdio: "pipe" });
      const { revision } = await send("/project");
      const post = (action, extra = {}, endpoint = "/admin") =>
        send(endpoint, { action, revision, confirmed: true, id: randomUUID(), ...extra });
      const actor = { email: "developer@example.test", password: randomBytes(32).toString("hex") };
      assert.equal((await post("seed", actor)).state, "complete");
      await post("start", {}, "/operations");
      stop = () => post("stop", {}, "/operations");
      for (let i = 0; ; i++) {
        const { server } = await post("status", {}, "/operations");
        if (server.status === "Running") break;
        assert.ok(i < 220, "Fixture failed to start");
        await page.waitForTimeout(500);
      }
      assert.equal((await post("login", actor)).status, 200);
      const limited = { email: "reader@example.test", password: randomBytes(32).toString("hex") };
      assert.equal(
        (
          await post("call", {
            route: "POST /api/v1/users",
            body: { ...limited, fullName: "Reader", roles: [], directPermissions: ["claim:read"] },
          })
        ).status,
        201,
      );
      assert.equal(
        (await post("call", { route: "POST /api/v1/claims", body: { title: "First claim" } })).status,
        201,
      );
      db = new DatabaseSync(env.DATABASE_URL, { readOnly: true });
      const current = () =>
        db
          .prepare(
            runtime === "go"
              ? "SELECT data AS data FROM kp_records WHERE module='claim'"
              : "SELECT payload AS data FROM kp_documents WHERE json_extract(payload,'$.title')='First claim'",
          )
          .all()
          .map((x) => JSON.parse(x.data))
          .find((r) => r.title === "First claim");
      const original = current();
      assert.ok(original?.claimId);
      await view("records");
      const row = page.getByRole("row").filter({ hasText: "First claim" }).first();
      await button("View record", row).click();
      const move = button("Move to trash");
      await move.waitFor();
      await move.press("Enter");
      const remove = dialog("Move to trash");
      await remove.waitFor();
      assert.ok((await remove.innerText()).includes(original.claimId));
      const reason = remove.getByLabel("Reason", { exact: true });
      await reason.fill("Superseded");
      await capture("review", remove);
      await page.keyboard.press("Escape");
      await button("Cancel", dialog("Unsaved changes")).click();
      assert.equal(await reason.inputValue(), "Superseded");
      assert.equal(writes.length, 0);
      await page.setViewportSize({ width: 768, height: 820 });
      await page.emulateMedia({ colorScheme: "dark" });
      await capture("dark", remove);
      let attempts = 0;
      await page.route("**/admin", async (route) => {
        const request = route.request().postDataJSON();
        if (request.action === "call" && request.route.endsWith("/archive")) {
          attempts++;
          await route.fetch();
          return route.abort("failed");
        }
        return route.continue();
      });
      await button("Move to trash", remove).click();
      await button("Check status").waitFor();
      await page.reload();
      await button("Check status").click();
      await button("Refresh results").click();
      await page.unroute("**/admin");
      assert.equal(attempts, 1);
      await row.getByText("In trash", { exact: true }).waitFor();
      const stored = current();
      assert.equal(stored.claimId, original.claimId);
      assert.equal(stored.isArchived, true);
      assert.equal(stored.metadata.kimepopTrash, 2);
      assert.deepEqual(writes, [{ version: 1, trashReason: "Superseded" }]);
      assert.equal((await post("login", limited)).status, 200);
      // Login happens through the fixture, outside the current document.
      // Firefox retains the prior view on navigation to the same fragment.
      await page.reload();
      await row.getByText("In trash", { exact: true }).waitFor();
      await button("View record", row).click();
      await page.getByRole("dialog").last().waitFor();
      for (const verb of [
        "Restore from trash",
        "Restore record",
        "Move to trash",
        "Delete permanently",
        "Archive record",
      ])
        assert.equal(await button(verb).count(), 0);
      await page.keyboard.press("Escape");
      assert.equal((await post("login", actor)).status, 200);
      await page.reload();
      await button("View record", row).click();
      await button("Restore from trash").click();
      const restore = dialog("Restore from trash");
      await page.setViewportSize({ width: 320, height: 640 });
      await page.emulateMedia({ forcedColors: "active" });
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "200%";
      });
      const submit = button("Restore from trash", restore);
      await submit.scrollIntoViewIfNeeded();
      await capture("restore", restore);
      await submit.press("Enter");
      await row.getByText(withStatus ? "draft" : "Active", { exact: true }).waitFor();
      const restored = current();
      assert.equal(restored.claimId, original.claimId);
      assert.equal(restored.isArchived, false);
      if (withStatus) assert.equal(restored.status, "draft");
      assert.ok(!restored.metadata?.kimepopTrash);
      assert.deepEqual(writes[1], { version: 2 });
      assert.equal(writes.length, 2);
      assert.deepEqual(errors, []);
    },
  );
