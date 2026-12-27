const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { createHash, randomBytes, randomUUID } = require("node:crypto");
const { setTimeout: pause } = require("node:timers/promises");
const { unzipSync } = require("fflate");
const { browserType } = require("./fixture-engine.cjs");
const gui = require("../../gui/server");

const button = (scope, name) => scope.getByRole("button", { name, exact: true });
const dialog = (page) => page.locator("dialog[open]").last();

// Workspace reads and approvals recheck both generated source trees. Give
// those requests their own budget, while keeping ordinary UI waits short.
// Arm the listener before the single click, even when it navigates away.
const workspaceWait = { timeout: 60000 };
async function workspaceAction(page, action, name, issue) {
  const route = action === "open" ? "/service" : "/workspace-access";
  const [response] = await Promise.all([
    page.waitForResponse((response) => {
      const request = response.request();
      if (!response.url().endsWith(route) || request.method() !== "POST") return false;
      const body = request.postDataJSON();
      return body.name === name && body.action === (action === "open" ? undefined : action);
    }, workspaceWait),
    issue(workspaceWait),
  ]);
  assert.equal(response.status(), 200, "Workspace " + action + (name ? " for " + name : ""));
  return response;
}

// Observe the console boundary from the test process. Never pass key material
// into a page assertion, screenshot, trace or assertion diagnostic.
function observe(host, page) {
  const traffic = [];
  page.on("request", (request) => {
    if (request.method() === "POST") traffic.push(request.postData() || "");
  });
  // The /service response immediately navigates to a new document. Capture
  // the actual outbound bytes before Chromium releases the previous frame.
  host.prependListener("request", (request, response) => {
    if (request.method !== "POST") return;
    for (const method of ["write", "end"]) {
      const send = response[method];
      response[method] = function (chunk, ...rest) {
        if (typeof chunk === "string" || Buffer.isBuffer(chunk)) traffic.push(chunk);
        return send.call(this, chunk, ...rest);
      };
    }
  });
  return async (secret) => {
    const snapshot = await page.evaluate(() =>
      JSON.stringify([
        document.documentElement.outerHTML,
        Array.from(document.querySelectorAll("input, textarea"), (field) => field.value),
        location.href,
        localStorage,
        sessionStorage,
      ]),
    );
    assert.ok(
      !snapshot.includes(secret) && !traffic.join("").includes(secret),
      "Signing key escaped the host",
    );
    traffic.length = 0;
  };
}

function saved(root, name) {
  const source = fs.realpathSync(path.join(root, "services", name));
  const id = createHash("sha256").update(source).digest("hex");
  const file = path.join(process.env.KIMEPOP_GUI_HOME, id, "settings.json");
  if (!fs.existsSync(file)) return {};
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(file).mode & 0o077, 0);
    assert.equal(fs.statSync(path.dirname(file)).mode & 0o077, 0);
  }
  return JSON.parse(fs.readFileSync(file)).values;
}

