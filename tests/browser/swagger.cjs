const test = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { execFileSync } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");

test("Node Swagger executes the documented route on the active port with the configured prefix", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-swagger-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, "inventory");
  const secret = randomBytes(36).toString("hex");
  const prefix = "/catalogue/v2";
  Object.assign(process.env, {
    AUTH_MODE: "jwt",
    JWT_SECRET: secret,
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    API_PREFIX: prefix,
    DATABASE_URL: path.join(dir, "catalog.db"),
    DB_DRIVER: "sqlite",
  });
  const cli = (cwd, ...args) =>
    execFileSync(process.execPath, [require.resolve("../../bin/cli"), ...args], { cwd, stdio: "pipe" });
  cli(dir, "new", "inventory", "--db", "sqlite");
  cli(root, "m", "product", "-f", "sku:string!");
  cli(root, "migrate", "create", "baseline");
  cli(root, "migrate", "apply");
  const { createApp } = require(path.join(root, "src/app"));
  const { connectDatabase, disconnectDatabase } = require(path.join(root, "src/db"));
  const { signAccessToken } = require(path.join(root, "src/core/iam/tokens"));
  await connectDatabase();
  t.after(disconnectDatabase);
  const server = createApp().listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const origin = "http://127.0.0.1:" + server.address().port;
  const expected = prefix + "/products";
  const doc = await (await fetch(origin + "/docs.json")).json();
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1320, height: 940 } });
  page.setDefaultTimeout(10000);
  // An older template could target a different local service. Intercept
  // before any network call and never send credentials off this origin.
  const offSite = [];
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin === origin) return route.continue();
    offSite.push(url.origin);
    return route.abort();
  });
  await page.goto(origin + "/docs");
  const authorize = page.locator(".auth-wrapper > button.authorize");
  const modal = page.locator(".dialog-ux .modal-ux");
  await authorize.press("Enter");
  await modal.locator("input").first().waitFor();
  assert.equal(await modal.getAttribute("role"), "dialog");
  assert.equal(await modal.getAttribute("aria-modal"), "true");
  assert.equal(await modal.locator("input").first().getAttribute("type"), "password");
  for (const key of ["Tab", "Tab", "Tab", "Tab", "Shift+Tab"]) {
    await page.keyboard.press(key);
    assert.ok(await modal.evaluate((node) => node.contains(document.activeElement)));
  }
  await page.keyboard.press("Escape");
  await modal.waitFor({ state: "detached" });
  assert.ok(await authorize.evaluate((button) => button === document.activeElement));
  const list = page.locator('.opblock-get:has(.opblock-summary-path[data-path$="/products"])');
  await list.locator(".opblock-summary-control").click();
  await list.getByRole("button", { name: "Try it out", exact: true }).click();
  const execute = list.getByRole("button", { name: "Execute", exact: true });
  const request = page.waitForRequest((req) => new URL(req.url()).pathname.endsWith("/products"));
  await execute.click();
  const url = new URL((await request).url());
  assert.equal(url.origin, origin);
  assert.equal(url.pathname, expected);
  assert.ok(doc.paths[expected]);
  assert.equal(Object.keys(doc.paths).some((route) => route.startsWith("/api/v1/")), false);
  assert.equal((await (await request).response()).status(), 401);
  async function checkLayout(width, colorScheme, textSize = 100) {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    // matchMedia emits its change after emulation is acknowledged. Wait
    // for the explorer itself to apply the requested theme before sampling.
    await page.waitForFunction(
      scheme => document.documentElement.dataset.kpTheme === scheme,
      colorScheme,
      { timeout: 5000 },
    );
    await page.evaluate((size) => { document.documentElement.style.fontSize = size + "%"; }, textSize);
    const style = await page.locator(".swagger-ui").first().evaluate((el) => ({
      theme: getComputedStyle(el).getPropertyValue("--ink").trim(),
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    }));
    assert.ok(style.theme, "Swagger must load the local explorer stylesheet");
    assert.ok(style.overflow <= 1, "the execution panel must fit at " + width + "px");
    return style.theme;
  }
  const light = await checkLayout(1320, "light");
  if (process.env.KP_EVIDENCE)
    await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "swagger-node-public.png") });
  const dark = await checkLayout(768, "dark");
  assert.notEqual(dark, light);
  if (process.env.KP_EVIDENCE)
    await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "swagger-node-dark.png") });
  await checkLayout(320, "light", 200);
  if (process.env.KP_EVIDENCE)
    await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "swagger-node-narrow.png") });
  await checkLayout(1320, "light");
  for (const [permissions, status] of [[["order:read"], 403], [["product:read"], 200]]) {
    const token = signAccessToken({ userId: "synthetic-reader", permissions }, { secret });
    await page.evaluate((value) => window.ui.preauthorizeApiKey("bearerAuth", value), token);
    const next = page.waitForResponse((res) => new URL(res.url()).pathname === expected);
    await execute.click();
    assert.equal((await next).status(), status);
    await list.locator(".kp-request-status").filter({ hasText: String(status) }).waitFor();
    // Return a boolean. A failing assertion must not expose the credential.
    assert.ok(await list.evaluate((node, value) =>
      node.querySelector("pre.curl")?.textContent.includes("[redacted]") &&
      !node.innerHTML.includes(value) &&
      !JSON.stringify(localStorage).includes(value) &&
      !JSON.stringify(sessionStorage).includes(value), token));
  }
  await authorize.click();
  await modal.getByRole("button", { name: "Remove authorization" }).click();
  await modal.locator("input").first().waitFor();
  assert.equal(await modal.evaluate((node) => node.querySelector("input").value.length), 0);
  await modal.locator(".btn-done").click();
  const create = page.locator('.opblock-post:has(.opblock-summary-path[data-path$="/products"])');
  await create.locator(".opblock-summary-control").click();
  await create.getByRole("button", { name: "Try it out", exact: true }).click();
  const body = create.getByRole("textbox", { name: "Request body", exact: true });
  let writes = 0;
  page.on("request", (r) => {
    if (r.method() === "POST" && new URL(r.url()).pathname === expected) writes++;
  });
  await body.fill("{");
  await create.getByRole("button", { name: "Execute", exact: true }).click();
  await create.locator(".kp-json-error").waitFor();
  assert.equal(await body.getAttribute("aria-invalid"), "true");
  assert.equal(await body.inputValue(), "{");
  const tabs = create.locator(".opblock-section-request-body").getByRole("tab");
  await tabs.nth(1).click();
  await create.getByRole("button", { name: "Execute", exact: true }).click();
  await create.locator(".kp-json-error").waitFor();
  assert.ok(await body.evaluate((input) => input === document.activeElement));
  assert.equal(await body.inputValue(), "{");
  const draft = JSON.stringify({ sku: "untouched" });
  await body.fill(draft);
  assert.equal(await body.getAttribute("aria-invalid"), null);
  await tabs.first().press("ArrowRight");
  assert.equal(await tabs.nth(1).getAttribute("aria-selected"), "true");
  await tabs.nth(1).press("ArrowLeft");
  assert.equal(await body.inputValue(), draft);
  assert.equal(writes, 0);
  assert.deepEqual(offSite, []);
});
