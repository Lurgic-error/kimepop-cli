const test = require("node:test");
const assert = require("node:assert/strict");
const managedService = require("../fixtures/managed-service.cjs");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os"),
  crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { chromium } = require("playwright");
const gui = require("../../gui/server");

test("local IAM and data administration through the running API", { timeout: 240000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-admin-ui-"));
  const sqlite = process.env.KP_ACCOUNT_SQL === "sqlite";
  const node = sqlite || !!process.env.KP_IAM_TEST_MONGO;
  if (node && !sqlite) {
    if (process.env.KIMEPOP_TEST_MONGO_URI) throw Error("Use private IAM fixtures only.");
    const db = await require("../integration/mongo").connect(t, { replicaSet: true });
    process.env.MONGO_URI = "mongodb://127.0.0.1:" + db.port + "/" + db.name + "?replicaSet=rs0";
  }
  const root = path.join(dir, "inventory");
  const cli = node
    ? [process.execPath, require.resolve("../../bin/cli")]
    : [process.env.KIMEPOP_GO || "kimepop-go"];
  const run = (cwd, ...args) => execFileSync(cli[0], [...cli.slice(1), ...args], { cwd, stdio: "pipe" });
  const pwd = crypto.randomBytes(24).toString("hex");
  Object.assign(process.env, {
    KIMEPOP_GUI_HOME: path.join(dir, "state"),
    AUTH_MODE: "jwt",
    JWT_SECRET: crypto.randomBytes(40).toString("hex"),
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    DATABASE_URL: path.join(dir, "fixture.db"),
    DB_DRIVER: node && !sqlite ? "mongodb" : "sqlite",
  });
  run(dir, "new", "inventory", "--db",process.env.DB_DRIVER);
  run(root, "m", "product", "-f", "name:string!,cost:integer");
  if (!node) {
    const file = path.join(root, "internal/modules/product/product.spec.json");
    const spec = JSON.parse(fs.readFileSync(file, "utf8"));
    fs.writeFileSync(file, JSON.stringify({ ...spec, auditTrail: true }));
    run(root, "generate");
  }
  if(sqlite){
    execFileSync(process.execPath,["src/db.js","migrate"],{cwd:root,stdio:"pipe"});
    fs.writeFileSync(path.join(root,"README.md"),"Owned by test operator.");
    process.env.KIMEPOP_ACCOUNT_POLICY="{}";
  }else run(root, "add-iam");
  if (!node) {
    run(root, "migrate", "create", "baseline");
    run(root, "migrate", "apply");
  }
  const server = await gui({ port: "0", chooseFolder: async () => root });
  const browser = await chromium.launch();
  t.after(async () => {
    await browser.close();
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 920 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const btn = (n) => page.getByRole("button", { name: n, exact: true }).first();
  const click = (n) => btn(n).click(),
    fill = (n, v) => page.locator("dialog[open]").getByLabel(n, { exact: true }).last().fill(v);
  // Check each real authentication receipt before looking for the next
  // screen. Report only a status code, never the credential or response body.
  const authStep = async (action, trigger) => {
    const [response] = await Promise.all([
      page.waitForResponse((response) => {
        return new URL(response.url()).pathname === "/admin" &&
          response.request().postDataJSON()?.action === action;
      }, { timeout: action === "seed" ? 90000 : 30000 }),
      trigger(),
    ]);
    assert.equal(response.status(), 200, action + " was blocked by the project host (" + response.status() + ")");
    const result = await response.json();
    assert.equal(result.description, action === "seed" ? "Bootstrap administrator" : "Authentication · " + action);
    if (action === "seed") assert.equal(result.status, 201);
    assert.ok(result.state === "complete" && result.status >= 200 && result.status < 300,
      action + " returned " + (Number(result.status) || "no confirmed response"));
  };
  const capture = async (name) => {
    if (process.env.KP_EVIDENCE)
      await page.screenshot({
        path: path.join(process.env.KP_EVIDENCE, (node ? "node-" : "go-") + name + ".png"),
      });
  };
  page.setDefaultTimeout(30000);
  await page.goto("http://127.0.0.1:" + server.address().port + "/");
  await click("Open project");
  await click("Choose folder…");
  await btn("Review changes").waitFor();
  const route = async (view) => {
    await click("Console");
    await page
      .locator('[data-view="' + view + '"]')
      .first()
      .click();
  };
  await route("users");
  if (sqlite){
    await click("Add IAM");
    await btn("Apply changes").waitFor();
    assert.match(await page.getByRole("dialog").innerText(),/account-policy\/sql.js/);
    assert.ok(!fs.existsSync(path.join(root,"src/modules/auth")));
    await click("Apply changes");await click("Done");
    assert.equal(fs.readFileSync(path.join(root,"README.md"),"utf8"),"Owned by test operator.");
    assert.ok(fs.existsSync(path.join(root,"src/modules/auth/account-policy/sql.js")));
    await route("users");
  }
  await click("Set up administrator");
  await fill("Email", "fixture@example.test");
  await fill("Password", pwd);
  await click("Create administrator");
  // The confirmation closes before the first administrator is written.
  // Wait for that write and the parent form's refresh before requesting startup.
  await authStep("seed", () => click("Create first administrator"));
  await page.getByRole("dialog", { name: "Set up administrator", exact: true })
    .waitFor({ state: "hidden", timeout: 90000 });
  const ops = async (resource, action, body = {}) =>
    page.evaluate(async ({ resource, action, body }) => {
      const headers = {
        "Content-Type": "application/json",
        "X-Kimepop-Session": new URLSearchParams(location.hash.slice(1)).get("project"),
      };
      const post = async (path, data) => {
        const r = await fetch(path, { method: "POST", headers, body: JSON.stringify(data) });
        if (!r.ok) return { error: r.status };
        return r.json();
      };
      const project = await post("/project", {});
      if (project.error) return project;
      return post("/" + resource, { revision: project.revision, id: crypto.randomUUID(), confirmed: true, action, ...body });
    }, { resource, action, body });
  const api = await managedService(ops, "start");
  await route("users");
  await click("Sign in");
  await fill("Email", "fixture@example.test");
  await fill("Password", pwd);
  await page.locator("dialog").getByRole("button", { name: "Sign in", exact: true }).click();
  await btn("Add user").waitFor();
  await click("My account");
  await page.getByText("fixture@example.test", { exact: true }).last().waitFor();
  await click("Done");
  await route("roles");
  await click("Add role");
  await fill("Role name", "reader");
  const findPermission = page.getByLabel("Find Permissions", { exact: true });
  await findPermission.fill("product:read");
  await findPermission.press("Enter");
  assert.ok(await findPermission.evaluate(el => document.activeElement === el));
  assert.equal(await btn("Grant permissions").count(), 0, "Filter Enter must not submit a role change");
  assert.equal(await page.getByLabel("product:create", { exact: true }).isVisible(), false);
  await page.getByLabel("product:read", { exact: true }).check({ force: true });
  await click("Create role");
  await click("Grant permissions");
  await page.getByText("reader", { exact: true }).first().waitFor();
  await capture("role-matrix");
  await page
    .getByRole("row")
    .filter({ hasText: "reader" })
    .getByRole("button", { name: "Edit role" })
    .first()
    .click();
  await fill("Description", "Product lookup");
  await click("Save role");
  await click("Update role");
  await page.getByText("Product lookup", { exact: true }).first().waitFor();
  await route("users");
  await click("Add user");
  await fill("Email", "member@example.test");
  await fill("Full name", "Synthetic Reader");
  await fill("Password", pwd);
  await page.getByLabel("reader", { exact: true }).check({ force: true });
  await click("Create user");
  await click("Create account");
  await page.getByText("Synthetic Reader", { exact: true }).first().waitFor();
  await page
    .getByRole("row")
    .filter({ hasText: "Synthetic Reader" })
    .getByRole("button", { name: "Edit user" })
    .first()
    .click();
  await fill("Full name", "Service Reader");
  await click("Save user");
  await click("Update account");
  await page.getByText("Service Reader", { exact: true }).first().waitFor();
  // A distinct fixture user signs in to the generated API. The administrator
  // must revoke only this user's session and keep the operator's own session.
  const reader = await fetch(api + "/api/v1/auth/login", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "member@example.test", password: pwd }),
  });
  await reader.body?.cancel();
  assert.equal(reader.status, 200, "Expected the fixture reader to sign in");
  const members = await ops("admin", "call", { route: "GET /api/v1/users" });
  const memberId = members.body?.data?.find(u => u.email === "member@example.test")?.userId;
  assert.ok(memberId, "Missing member ID");
  await click("Sessions");
  const sessionRows = page.getByRole("region", { name: "Refresh sessions", exact: true });
  const readerRow = sessionRows.getByRole("row").filter({hasText: memberId});
  await readerRow.getByText("Active", { exact: true }).waitFor();
  await readerRow.getByRole("button", {name: "Revoke", exact:true}).click();
  const reason = "Signed out on request";
  const revoke = page.getByRole("dialog", {name:"Revoke session", exact:true});
  const reasonField = revoke.getByLabel("Reason", {exact:true});
  await reasonField.fill(reason);
  for (const leave of [
    () => page.keyboard.press("Escape"),
    () => revoke.getByRole("button", { name: "Cancel", exact: true }).click(),
    () => revoke.locator("header button").click(),
    () => page.goBack(),
  ]) {
    await leave();
    const unsaved = page.getByRole("dialog", { name: "Unsaved changes", exact: true });
    await unsaved.getByRole("button", { name: "Cancel", exact: true }).click();
    assert.equal(await reasonField.inputValue(), reason);
    assert.equal(await revoke.getByText(memberId, { exact: true }).count(), 1);
  }
  await revoke.getByRole("button", {name:"Revoke session", exact:true}).click();
  const check = page.getByRole("dialog", {name:"Revoke one session", exact:true});
  await check.getByText(reason, {exact:true}).waitFor();
  const [result] = await Promise.all([
    page.waitForResponse(response => {
      if (new URL(response.url()).pathname !== "/admin") return false;
      const request = response.request().postDataJSON();
      return request?.action === "call" && request.route === "PATCH /api/v1/sessions/{sessionId}/archive";
    }),
    check.getByRole("button", {name:"Revoke access", exact:true}).click(),
  ]);
  assert.equal(result.status(), 200);
  const revocation = await result.json();
  assert.equal(revocation.status, 200, "Expected the generated service to revoke the selected session");
  assert.equal(revocation.state, "complete");
  await revoke.waitFor({state:"hidden"});
  await click("Sessions");
  // The session list hides archived items. Verify the write independently
  // through a fresh, authenticated query that includes archived records.
  await sessionRows.getByText("Active", { exact: true }).waitFor();
  assert.equal(await readerRow.count(), 0);
  assert.equal(await sessionRows.getByText("Active", {exact:true}).count(), 1);
  const allSessions = await ops("admin", "call", {
    route: "GET /api/v1/sessions", query: { includeArchived: "true" },
  });
  const readerSessions = allSessions.body?.data?.filter(s => s.userId === memberId);
  assert.equal(readerSessions?.length, 1);
  assert.equal(readerSessions[0].isArchived, true);
  assert.equal(readerSessions[0].archiveReason, reason);
  await click("Done");
  await route("records");
  await click("Add record");
  await fill("name", "Bolt");
  await fill("cost", "0");
  await click("Create record");
  await page.getByText("Bolt", { exact: true }).first().waitFor();
  await click("Edit record");
  await fill("name", "Washer");
  await click("Save record");
  await page.getByText("Washer", { exact: true }).first().waitFor();
  await click("Edit record");
  await fill("name", "Discard");
  const recordAddress = page.url();
  await page.goBack();
  await page.getByRole("dialog",{name:"Unsaved changes"}).getByRole("button",{name:"Cancel"}).click();
  assert.equal(page.url(),recordAddress);
  assert.equal(await page.locator("dialog[open]").getByLabel("name",{exact:true}).inputValue(),"Discard");
  await page.keyboard.press("Escape");
  await page.getByRole("dialog", { name: "Unsaved changes" }).getByRole("button", { name: "Cancel" }).click();
  assert.equal(
    await page.locator("dialog[open]").getByLabel("name", { exact: true }).inputValue(),
    "Discard",
  );
  await page.keyboard.press("Escape");
  await click("Discard changes");
  let attempts = 0;
  await page.route("**/admin", async (route) => {
    const body = route.request().postDataJSON();
    if (body.action === "call" && body.route === "POST /api/v1/products") {
      attempts++;
      await route.fetch();
      return route.abort("failed");
    }
    return route.continue();
  });
  await click("Add record");
  await fill("name", "Nut");
  await fill("cost", "1");
  await click("Create record");
  await btn("Check status").waitFor();
  await page.reload();
  await click("Check status");
  await click("Refresh results");
  await page.unroute("**/admin");
  await page.getByText("Nut", { exact: true }).first().waitFor();
  assert.equal(attempts, 1);
  const boxes = page.getByRole("checkbox", { name: /^Select record / });
  assert.equal(await boxes.count(), 2);
  for (const box of await boxes.all()) await box.check({ force: true });
  await click("Archive selected");
  await fill("Reason", "Completed");
  await click("Review archive");
  await click("Archive 2 records");
  await page.getByText("2 archived", { exact: true }).first().waitFor();
  await click("Done");
  await page.getByText("Archived", { exact: true }).first().waitFor();
  await route("reports");
  await page.getByText("Total records", { exact: true }).first().waitFor();
  await capture("reports");
  await page.getByLabel("Search By module").fill("product");
  const ready = page.waitForEvent("download");
  await click("Export counts");
  const file = await ready;
  const report = fs.readFileSync(await file.path(), "utf8");
  assert.match(report, /product,0,2,2/);
  assert.doesNotMatch(report, /roles|sessions|users/);
  await route("records");
  await click("View record");
  await click("Restore record");
  await page
    .getByRole("dialog", { name: "Restore record", exact: true })
    .getByRole("button", { name: "Restore record", exact: true })
    .click();
  await page.getByText("Active", { exact: true }).first().waitFor();
  const activeId = await page
    .getByRole("row")
    .filter({ hasText: "Active" })
    .locator("code")
    .first()
    .innerText();
  await route("docs");
  await page.getByText("/api/v1/products", { exact: true }).first().waitFor();
  await route("api");
  await click("Send request");
  await page
    .getByText(/HTTP 200/)
    .first()
    .waitFor();
  await click("Refresh session");
  await btn("Sign out").waitFor();
  await page.waitForFunction(
    () => !sessionStorage.getItem(Object.keys(sessionStorage).find((k) => k.startsWith("kimepop.pending."))),
  );

  await route("audit");
  await page.getByText("POST /api/v1/products", { exact: true }).first().waitFor();
  await page.getByLabel("Record ID", { exact: true }).fill(activeId);
  await click("Read history");
  await page
    .getByRole("dialog", { name: "Record history" })
    .getByText("PRODUCT_CREATED", { exact: true })
    .first()
    .waitFor();
  await capture("record-history");
  await click("Done");
  for (const width of [1440, 768, 320]) {
    await page.setViewportSize({ width, height: 850 });
    await page.emulateMedia({ colorScheme: width === 768 ? "dark" : "light", reducedMotion: "reduce" });
    await page.evaluate(
      (w) => (document.documentElement.style.fontSize = w === 320 ? "200%" : "100%"),
      width,
    );
    if (width === 320)
      await page
        .getByRole("region", { name: "Console activity" })
        .evaluate((e) => e.scrollIntoView({ block: "start" }));
    await capture("audit-" + width);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  await page.setViewportSize({ width: 1440, height: 950 });
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
  await page.emulateMedia({ forcedColors: "active" });
  await capture("audit-contrast");
  await page.emulateMedia({ forcedColors: "none" });
  await click("My account");
  await click("Change password");
  const changed = crypto.randomBytes(20).toString("hex");
  await fill("Current password", pwd);
  await fill("New password", changed);
  if(sqlite)await click("Review password change");
  // Delay delivery of the real archive review after sign-out. A developer
  // can submit Sign in before this background read has finished.
  await page.evaluate(() => {
    const send = window.fetch;
    const gate = new Promise((resolve) => (window.releaseReview = resolve));
    window.loginCount = 0;
    window.fetch = async function (path, options) {
      const action = path === "/admin" && JSON.parse(options.body).action;
      if (action === "login") window.loginCount++;
      const result = await send.apply(this, arguments);
      if (action === "archive-review") {
        window.held = true;
        await gate;
      }
      return result;
    };
  });
  await authStep("change-password", () => page
    .getByRole("dialog", { name: sqlite ? "Change password and sign out" : "Change password", exact: true })
    .getByRole("button", { name: "Change password", exact: true }).click()
  );
  await page.waitForFunction(() => window.held);
  await click("Sign in");
  await fill("Email", "fixture@example.test");
  await fill("Password", changed);
  await authStep("login", async () => {
    const signIn = page.getByRole("dialog", { name: "Sign in", exact: true });
    await signIn.getByRole("button", { name: "Sign in", exact: true }).click();
    const early = await page.evaluate(() => {
      const count = window.loginCount;
      window.releaseReview();
      return count;
    });
    assert.equal(early, 0, "Sign in raced the previous identity's archive read");
  });
  await btn("Sign out").waitFor();
  // The session header appears before this identity's history and archive checks.
  await page.getByRole("dialog", { name: "Sign in", exact: true }).waitFor({state:"hidden"});
  await btn("Read history").waitFor();
  await page.getByText(
    "To lock console activity, configure archive.json for S3 Object Lock in the private console directory.",
    { exact: true },
  ).waitFor();
  assert.equal(await page.evaluate(() => window.loginCount), 1);
  assert.deepEqual(errors, []);
  await managedService(ops, "stop");
});