async function workspace(t, issuer, consumer, driver, provision) {
  const original = { ...process.env };
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kp-workspace-access-"));
  const root = path.join(scratch, "catalog");
  let host, browser;
  t.after(async () => {
    if (browser) await browser.close();
    if (host) await new Promise((resolve) => host.close(resolve));
    fs.rmSync(scratch, { recursive: true, force: true });
    for (const key in process.env) if (!Object.hasOwn(original, key)) delete process.env[key];
    Object.assign(process.env, original);
  });
  const inherited =
    /^(JWT_|OIDC_|DB_|DATABASE_URL|MONGO_URI|AUTH_|API_PREFIX|SERVICE_|PURPOSE|ENCRYPTION_KEY|TENANT_|KIMEPOP_(IAM|ACCOUNT|TENANT|API_KEYS|AUTH|VAULT|CONSOLE_IAM|LDAP|OIDC|SESSION|FIELD_KEYS))/;
  for (const key in process.env) if (inherited.test(key)) delete process.env[key];
  Object.assign(process.env, {
    KIMEPOP_GUI_HOME: path.join(scratch, "private"),
    APP_ENV: "test",
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
  });
  // Substitute only the operating-system picker. The selected folder and both
  // generated services are real, with the regular console session checks.
  host = await gui({ port: "0", chooseFolder: async () => root });
  const origin = "http://127.0.0.1:" + host.address().port;
  const post = (route, data = {}, token = "") =>
    fetch(origin + route, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: origin, "X-Kimepop-Session": token },
      body: JSON.stringify(data),
    });
  const pkg = await post("/generate", {
    name: "catalog",
    runtime: consumer,
    database: driver,
    enterprise: false,
    iam: "standalone",
    iamRuntime: issuer,
    iamDatabase: driver,
    modules: [{ name: "product", domain: "", fields: "name:string!", statuses: "" }],
  });
  assert.equal(pkg.status, 200, "Generate workspace");
  for (const [name, bytes] of Object.entries(unzipSync(new Uint8Array(await pkg.arrayBuffer())))) {
    const file = path.resolve(scratch, name);
    assert.ok(file.startsWith(root + path.sep));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes, { mode: 0o600 });
  }
  const { services } = JSON.parse(fs.readFileSync(path.join(root, "services.json")));
  assert.equal(services.length, 2);
  for (const [name, runtime] of [
    ["identity", issuer],
    ["catalog", consumer],
  ]) {
    const service = services.find((s) => s.name === name);
    assert.equal(service.runtime, runtime);
    assert.equal(service.database, driver);
    assert.equal(Boolean(service.identity), name === "identity");
  }
  browser = await browserType.launch();
  const page = await browser.newPage({
    viewport: { width: 1440, height: 980 },
    colorScheme: issuer === "go" ? "dark" : "light",
  });
  const editor = page.locator("#editor");
  const privateCheck = observe(host, page);
  page.setDefaultTimeout(20000);
  await page.goto(origin);
  await button(page, /^Switch project · .+/).click();
  await button(page.locator(".project-picker"), "Open project").click();
  await button(page.getByRole("dialog"), "Choose folder…").click();
  await editor.getByRole("heading", { name: "Service workspace", exact: true }).waitFor();
  const session = new URLSearchParams(new URL(page.url()).hash.slice(1)).get("project");
  assert.ok(session);
  const request = async (route, data, token = session) => {
    const response = await post(route, data, token);
    assert.equal(response.status, 200, route + " " + (data?.action || ""));
    return response.json();
  };
  await workspaceAction(page, "list", undefined, (options) =>
    page.goto(origin + "/?view=workspace&task=local-sign-in#project=" + session, options),
  );
  await editor.getByRole("heading", { name: "Local sign-in", exact: true }).waitFor();
  return { root, origin, page, editor, request, privateCheck, accessPage: page.url(), driver, provision };
}

async function enroll(ws, issuer) {
  const { root, request, page, editor, privateCheck } = ws;
  const { revision } = await request("/project");
  const status = async (identity, catalog) => {
    const result = await request("/workspace-access", { action: "list", revision });
    assert.equal(result.owner, "identity");
    assert.deepEqual(Object.fromEntries(result.services.map((s) => [s.name, s.status])), {
      identity,
      catalog,
    });
  };
  await status("available", "needsIssuer");
  const setup = async (name) => {
    assert.ok(!saved(root, name).JWT_SECRET);
    const reviewed = await workspaceAction(page, "review", name, (options) =>
      button(editor, "Set up " + name).click(options),
    );
    const plan = await reviewed.json();
    assert.equal(plan.name, name);
    assert.equal(plan.owner, "identity");
    const review = dialog(page);
    assert.ok((await review.innerText()).includes(plan.issuer));
    assert.ok((await review.innerText()).includes(plan.audience));
    const trust = review.getByRole("checkbox");
    assert.equal(await trust.isChecked(), false);
    const save = button(review, "Save sign-in settings");
    assert.ok(await save.isDisabled());
    await trust.check();
    assert.ok(!saved(root, name).JWT_SECRET, "Review is read-only");
    const response = await workspaceAction(page, "apply", name, (options) => save.click(options));
    assert.equal((await response.json()).status, "saved");
    await review.waitFor({ state: "hidden" });
    await button(editor, "Continue setup for " + name).waitFor(workspaceWait);
    const values = saved(root, name);
    assert.ok(typeof values.JWT_SECRET === "string" && Buffer.byteLength(values.JWT_SECRET) >= 32);
    assert.ok(values.AUTH_MODE === "jwt" && values.JWT_AUDIENCE && values.JWT_ISSUER);
    assert.ok(values.JWT_ISSUER === plan.issuer && values.JWT_AUDIENCE === plan.audience);
    await privateCheck(values.JWT_SECRET);
    return values;
  };
  const signing = await setup("identity");
  await status("ready", "available");
  await workspaceAction(page, "list", undefined, (options) => page.reload(options));
  const target = await setup("catalog");
  for (const key of ["JWT_SECRET", "JWT_ISSUER", "JWT_AUDIENCE"]) {
    assert.ok(signing[key] === target[key], "The selected services share the reviewed " + key);
    assert.ok(signing[key] === saved(root, "identity")[key], "Enrollment changed the issuer's " + key);
  }
  await status("ready", "ready");
  await workspaceAction(page, "list", undefined, (options) => page.reload(options));
  await editor.getByRole("heading", { name: "Local sign-in", exact: true }).waitFor();
  for (const name of ["identity", "catalog"]) await button(editor, "Continue setup for " + name).waitFor();
  await privateCheck(signing.JWT_SECRET);
  if (process.env.KP_EVIDENCE)
    await page.screenshot({
      path: path.join(process.env.KP_EVIDENCE, issuer + "-" + ws.driver + "-local-sign-in.png"),
    });
  return () => privateCheck(signing.JWT_SECRET);
}

