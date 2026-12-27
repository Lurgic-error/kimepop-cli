const test = require("node:test");
const assert = require("node:assert/strict");
const { randomBytes, randomUUID } = require("node:crypto");
const execFile = require("node:util").promisify(require("node:child_process").execFile);
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { setTimeout: delay } = require("node:timers/promises");
const setup = require("../workspace-fixture.cjs");
const { browserType } = require("./fixture-engine.cjs");

for (const runtime of ["go", "node"])
  test(runtime + " active administrators inspect a scoped role across a generated workspace", async (t) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "kp-grant-admin-"));
    const before = process.env;
    process.env = {
      ...require("../../gui/operation-runtime").toolEnvironment(before),
      KIMEPOP_GUI_HOME: home,
      KIMEPOP_GO: before.KIMEPOP_GO,
      GOPROXY: "off",
      DB_DRIVER: "sqlite",
      DATABASE_URL: path.join(home, "store.db"),
      AUTH_MODE: "jwt",
      KIMEPOP_ACCOUNT_POLICY: JSON.stringify({ sessionLimit: 6, idleMinutes: 20 }),
      JWT_SECRET: randomBytes(38).toString("hex"),
      JWT_ISSUER: "fixture",
      JWT_AUDIENCE: "catalog",
      LOG_LEVEL: "silent",
      APP_ENV: "test",
    };
    t.after(() => {
      process.env = before;
      fs.rmSync(home, { recursive: true, force: true });
    });
    const ws = await setup(t, runtime, "embedded");
    const owner = "account@example.test",
      reader = "reader@example.test",
      password = randomBytes(25).toString("hex");
    const root = path.join(ws.root, "services", "catalog");
    const cli =
      runtime === "go" ? [process.env.KIMEPOP_GO] : [process.execPath, require.resolve("../../bin/cli")];
    for (const args of [
      ["migrate", "create", "base"],
      ["migrate", "apply"],
    ]) {
      try {
        // Keep the fixture HTTP loop responsive during database initialization.
        await execFile(cli[0], [...cli.slice(1), ...args], { cwd: root, timeout: 120000 });
      } catch {
        throw Error("Unable to initialize the private " + runtime + " database.");
      }
    }
    const parent = await ws.pick();
    const workspace = await ws.request("/project", {}, 200, parent);
    const { session } = await ws.request(
      "/service",
      { name: "catalog", revision: workspace.revision },
      200,
      parent,
    );
    const { revision } = await ws.request("/project", {}, 200, session);
    const call = (route, action, options = {}, expected = 200) =>
      ws.request(route, { revision, action, ...options }, expected, session);
    const admin = (action, options = {}, expected = 200) => call("/admin", action, options, expected);
    const write = (action, options) => admin(action, { id: randomUUID(), confirmed: true, ...options });
    const create = async (name, body) => {
      const result = await write("call", { route: "POST /api/v1/" + name, body });
      assert.equal(result.status, 201, "Create " + name);
      return result.body?.data;
    };
    const server = async (action) => {
      const id = randomUUID();
      await call("/operations", action, { id, confirmed: true });
      for (let i = 0; i < 1200; i++) {
        const result = await call("/operations", "status");
        const job = result.runs.find((r) => r.id === id);
        if (job?.finished) {
          assert.equal(job.status, "Passed", action);
          return;
        }
        await delay(100);
      }
      throw Error("Private fixture failed to " + action);
    };
    assert.equal((await write("seed", { email: owner, password })).status, 201);
    await server("start");
    let browser;
    try {
      assert.equal((await write("login", { email: owner, password })).status, 200);
      const info = await admin("describe");
      const grant = info.routes.find((r) => r.id === "GET /api/v1/roles")?.permission;
      assert.ok(grant && info.grants.includes(grant) && info.grants.includes("supplier:read"));
      const role = await create("roles", { name: "reviewers", permissions: ["supplier:read", grant] });
      const observer = await create("roles", { name: "observers", permissions: ["product:read"] });
      const reviewer = await create("users", {
        email: reader, fullName: "Example reviewer", roles: ["reviewers"],
        directPermissions: ["product:read"], password,
      });
      const { archiveScope } = await admin("describe");
      const query = { roleId: role.roleId, version: role.version, parent, service: "vendors", archiveScope };
      const inspect = async (changes = {}, expected = 200) => {
        const response = await ws.post(
          "/admin",
          { revision, action: "role-grants", ...query, ...changes },
          session,
        );
        const result = response.ok ? await response.json() : { error: await response.text() };
        assert.equal(
          response.status,
          expected,
          /^(Select|Could not verify|Check the IAM|Sign in|The role|Reopen)/.test(result.error)
            ? result.error
            : "Inspect role grants",
        );
        if (expected === 200) return result;
      };
      const report = await inspect();
      assert.equal(report.role.name, "reviewers");
      assert.equal(report.role.version, role.version);
      assert.ok(Number.isFinite(Date.parse(report.checkedAt)));
      assert.equal(report.service, "vendors");
      const listing = report.routes.find((r) => r.id === "GET /api/v1/suppliers");
      const creation = report.routes.find((r) => r.id === "POST /api/v1/suppliers");
      assert.deepEqual(listing.matches, [{ required: "supplier:read", grant: "supplier:read" }]);
      assert.deepEqual(creation.matches, [{ required: "supplier:create", grant: null }]);
      for (const forbidden of [owner, reader, password, parent, session, process.env.JWT_SECRET, ws.root])
        assert.ok(!JSON.stringify(report).includes(forbidden), "Unnecessary identity or credential data");
      for (const changes of [
        { parent: randomUUID() },
        { parent: await ws.pick() },
        { parent: undefined },
        { service: "unknown" },
        { service: ["vendors", "catalog"] },
        { roleId: randomUUID() },
        { roleId: [role.roleId] },
        { roleId: "" },
        { version: role.version + 1 },
        { archiveScope: randomUUID() },
        { workspaceRevision: "stale" },
      ])
        await inspect(changes, 422);
      const direct = await inspect({ parent: undefined, service: "catalog" });
      assert.deepEqual(direct.services, ["catalog"]);
      browser = await browserType.launch();
      const page = await browser.newPage({
        viewport: { width: 1120, height: 780 },
        colorScheme: runtime === "go" ? "light" : "dark",
        reducedMotion: "reduce",
        hasTouch: true,
      });
      page.setDefaultTimeout(15000);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.name));
      await page.addInitScript(
        ({ session, parent }) => sessionStorage.setItem("kimepop.workspace-entry." + session, parent),
        { session, parent },
      );
      await page.goto(ws.origin + "/?view=roles#project=" + session).catch(() => {
        throw Error("Could not open the private roles page");
      });
      const btn = (name, region = page) => region.getByRole("button", { name, exact: true });
      const roles = page.getByLabel("Search Roles", { exact: true });
      await roles.fill("reviewers");
      const launch = btn("Inspect role access");
      await launch.press("Enter");
      const drawer = page.getByRole("dialog", { name: "Role access" });
      await btn("Role · reviewers", drawer).waitFor();
      await btn("Service · catalog", drawer).waitFor();
      assert.ok(await btn("Module · All modules", drawer).isVisible(), "Filter the issuer by module");
      await btn("Module · All modules", drawer).press("Enter");
      await drawer.getByRole("option", { name: "product", exact: true }).press("Enter");
      await drawer.getByText("GET /api/v1/products", { exact: true }).waitFor();
      assert.equal(await drawer.getByText("GET /api/v1/users", { exact: true }).count(), 0);
      await btn("Service · catalog", drawer).click();
      await page.getByRole("option", { name: "vendors", exact: true }).click();
      const list = drawer.getByRole("region", { name: "Operation grants" });
      const allowed = list.getByRole("row").filter({ hasText: "GET /api/v1/suppliers" }).first();
      await allowed.getByText("Covered", { exact: true }).waitFor();
      const denied = list.getByRole("row").filter({ hasText: "POST /api/v1/suppliers" }).first();
      await denied.getByText("Missing", { exact: true }).waitFor();
      assert.match(await denied.innerText(), /supplier:create/);
      await drawer.getByLabel("Search Operation grants", { exact: true }).fill("supplier:create");
      const connectedHeader = async (dialog) => assert.ok(
        await dialog.evaluate((node) => {
          const body = node.querySelector(".body");
          const header = body.querySelector("section > header");
          const left = body.getBoundingClientRect().left + body.clientLeft;
          return Math.abs(header.getBoundingClientRect().left - left) < 1 &&
            Math.abs(header.getBoundingClientRect().width - body.clientWidth) < 1;
        }),
        "Grant table header must reach both drawer edges",
      );
      for (const [width, height, large] of [
        [1807, 1315],
        [1120, 780],
        [768, 900],
        [320, 740],
        [320, 740, true],
      ]) {
        await page.setViewportSize({ width, height });
        await page.evaluate(
          (large) => (document.documentElement.style.fontSize = large ? "200%" : ""),
          !!large,
        );
        await denied.waitFor();
        await connectedHeader(drawer);
        assert.ok(
          await drawer.evaluate(
            (d) =>
              d.clientWidth + 1 >= d.scrollWidth && document.documentElement.scrollWidth <= innerWidth + 1,
          ),
        );
        const scoped = await drawer.evaluate((d) => {
          const row = d.querySelector(".adm-grant-controls .adm-actions");
          return [...row.querySelectorAll("button.picker")].map((e) => ({
            height: e.getBoundingClientRect().height,
            top: e.getBoundingClientRect().top,
            css: getComputedStyle(e).height,
            pixel: e.offsetHeight,
          }));
        });
        // Firefox rounds the viewport coordinates of stacked controls independently.
        // Compare their CSS and layout heights exactly, plus the rect on a shared row.
        assert.ok(scoped.length === 2 && scoped[0].css === scoped[1].css && scoped[0].pixel === scoped[1].pixel &&
          (scoped[0].top !== scoped[1].top || scoped[0].height === scoped[1].height),
          "Role picker heights " + width + " " + (large ? 2 : 1) + " " + JSON.stringify(scoped));
        if (large) await denied.scrollIntoViewIfNeeded();
        if (before.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(before.KP_EVIDENCE, runtime + "-grant-" + width + (large ? "-200" : "") + ".png"),
          });
      }
      const updated = await write("call", {
        route: "PATCH /api/v1/roles/{roleId}",
        params: { roleId: role.roleId },
        body: { description: "New description", version: role.version },
      });
      assert.equal(updated.status, 200);
      await btn("Recheck", drawer).tap();
      await drawer
        .getByRole("alert")
        .filter({ hasText: /role changed/ })
        .waitFor();
      assert.equal(await list.count(), 0);
      const roleRead = () => page.waitForResponse((response) =>
        response.url().endsWith("/admin") && response.request().postDataJSON().action === "role-grants",
      );
      const stale = roleRead();
      await btn("Recheck", drawer).press("Enter");
      const rejected = await stale;
      assert.equal(rejected.status(), 422);
      const read = rejected.request().postDataJSON();
      assert.ok(read.roleId === role.roleId && read.version === role.version && read.service === "vendors");
      await drawer.getByRole("alert").filter({ hasText: /role changed/ }).waitFor();
      assert.equal(await list.count(), 0);
      await page.keyboard.press("Escape");
      await drawer.waitFor({ state: "hidden" });
      assert.equal(await roles.inputValue(), "reviewers");
      assert.ok(await launch.evaluate((b) => b === document.activeElement));
      await roles.fill("");
      await launch.click();
      await btn("Role · Choose", drawer).press("Enter");
      const selecting = roleRead();
      await drawer.getByRole("option", { name: "observers", exact: true }).click();
      const refreshed = await selecting;
      assert.equal(refreshed.status(), 200);
      const result = await refreshed.json();
      assert.ok(result.role.id === observer.roleId && result.service === "catalog");
      await list.getByRole("row").filter({ hasText: "GET /api/v1/products" }).first()
        .getByText("Covered", { exact: true }).waitFor();
      assert.equal(await btn("Role · observers", drawer).evaluate((el) => el === document.activeElement), true);
      await page.keyboard.press("Escape");
      await drawer.waitFor({ state: "hidden" });
      assert.equal(await roles.inputValue(), "");
      await roles.fill("reviewers");
      await write("logout", {});
      assert.equal((await write("login", { email: reader, password })).status, 200);
      await inspect({ archiveScope: (await admin("describe")).archiveScope, version: role.version + 1 }, 422);
      await page.reload();
      await roles.waitFor();
      assert.equal(await launch.count(), 0, "A role reader cannot inspect service grants");
      const current = await admin("describe");
      const queryMine = { archiveScope: current.archiveScope, userId: reviewer.userId };
      const mine = await admin("session-grants", queryMine);
      assert.equal(mine.service, "catalog");
      const grants = (path) => mine.routes.find((route) => route.id === path)?.matches;
      assert.deepEqual(grants("GET /api/v1/products"), [{ required: "product:read", grant: "product:read" }]);
      assert.deepEqual(grants("POST /api/v1/products"), [{ required: "product:create", grant: null }]);
      assert.deepEqual(grants("GET /api/v1/roles"), [{ required: grant, grant }]);
      assert.equal(grants("GET /api/v1/suppliers"), undefined, "another service is outside this check");
      for (const blocked of [owner, reader, reviewer.userId, password, parent, session, role.roleId, process.env.JWT_SECRET, ws.root, "supplier:read"])
        assert.ok(!JSON.stringify(mine).includes(blocked), "only grants needed for this service");
      for (const invalid of [
        { archiveScope: undefined }, { archiveScope }, { userId: undefined }, { userId: [reviewer.userId] },
        { userId: randomUUID() }, { roleId: role.roleId }, { service: "vendors" }, { parent },
        { permissions: ["*"] }, { grants: ["*"] }, { subject: "another" },
      ]) await admin("session-grants", { ...queryMine, ...invalid }, 422);
      assert.equal((await admin("call", { route: "GET /api/v1/products" })).status, 200);
      assert.equal((await write("call", { route: "POST /api/v1/products", body: { name: "Denied" } })).status, 403);

      const myAccount = btn("My account");
      await myAccount.press("Enter");
      const accountDrawer = page.getByRole("dialog", { name: "My account", exact: true });
      const check = btn("Check my access", accountDrawer);
      await check.press("Enter");
      const access = page.getByRole("dialog", { name: "My access", exact: true });
      const search = access.getByLabel("Search Operation grants", { exact: true });
      const scopeText = access.locator(".adm-grant-scope");
      await search.waitFor();
      assert.match(await scopeText.innerText(), /catalog/);
      assert.match(await scopeText.innerText(), /record/i);
      await btn("Module · All modules", access).press("Enter");
      await access.getByRole("option", { name: "product", exact: true }).press("Enter");
      const operations = access.getByRole("region", { name: "Operation grants" });
      const find = (id) => operations.getByRole("row").filter({ has: page.getByText(id, { exact: true }) });
      await find("GET /api/v1/products").getByText("Covered", { exact: true }).waitFor();
      await find("POST /api/v1/products").getByText("Missing", { exact: true }).waitFor();
      await search.fill("no such operation");
      await operations.getByText(/No matching results/).waitFor();
      assert.ok(!(await page.evaluate(() => JSON.stringify(history.state).includes("no such operation"))));
      await search.fill("product:create");
      await btn("Recheck", access).click();
      await find("POST /api/v1/products").getByText("Missing", { exact: true }).waitFor();
      assert.equal(await search.inputValue(), "product:create");
      assert.equal(await btn("Recheck", access).evaluate((b) => document.activeElement === b), true);
      for (const [width, factor] of [[1440, 1], [768, 1], [320, 1], [320, 2]]) {
        await page.setViewportSize({ width, height: 880 });
        await page.evaluate((scale) => { document.documentElement.style.fontSize = scale * 100 + "%"; }, factor);
        await find("POST /api/v1/products").scrollIntoViewIfNeeded();
        await connectedHeader(access);
        assert.ok(await access.evaluate((d) => [document.documentElement, d, d.querySelector(".body"), ...d.querySelectorAll("button")]
          .every((n) => n.clientWidth + 2 >= n.scrollWidth)), "Access drawer reflows at " + width);
        if (before.KP_EVIDENCE)
          await access.screenshot({ path: path.join(before.KP_EVIDENCE, runtime + "-access-" + width + "-" + factor + ".png") });
      }
      if (browserType.name() === "chromium") {
        await page.emulateMedia({ forcedColors: "active", reducedMotion: "reduce" });
        const recheck = btn("Recheck", access);
        await recheck.focus();
        await page.keyboard.press("Tab");
        await page.keyboard.press("Shift+Tab");
        assert.ok(await recheck.evaluate((n) =>
          matchMedia("(forced-colors: active)").matches && document.activeElement === n &&
          getComputedStyle(n).outlineStyle !== "none"));
        await page.emulateMedia({ forcedColors: "none", reducedMotion: "reduce" });
      }
      // Hold one verified response until the operator dismisses the drawer.
      // Its late arrival must leave the account and next check untouched.
      let markStarted, release;
      const started = new Promise((resolve) => { markStarted = resolve; });
      const resume = new Promise((resolve) => { release = resolve; });
      const timeout = setTimeout(() => markStarted(0), 15000);
      const delayReply = async (route) => {
        if (route.request().postDataJSON()?.action !== "session-grants") return route.continue();
        const response = await route.fetch();
        markStarted(response.status());
        await resume;
        return route.fulfill({ response });
      };
      await page.route("**/admin", delayReply, { times: 1 });
      try {
        await btn("Recheck", access).press("Enter");
        await access.getByRole("status").filter({ hasText: /Checking/ }).waitFor();
        assert.equal(await started, 200);
        await page.keyboard.press("Escape");
        await access.waitFor({ state: "hidden" });
      } finally {
        clearTimeout(timeout);
        release();
        await page.unrouteAll({ behavior: "wait" });
      }
      assert.equal(await check.evaluate((b) => b === document.activeElement), true);
      await check.press("Enter");
      await search.waitFor();
      assert.equal(await search.inputValue(), "");
      await write("logout", {});
      assert.equal((await write("login", { email: owner, password })).status, 200);
      await btn("Recheck", access).tap();
      await access.getByRole("alert").filter({ hasText: /session changed/ }).waitFor();
      assert.equal(await operations.count(), 0);
      await admin("session-grants", queryMine, 422);
      // The error panel owns a different Recheck button from the grid.
      // It must retry for the original reviewer, never substitute the new account.
      const retry = btn("Recheck", access);
      assert.ok(await retry.evaluate((n) => n === document.activeElement));
      const [denial] = await Promise.all([
        page.waitForResponse((response) =>
          response.url().endsWith("/admin") && response.request().postDataJSON().action === "session-grants",
        ),
        retry.click(),
      ]);
      const checked = denial.request().postDataJSON();
      assert.equal(denial.status(), 422);
      assert.ok(checked.userId === queryMine.userId && checked.archiveScope === queryMine.archiveScope);
      await access.getByRole("alert").filter({ hasText: /session changed/ }).waitFor();
      assert.equal(await operations.count(), 0);
      assert.ok(await retry.evaluate((n) => n === document.activeElement));
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      await accountDrawer.waitFor({ state: "hidden" });
      assert.equal(await roles.inputValue(), "reviewers");
      assert.deepEqual(errors, []);
    } finally {
      await browser?.close();
      await server("stop");
    }
  });
