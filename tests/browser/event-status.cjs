const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const { browserType } = require("./fixture-engine.cjs");
const gui = require("../../gui/server");

// A real service project and project session, with transport failures injected
// only for the read under test. No browser notification permission is requested.
async function openProject(t) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-events-busy-"));
  const home = process.env.KIMEPOP_GUI_HOME;
  process.env.KIMEPOP_GUI_HOME = path.join(temp, "state");
  t.after(() => {
    if (home === undefined) delete process.env.KIMEPOP_GUI_HOME;
    else process.env.KIMEPOP_GUI_HOME = home;
    fs.rmSync(temp, { recursive: true, force: true });
  });
  const cli = require.resolve("../../bin/cli");
  const root = path.join(temp, "demo");
  const run = (cwd, ...args) => execFileSync(process.execPath, [cli, ...args], { cwd, stdio: "pipe" });
  run(temp, "new", "demo", "--db", "sqlite");
  run(root, "m", "ticket", "-f", "name:string!");
  const server = await gui({ port: "0", chooseFolder: async () => root });
  t.after(() => server.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1120, height: 780 } });
  const base = "http://127.0.0.1:" + server.address().port;
  const session = (
    await (
      await fetch(base + "/choose", {
        method: "POST",
        headers: { origin: base, "Content-Type": "application/json" },
        body: "{}",
      })
    ).json()
  ).session;
  assert.ok(session);
  return { page, base, session };
}

test("Events recovers a busy status read, stops on denial and leaves the subscription untouched", async (t) => {
  const { page, base, session } = await openProject(t);
  const seen = [];
  let outcome = "busy";
  await page.route("**/operations", async (route) => {
    const action = route.request().postDataJSON().action;
    seen.push(action);
    const count = seen.filter((s) => s === action).length;
    if (outcome === "denied" && action === "status")
      return route.fulfill({ status: 403, body: "Access denied by test policy." });
    if (
      (outcome === "held" && action === "status") ||
      (outcome === "busy" && count <= 2 && ["status", "desktopStatus"].includes(action))
    )
      return route.fulfill({
        status: 409,
        body: "The console is busy. Wait for the current task to finish before trying again.",
      });
    return route.continue();
  });
  const subscriptions = page.getByRole("heading", { name: "Subscriptions", exact: true });
  await Promise.all([
    page.waitForResponse(
      (r) =>
        r.url() === base + "/operations" && r.request().postDataJSON().action === "desktopStatus" && r.ok(),
      { timeout: 9000 },
    ),
    page.goto(base + "/?view=events#project=" + session),
    subscriptions.waitFor({ timeout: 7500 }),
  ]);
  assert.equal(seen.filter((s) => s === "desktopStatus").length, 3);
  assert.equal(seen.filter((s) => s === "status").length, 3);
  assert.ok(seen.every((s) => ["status", "desktopStatus"].includes(s)));
  assert.equal(await page.getByText(/Could not open notification settings/).count(), 0);
  outcome = "denied";
  seen.length = 0;
  await page.reload();
  await page.getByText("Access denied by test policy.").waitFor({ timeout: 5000 });
  assert.equal(seen.filter((s) => s === "status").length, 1);
  assert.equal(await subscriptions.count(), 0);
  outcome = "held";
  seen.length = 0;
  await page.reload();
  const button = page.getByRole("button", { name: "Check status", exact: true });
  await button.waitFor({ timeout: 8000 });
  assert.equal(seen.filter((s) => s === "status").length, 5);
  outcome = "ready";
  await button.click();
  await subscriptions.waitFor({ timeout: 6000 });
  assert.ok(seen.every((s) => ["lookup", "status", "desktopStatus"].includes(s)));
  assert.equal(seen.filter((s) => s === "status").length, 6);
});

test("Desktop settings recover from a busy host without asking for permission or replaying an action", async (t) => {
  const { page, base, session } = await openProject(t);
  const url = base + "/?view=events#project=" + session;
  const button = name => page.getByRole("button", { name, exact: true });
  const retry = button("Check settings");
  const off = page.getByText("Off in this browser", { exact: true });
  let outcome = "busy", reads = 0;
  const changed = [];
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  t.after(() => release());
  await page.addInitScript(() => {
    // Model an allowed browser with no project opt-in. Native delivery,
    // blocked permissions and revocation run separately in operations.cjs.
    window.permissionRequests = 0;
    Object.defineProperty(Notification, "permission", { get: () => "granted" });
    Notification.requestPermission = () => {
      window.permissionRequests++;
      return Promise.resolve("denied");
    };
  });
  await page.route("**/operations", async (route) => {
    const { action } = route.request().postDataJSON();
    if (action !== "desktopStatus") {
      if (action !== "status") changed.push(action);
      return route.continue();
    }
    reads++;
    if (outcome === "busy" && reads <= 5)
      return route.fulfill({ status: 409, body: "The console is busy." });
    if (outcome === "offline") return route.abort("failed");
    if (outcome === "denied") return route.fulfill({ status: 403, body: "Access denied." });
    if (outcome === "pending") await pending;
    return route.continue();
  });

  await page.goto(url);
  await button("Event settings").focus();
  await off.waitFor({ timeout: 10000 });
  assert.equal(reads, 6);
  assert.ok(await button("Event settings").evaluate(b => b === document.activeElement));
  assert.deepEqual(changed, []);
  assert.equal(await page.evaluate(() => window.permissionRequests), 0);

  outcome = "offline";
  reads = 0;
  await page.reload();
  await retry.waitFor({ timeout: 5000 });
  assert.equal(reads, 1);
  await page.getByText(/Could not reach the local console/).waitFor();
  await page.setViewportSize({ width: 320, height: 480 });
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await retry.scrollIntoViewIfNeeded();
  assert.ok(await page.locator(".ops-page").evaluate(e => e.scrollWidth <= e.clientWidth + 1));
  if (process.env.KP_EVIDENCE)
    await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "desktop-retry-320.png") });
  outcome = "denied";
  await retry.click();
  await page.getByText(/Check your access to this project/).waitFor({ timeout: 5000 });
  assert.equal(reads, 2);
  assert.equal(await off.count(), 0);

  outcome = "pending";
  await retry.press("Enter");
  const checking = page.getByRole("button", { name: "Checking settings…", exact: true });
  await checking.waitFor({ timeout: 5000 });
  assert.ok(await checking.evaluate(b => b === document.activeElement));
  assert.equal(await checking.getAttribute("aria-disabled"), "true");
  await page.keyboard.press("Enter");
  release();
  await off.waitFor({ timeout: 5000 });
  assert.equal(reads, 3);
  assert.ok(await button("Enable notifications").evaluate(b => b === document.activeElement));
  assert.deepEqual(changed, []);
  assert.equal(await page.evaluate(() => window.permissionRequests), 0);
  assert.equal(await page.evaluate(() => Object.keys(localStorage).some(k => k.startsWith("kimepop.desktop."))), false);
});