async function enter(ws, name) {
  if (ws.page.url() !== ws.accessPage)
    await workspaceAction(ws.page, "list", undefined, (options) => ws.page.goto(ws.accessPage, options));
  await workspaceAction(ws.page, "open", name, (options) =>
    button(ws.editor, "Continue setup for " + name).click(options),
  );
  await ws.editor.getByRole("heading", { name: "Set up project", exact: true }).waitFor();
  // The heading precedes the asynchronous setup read. Wait for its actual
  // checklist before inspecting the same service through the host API.
  await ws.editor.locator(".setup-row").first().waitFor();
  const target = new URL(ws.page.url());
  assert.equal(target.searchParams.get("view"), "setup");
  const session = new URLSearchParams(target.hash.slice(1)).get("project");
  assert.ok(session);
  const visit = async (view) => {
    // A fragment-only switch intentionally opens Overview. Load the saved
    // service's setup page first when moving between two identical views.
    const current = new URL(ws.page.url());
    if (current.searchParams.get("view") === view && current.hash !== "#project=" + session) {
      await ws.page.goto(ws.origin + "/?view=setup#project=" + session);
      await ws.editor.locator(".setup-row").first().waitFor();
    }
    await ws.page.goto(ws.origin + "/?view=" + view + "#project=" + session);
    assert.ok(new URL(ws.page.url()).hash === "#project=" + session);
  };
  const request = (route, data) => ws.request(route, data, session);
  const action = async (route, action, options) => {
    const { revision } = await request("/project");
    return request(route, { revision, action, ...options });
  };
  const inspect = () => action("/database", "setup");
  const service = await request("/project");
  assert.equal(service.design.name, name);
  assert.equal(service.membership.owner, "identity");
  let database = "app.db";
  if (ws.provision) {
    const profile = await ws.provision(service.design.runtime, ws.driver);
    database = profile.name;
    await visit("connections");
    await button(ws.editor, "Add connection").click();
    const form = dialog(ws.page);
    await form.getByLabel("Connection name", { exact: true }).fill("Private " + name);
    try {
      await form.getByLabel("Connection URL", { exact: true }).fill(profile.uri);
    } catch {
      throw Error("Could not enter the private fixture connection.");
    }
    await button(form, "Test and activate").click();
    await ws.editor.getByText("Connected to " + database, { exact: true }).waitFor();
  }
  const facts = await inspect();
  assert.equal(facts.auth, "jwt");
  assert.equal(facts.iam, name === "identity");
  assert.equal(facts.database, ws.provision ? "empty" : "new");
  const settings = await request("/settings", { action: "read" });
  assert.ok(settings.secrets.includes("JWT_SECRET") && !Object.hasOwn(settings.values, "JWT_SECRET"));
  assert.equal(settings.policy?.enabled, name === "identity" ? false : undefined);
  const dialogBox = dialog(ws.page);
  if (facts.iam) {
    await visit("account-policy");
    await ws.editor.getByRole("checkbox", { name: "Enable account policy" }).press("Space");
    await button(ws.editor, "Add temporary role").click();
    await dialogBox.getByLabel("Role name", { exact: true }).fill("counter");
    await dialogBox.getByLabel("Find Permissions").fill("product:read");
    await dialogBox.getByText("product:read", { exact: true }).click();
    await button(dialogBox, "Add role").click();
    await ws.editor.getByLabel("Review interval (days)").fill("1");
    await button(ws.editor, "Edit counter").scrollIntoViewIfNeeded();
    if (process.env.KP_EVIDENCE)
      await ws.page.screenshot({
        path: path.join(
          process.env.KP_EVIDENCE,
          service.design.runtime + "-" + ws.driver + "-standalone-policy.png",
        ),
      });
    await button(ws.editor, "Review settings").click();
    await button(dialogBox, "Save settings").click();
    await ws.page.getByText("Settings saved", { exact: true }).waitFor();
    assert.equal((await inspect()).policy, "configured");
  }
  await visit("migrations");
  await button(ws.editor, "Initialize database").click();
  await button(dialogBox, "Initialize " + database).click();
  await ws.page.getByText("Database initialized", { exact: true }).waitFor({ timeout: 90000 });
  const ready = await inspect();
  assert.equal(ready.database, "present");
  assert.equal(ready.accounts, facts.iam ? "empty" : "unchecked");
  return { action, visit, inspect };
}

