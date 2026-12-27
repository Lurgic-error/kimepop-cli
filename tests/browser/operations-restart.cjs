// Exercise the actual browser confirmation, managed processes and private SQLite project.
const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const jwt = require("jsonwebtoken");
const { browserType } = require("./fixture-engine.cjs");
const { testEnvironment } = require("../../scripts/verify-gui.cjs");

for (const runtime of ["node", "go"])
  test(
    runtime + " browser restarts the managed server once and preserves protected records",
    { skip: process.env.KP_OPERATIONS_LIVE !== "1", timeout: 240000 },
    async (t) => {
      const previous = process.env;
      const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-restart-")));
      const root = path.join(tmp, "demo");
      const signing = randomBytes(32).toString("hex");
      const environment = testEnvironment(previous, tmp);
      process.env = {
        ...environment,
        KIMEPOP_GO: previous.KIMEPOP_GO,
        KIMEPOP_GUI_TEST_GO: previous.KIMEPOP_GUI_TEST_GO || previous.KIMEPOP_GO,
        NODE_ENV: "test",
        APP_ENV: "development",
        AUTH_MODE: "jwt",
        JWT_SECRET: signing,
        LOG_LEVEL: "silent",
        DB_DRIVER: "sqlite",
        DATABASE_URL: path.join(tmp, "fixture.db"),
      };
      const go = runtime === "go";
      const cli = go ? [process.env.KIMEPOP_GO] : [process.execPath, require.resolve("../../bin/cli")];
      const run = (cwd, ...args) => execFileSync(cli[0], [...cli.slice(1), ...args], { cwd, stdio: "pipe" });
      let gui, browser;
      t.after(async () => {
        await browser?.close();
        gui?.close();
        process.env = previous;
        fs.rmSync(tmp, { recursive: true, force: true });
      });
      run(tmp, "new", "demo", "--db", "sqlite");
      run(root, "m", "ticket", "-f", "name:string!");
      if (go) {
        run(root, "migrate", "create", "initial");
        run(root, "migrate", "apply");
      } else execFileSync(process.execPath, ["src/db.js", "migrate"], { cwd: root, stdio: "pipe" });

      gui = await require("../../gui/server")({ port: "0", chooseFolder: async () => root });
      // Preserve the runner's isolated macOS browser home without passing the signing key.
      if (previous.CFFIXED_USER_HOME) environment.CFFIXED_USER_HOME = previous.CFFIXED_USER_HOME;
      browser = await browserType.launch({ env: environment });
      const page = await browser.newPage({ viewport: { width: 1440, height: 940 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(12000);
      const errors = [];
      const writes = [];
      page.on("pageerror", (error) => errors.push(error.name));
      page.on("request", (request) => {
        if (request.method() !== "POST" || !request.url().endsWith("/operations")) return;
        const data = request.postDataJSON();
        if (data.action === "restart") writes.push(data.confirmed);
      });
      const button = (name, scope = page) => scope.getByRole("button", { name, exact: true }).first();
      const dialog = page.locator("dialog[open]");
      const confirm = (name) => button(name, dialog).click();
      const row = (name) => page.locator(".ops-table tbody tr").filter({ has: button(name) });
      const passed = (name) => row(name).getByText("Passed", { exact: true }).waitFor({ timeout: 90000 });
      const address = page.locator(".ops-item").filter({ hasText: "Local address" }).locator("code");
      const readiness = page.locator(".ops-item").filter({ has: button("Check health") });
      const checkReadiness = async (expected) => {
        assert.equal(await readiness.locator(".ops-badge").textContent({ timeout: 3000 }), expected);
        assert.match(await readiness.innerText(), /Checked /);
      };
      const capture = async (suffix) => {
        if (process.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(process.env.KP_EVIDENCE, "ops-restart-" + runtime + suffix + ".png"),
          });
      };
      const base = "http://127.0.0.1:" + gui.address().port;
      await page.goto(base);
      await button("Open project").click();
      await button("Choose folder…").click();
      await button("Review changes").waitFor();
      await page.goto(base + "/?view=server" + new URL(page.url()).hash);
      await button("Start server").click();
      await confirm("Start server");
      await passed("Start server");
      await checkReadiness("Passed");
      const before = await address.innerText();
      assert.match(before, /^http:\/\/127\.0\.0\.1:\d+$/);
      const docs = page.getByRole("link", { name: "Swagger UI", exact: true });
      assert.equal(await docs.count(), 1, "running projects link to their own Swagger instance");
      assert.equal(await docs.getAttribute("href"), before + "/docs");
      const [popup] = await Promise.all([page.waitForEvent("popup"), docs.press("Enter")]);
      popup.setDefaultTimeout(12000);
      await popup.locator(".swagger-ui .opblock-get").first().waitFor();
      assert.equal(new URL(popup.url()).origin, before);
      assert.equal(await popup.evaluate(() => window.opener === null && document.referrer === ""), true);
      const bearer = (permissions) =>
        "Bearer " + jwt.sign({ userId: "restart-fixture", permissions }, signing, { expiresIn: "5m" });
      const authorization = bearer(["ticket:create", "ticket:read"]);
      // Use the actual explorer to create the fixture. No credential appears
      // in a screenshot or leaves this service even if a spec regresses.
      const external = [];
      await popup.route("**/*", (route) => {
        if (new URL(route.request().url()).origin === before) return route.continue();
        external.push(route.request().method());
        return route.abort();
      });
      await popup.locator(".auth-wrapper button.authorize").click();
      const auth = popup.locator(".dialog-ux .modal-ux");
      await auth.locator("input").first().fill(authorization.slice(7));
      await auth.locator("button").filter({ hasText: /^Authorize$/ }).click();
      await auth.locator("button").filter({ hasText: /^Log ?out$/i }).waitFor();
      await auth.locator("button").filter({ hasText: /^Close$/ }).last().click();
      const create = popup.locator('.opblock-post:has(.opblock-summary-path[data-path="/api/v1/tickets"])');
      await create.locator(".opblock-summary-control").click();
      await button("Try it out", create).click();
      await create.locator("textarea.body-param__text").fill(JSON.stringify({ name: "Restart fixture" }));
      const [added] = await Promise.all([
        popup.waitForResponse((r) => r.request().method() === "POST" && r.url() === before + "/api/v1/tickets"),
        button("Execute", create).click(),
      ]);
      assert.equal(added.status(), 201);
      const { ticketId } = (await added.json()).data;
      assert.ok(ticketId);
      assert.deepEqual(external, []);
      await popup.close();
      const verify = async (origin) => {
        const url = origin + "/api/v1/tickets/" + encodeURIComponent(ticketId);
        assert.equal((await fetch(url)).status, 401);
        assert.equal((await fetch(url, { headers: { authorization: bearer([]) } })).status, 403);
        const saved = await fetch(url, { headers: { authorization } });
        assert.equal(saved.status, 200);
        assert.equal((await saved.json()).data.name, "Restart fixture");
      };
      const closed = (origin) =>
        assert.rejects(
          fetch(origin + "/health", { redirect: "error", signal: AbortSignal.timeout(3000) }),
          (error) =>
            error.cause?.code === "ECONNREFUSED" && error.cause.port === Number(new URL(origin).port),
        );

      const restart = button("Restart server");
      await page.setViewportSize({ width: 320, height: 780 });
      await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
      await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
      await restart.press("Enter");
      assert.match(await dialog.innerText(), /Restart demo\?/);
      assert.ok((await dialog.innerText()).includes(before));
      await button("Restart server", dialog).scrollIntoViewIfNeeded();
      assert.ok(
        await dialog.evaluate((el) =>
          [document.documentElement, el, el.querySelector(".body")].every(
            (e) => e.scrollWidth <= e.clientWidth + 1,
          ),
        ),
      );
      const heights = await dialog
        .locator("footer button")
        .evaluateAll((items) => items.map((b) => b.offsetHeight));
      assert.equal(heights.length, 2);
      assert.equal(heights[0], heights[1]);
      await capture("-320");
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      assert.ok(await restart.evaluate((el) => el === document.activeElement));
      assert.deepEqual(writes, []);
      assert.equal(await address.innerText(), before);
      await verify(before);

      await page.evaluate(() => document.documentElement.style.removeProperty("font-size"));
      await page.setViewportSize({ width: 768, height: 900 });
      await restart.click();
      await capture("-768");
      await confirm("Restart server");
      await passed("Restart server");
      const after = await address.innerText();
      assert.match(after, /^http:\/\/127\.0\.0\.1:\d+$/);
      assert.notEqual(after, before);
      await closed(before);
      await verify(after);
      if (!go) {
        // A connected pool does not prove that the service can use the store.
        const db = require("better-sqlite3")(process.env.DATABASE_URL);
        const guard = db.prepare("UPDATE kp_documents SET payload=? WHERE collection='_control' AND record='write'");
        try {
          assert.equal(guard.run("invalid").changes, 1);
          assert.equal((await (await fetch(after + "/health")).json()).database, "connected");
          assert.equal((await fetch(after + "/ready")).status, 503);
          await button("Check health").click();
          await confirm("Run check");
          const result = row("Server health").getByText(/^(Failed|Passed)$/);
          await result.waitFor();
          assert.equal(await result.innerText(), "Failed");
          await checkReadiness("Failed");
          assert.equal(await address.innerText(), after);
          await capture("-unready");
        } finally {
          guard.run("1");
          db.close();
        }
      }
      await button("Check health").click();
      await confirm("Run check");
      await passed("Server health");
      await checkReadiness("Passed");
      if (!go) assert.equal(await row("Server health").count(), 2);
      await page.setViewportSize({ width: 1440, height: 940 });
      await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
      await page.reload();
      await passed("Restart server");
      await checkReadiness("Passed");
      assert.equal(await row("Restart server").count(), 1);
      assert.deepEqual(writes, [true]);
      assert.equal(await address.innerText(), after);
      assert.equal(await docs.getAttribute("href"), after + "/docs");
      await capture("");
      const visit = (view) => page.goto(base + "/?view=" + view + new URL(page.url()).hash);
      await visit("docs");
      assert.equal(await docs.getAttribute("href"), after + "/docs");
      assert.equal(await docs.getAttribute("rel"), "noopener noreferrer");
      await capture("-docs");
      const search = page.getByRole("textbox", { name: "Search Generated routes", exact: true });
      await search.fill("GET");
      const [reference] = await Promise.all([page.waitForEvent("popup"), docs.click()]);
      await reference.locator(".swagger-ui .opblock-get").first().waitFor();
      assert.equal(new URL(reference.url()).origin, after);
      await reference.close();
      assert.equal(await search.inputValue(), "GET");
      await visit("server");
      await button("Stop server").click();
      await confirm("Stop server");
      await passed("Stop server");
      await closed(after);
      assert.equal(await docs.count(), 0);
      await visit("docs");
      await page.getByText("Start this project from Server", { exact: false }).waitFor();
      assert.equal(await docs.count(), 0);
      assert.deepEqual(errors, []);
    },
  );