async function credentials(ws, service, email, password, seed = false) {
  await service.visit("users");
  await button(ws.editor, seed ? "Set up administrator" : "Sign in").click();
  const form = dialog(ws.page);
  try {
    await form.getByLabel("Email", { exact: true }).fill(email);
    await form.getByLabel("Password", { exact: true }).fill(password);
  } catch {
    throw Error("The account form did not accept the fixture credentials");
  }
  await button(form, seed ? "Create administrator" : "Sign in").click();
  if (seed) await button(form, "Create first administrator").click();
  await form.waitFor({ state: "hidden", timeout: 90000 });
  if (seed) assert.equal((await service.inspect()).accounts, "present");
  else await button(ws.editor, "Sign out").waitFor();
}

async function start(ws, service) {
  await service.visit("server");
  await button(ws.editor, "Start server").click();
  await button(dialog(ws.page), "Start server").click();
  await button(ws.editor, "Stop server").waitFor({ timeout: 90000 });
  const { server } = await service.action("/operations", "status");
  assert.equal(server.status, "Running");
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(server.origin));
  return async (method, route, status, token, data) => {
    const res = await fetch(server.origin + "/api/v1/" + route, {
      method,
      redirect: "error",
      headers: { "Content-Type": "application/json", ...(token && { Authorization: "Bearer " + token }) },
      body: data && JSON.stringify(data),
    });
    const operation = method + " " + route.split("/")[0];
    if (Array.isArray(status)) assert.ok(status.includes(res.status), operation + " returned " + res.status);
    else assert.equal(res.status, status, operation);
    return (await res.json()).data;
  };
}

async function stop(service) {
  const status = async () => (await service.action("/operations", "status")).server.status;
  if ((await status()) === "Stopped") return;
  await service.action("/operations", "stop", { confirmed: true, id: randomUUID() });
  for (let i = 0; i < 80; i++) {
    if ((await status()) === "Stopped") return;
    await pause(125);
  }
  throw Error("Managed service did not stop");
}

async function verifyDelegation(iam, api, admin, login, password) {
  const recipient = "recipient@example.test";
  const approver = "approver@example.test";
  const first = password();
  const second = password();
  const { userId } = await iam("POST", "users", 201, admin, {
    email: recipient,
    fullName: "Recipient",
    password: first,
  });
  await iam("POST", "users", 201, admin, {
    email: approver,
    fullName: "Independent approver",
    password: second,
    directPermissions: ["user:approveGrant", "user:revokeGrant"],
  });
  const reviewer = await login(approver, second);
  const token = await login(recipient, first);
  // An empty array is a valid permission set. A 401 here can mask a broken
  // issuer contract, e.g. a null list in the signed token or live profile.
  const readDenied = async (token) => {
    const { permissions } = await iam("GET", "auth/me", 200, token);
    assert.ok(Array.isArray(permissions) && permissions.length === 0);
    await api("GET", "products", 403, token);
  };
  await readDenied(token);
  const { assignmentId } = await iam("POST", "auth/delegate", 200, admin, {
    userId,
    role: "counter",
    reason: "CASE-690",
    from: new Date(Date.now() - 1000).toISOString(),
    until: new Date(Date.now() + 3600000).toISOString(),
  });
  await readDenied(token);
  await iam("POST", "auth/approve-grant", 403, admin, { userId, assignmentId });
  await iam("POST", "auth/approve-grant", 200, reviewer, { userId, assignmentId });
  await readDenied(token);
  const fresh = await login(recipient, first);
  await api("GET", "products", 200, fresh);
  await api("POST", "products", 403, fresh, { name: "No write" });
  await iam("POST", "auth/revoke-grant", 200, reviewer, { userId, assignmentId });
  await readDenied(fresh);
  await readDenied(await login(recipient, first));
}

async function verifySession(ws, authority, resource, issuer) {
  const owner = "owner@example.test",
    reader = "reader@example.test";
  const password = () => randomBytes(24).toString("hex");
  const first = password(),
    second = password();
  await credentials(ws, authority, owner, first, true);
  const iam = await start(ws, authority);
  const api = await start(ws, resource);
  const login = async (email, password) =>
    (await iam("POST", "auth/login", 200, null, { email, password })).accessToken;
  const admin = await login(owner, first);
  const role = await iam("POST", "roles", 201, admin, { name: "reader", permissions: ["product:read"] });
  await iam("POST", "users", 201, admin, {
    email: reader,
    fullName: "Reader",
    roles: ["reader"],
    password: second,
  });
  const token = await login(reader, second);
  assert.ok(token && admin && token !== admin);
  // Shared signing alone must not authorize a token until the consumer has
  // connected to the actual issuer and can check its current session.
  await api("GET", "products", 401, token);
  const { issuers } = await resource.action("/admin", "describe");
  assert.equal(issuers.length, 1);
  assert.equal(issuers[0].name, "identity");
  assert.equal(issuers[0].runtime, issuer);
  assert.ok(issuers[0].address === (await authority.action("/operations", "status")).server.origin);
  await resource.visit("users");
  await button(ws.editor, "Connect IAM").click();
  await button(dialog(ws.page), "Use IAM service").click();
  await button(ws.editor, "Disconnect IAM").waitFor();
  assert.equal((await resource.inspect()).connected, true);
  await api("GET", "products", 401);
  await iam("GET", "users", 403, token);
  await api("POST", "products", 403, token, { name: "Denied" });
  await api("POST", "products", 201, admin, { name: "Allowed" });
  const items = JSON.stringify(await api("GET", "products", 200, token));
  assert.ok(items.includes("Allowed") && !items.includes("Denied"));
  const inspectProducts = async (read, create) => {
    await button(ws.editor, "My account").press("Enter");
    const account = ws.page.getByRole("dialog", { name: "My account", exact: true });
    await button(account, "Check my access").press("Enter");
    const access = ws.page.getByRole("dialog", { name: "My access", exact: true });
    await access.locator(".adm-grant-scope").getByText("catalog", { exact: true }).waitFor();
    const table = access.getByRole("region", { name: "Operation grants" });
    for (const [verb, state] of [["GET", read], ["POST", create]]) {
      const route = ws.page.getByText(verb + " /api/v1/products", { exact: true });
      await table.getByRole("row").filter({ has: route }).getByText(state, { exact: true }).waitFor();
    }
    assert.equal(await table.getByText(/\/api\/v1\/(roles|users)/).count(), 0);
    await button(access, "Done").click();
    await access.waitFor({ state: "hidden" });
    await button(account, "Done").click();
    await account.waitFor({ state: "hidden" });
  };
  await credentials(ws, resource, reader, second);
  await resource.visit("records");
  await ws.editor.getByText("Allowed", { exact: true }).first().waitFor();
  await inspectProducts("Covered", "Missing");
  for (const name of ["Add record", "Edit record"])
    assert.equal(await button(ws.editor, name).count(), 0, "A reader must not be offered " + name);
  await button(ws.editor, "View record").click();
  const details = dialog(ws.page);
  await details.waitFor();
  for (const name of ["Archive record", "Delete permanently", "Change status"])
    assert.equal(await button(details, name).count(), 0);
  await ws.page.keyboard.press("Escape");
  await details.waitFor({ state: "hidden" });
  await button(ws.editor, "Sign out").click();
  await button(ws.editor, "Sign in").waitFor();
  await iam("PATCH", "roles/" + role.roleId, 200, admin, {
    version: role.version,
    permissions: ["product:create"],
  });
  await api("GET", "products", [401, 403], token);
  await api("POST", "products", [401, 403], token, { name: "Stale" });
  const updated = await login(reader, second);
  // Separate the issuer's current grants from the consumer's live session
  // check. A 401 from either service must not pass as a permission denial.
  const { permissions } = await iam("GET", "auth/me", 200, updated);
  assert.ok(Array.isArray(permissions) && permissions.includes("product:create"));
  assert.ok(!permissions.includes("product:read"), "The issuer still grants product reads");
  await api("GET", "products", 403, updated);
  await api("POST", "products", 201, updated, { name: "New grant" });
  await credentials(ws, resource, reader, second);
  const lists = [];
  const watch = (request) => {
    if (request.url().endsWith("/admin") && request.postDataJSON()?.route === "GET /api/v1/products")
      lists.push(true);
  };
  ws.page.on("request", watch);
  await resource.visit("records");
  const message = ws.editor.getByText("Your account cannot view this list.", { exact: true });
  await message.waitFor();
  await inspectProducts("Missing", "Covered");
  assert.equal(await ws.editor.getByText("Allowed", { exact: true }).count(), 0);
  await button(ws.editor, "Add record").click();
  await details.getByLabel("name", { exact: true }).fill("Created through console");
  // A rejected request intentionally keeps the form open. Observe the
  // one submission before checking the dialog, so failures retain their status.
  const [created] = await Promise.all([
    ws.page.waitForResponse(
      (response) => {
        if (!response.url().endsWith("/admin") || response.request().method() !== "POST") return false;
        const request = response.request().postDataJSON();
        return request.action === "call" && request.route === "POST /api/v1/products";
      },
      { timeout: 60000 },
    ),
    button(details, "Create record").click(),
  ]);
  assert.equal(created.status(), 200, "Receive the console write receipt");
  const receipt = await created.json();
  assert.equal(receipt.status, 201, "Create a product with the updated role");
  assert.equal(receipt.state, "complete", "Confirm the console write");
  await details.waitFor({ state: "hidden" });
  await message.waitFor();
  ws.page.off("request", watch);
  assert.equal(lists.length, 0, "A create-only user should not trigger list requests");
  const stored = JSON.stringify(await api("GET", "products", 200, admin));
  assert.ok(stored.includes("Created through console") && stored.includes("New grant"));
  assert.ok(!stored.includes("Stale") && !stored.includes("Denied"));
  await verifyDelegation(iam, api, admin, login, password);
}

function register(driver, provision) {
  for (const [issuer, consumer] of [
    ["go", "node"],
    ["node", "go"],
  ]) {
    test(
      issuer + " issuer and " + consumer + " consumer use local sign-in on " + driver,
      // Two real builds, enrollments, restarts and policy checks share this
      // fixture. The shorter, individual readiness and request limits still apply.
      { timeout: 420000 },
      async (t) => {
        const ws = await workspace(t, issuer, consumer, driver, provision);
        const privateCheck = await enroll(ws, issuer);
        const authority = await enter(ws, "identity");
        const resource = await enter(ws, "catalog");
        try {
          await verifySession(ws, authority, resource, issuer);
          await privateCheck();
        } finally {
          try {
            await stop(resource);
          } finally {
            await stop(authority);
          }
        }
      },
    );
  }
}
if (require.main === module) register("sqlite");
module.exports = register;
