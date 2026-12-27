const test = require("node:test"),
  assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { chromium } = require("playwright"),
  { execFileSync } = require("node:child_process");
const gui = require("../../gui/server");

// Creating, applying and verifying a baseline starts separate CLI processes.
// Give the real request its own budget, then check the UI at normal speed.
async function initialize(page, click, database) {
  const [response] = await Promise.all([
    page.waitForResponse(
      (r) => r.url().endsWith("/database") && r.request().postDataJSON()?.action === "commit",
      { timeout: 90000 },
    ),
    click("Initialize " + database),
  ]);
  assert.equal(response.status(), 200);
  const receipt = await response.json();
  assert.equal(receipt.operation, "initialize");
  assert.equal(receipt.status, "complete");
  await page.getByText("Database initialized", { exact: true }).waitFor();
}

test("console profiles, settings, initialization, backup and separate restore", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-data-ui-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  process.env.KIMEPOP_GUI_HOME = dir + "/private";
  const root = dir + "/ledger";
  const run = (cwd, ...args) =>
    execFileSync(process.env.KIMEPOP_GO || "kimepop-go", args, { cwd, stdio: "pipe" });
  run(dir, "new", "ledger", "--db", "sqlite");
  run(root, "m", "item", "-f", "name:string!");
  const server = await gui({ port: "0", chooseFolder: async () => root });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 940 } });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const click = (name) => page.getByRole("button", { name, exact: true }).first().click();
  const find = (name) => page.getByText(name, { exact: false }).first().waitFor();
  const fill = (name, value) => page.getByLabel(name, { exact: true }).fill(value);
  const shot = async (label) => {
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: process.env.KP_EVIDENCE + "/" + label + ".png" });
  };
  await page.goto("http://127.0.0.1:" + server.address().port + "/");
  await click("Open project");
  await page.getByRole("button", { name: "Choose folder…", exact: true }).first().click({ timeout: 30000 });
  await click("Console");
  await click("Environment");
  await fill("JWT issuer", "fixture-issuer");
  await page.goBack();
  await click("Keep editing");
  assert.match(page.url(), /view=environment/);
  assert.equal(await page.getByLabel("JWT issuer", { exact: true }).inputValue(), "fixture-issuer");
  await click("Console");
  await click("Keep editing");
  await click("Review settings");
  await click("Save settings");
  await find("Settings saved");
  await click("Console");
  await click("Service architecture");
  const started = Date.now();
  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: 90000 }),
    page.waitForResponse(r => r.url().endsWith("/identity"), { timeout: 90000 })
      .then(r => assert.equal(r.status(), 200, "the reviewed identity archive must build")),
    click("Export standalone IAM"),
  ]);
  t.diagnostic("Standalone IAM archive received in " + (Date.now() - started) + " ms");
  const zip = require("fflate").unzipSync(fs.readFileSync(await download.path()));
  assert.ok(
    JSON.parse(Buffer.from(zip["identity/.kimepop/consumer-permissions.json"])).includes("item:read"),
  );
  await page.keyboard.press("Escape");
  await click("Console");
  await click("Migrations & backfills");
  await click("Initialize database");
  await initialize(page, click, "app.db");
  assert(fs.existsSync(root + "/app.db"));
  await click("Console");
  await click("Database connections");
  await click("Add connection");
  await fill("Connection name", "Development");
  await fill("Database file", "app.db");
  await click("Test and activate");
  await find("Development");
  await shot("profiles");
  await click("Console");
  await click("Backups & restore");
  await click("Create backup");
  await click("Back up app.db");
  await find("Backup verified");
  await click("Restore copy");
  await fill("New database name", "rehearsal");
  await click("Review restore");
  await click("Restore rehearsal");
  await find("Restored rehearsal");
  await shot("restore");
  await page.emulateMedia({ colorScheme: "dark" });
  await page.setViewportSize({ width: 320, height: 640 });
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await page.waitForTimeout(350);
  await shot("restore-dark-320");
  assert(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
  assert.deepEqual(errors, []);
});

test("create a sibling service with its own draft, without changing the open project", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-sibling-ui-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  process.env.KIMEPOP_GUI_HOME = dir + "/private";
  const root = dir + "/ledger";
  execFileSync(process.execPath, [require.resolve("../../bin/cli"), "new", "ledger", "--db", "sqlite"], {
    cwd: dir,
    stdio: "pipe",
  });
  const server = await gui({ port: "0", chooseFolder: async () => root });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  const click = (name) => page.getByRole("button", { name, exact: true }).first().click();
  await page.goto("http://127.0.0.1:" + server.address().port + "/?view=services");
  await click("Open project");
  await page.getByRole("button", { name: "Choose folder…", exact: true }).first().click({ timeout: 30000 });
  await click("Create service");
  const main = page.url();
  const starter = await page.evaluate(() => localStorage.getItem("kimepop.design.1"));
  await page.getByLabel("Service name", { exact: true }).fill("billing");
  await page.getByLabel("First module", { exact: true }).fill("invoice");
  await click("Continue");
  assert.equal(await page.getByRole("button", { name: "External", exact: true }).getAttribute("aria-pressed"), "true");
  await click("Continue");
  await page.locator(".pf-summary").getByText("invoice", { exact: true }).waitFor();
  const waiting = page.context().waitForEvent("page", { timeout: 6000 });
  await click("Open service draft");
  const editor = await waiting;
  editor.setDefaultTimeout(15000);
  await editor.locator("h1", { hasText: "invoice" }).waitFor();
  assert.equal(page.url(), main);
  assert.equal(new URL(editor.url()).hash, "");
  await editor.reload();
  await editor.locator("h1", { hasText: "invoice" }).waitFor();
  const download = editor.waitForEvent("download");
  await editor.getByRole("button", { name: "Generate project" }).click();
  const files = require("fflate").unzipSync(fs.readFileSync(await (await download).path()));
  assert(files["billing/src/modules/invoice/invoice.spec.js"]);
  assert.equal(fs.existsSync(root + "/src/modules/invoice"), false);
  assert.equal(await page.evaluate(() => localStorage.getItem("kimepop.design.1")), starter);
});

test("account policy review persists session limits and enables MFA without returning the key", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-policy-ui-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  process.env.KIMEPOP_GUI_HOME = dir + "/private";
  const root = dir + "/issuer";
  const run = (cwd, ...args) =>
    execFileSync(process.env.KIMEPOP_GO || "kimepop-go", args, { cwd, stdio: "pipe" });
  run(dir, "new", "issuer", "--db", "sqlite");
  run(root, "add-iam");
  const host = await gui({ port: "0", chooseFolder: async () => root });
  t.after(() => host.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 950 } });
  page.setDefaultTimeout(5000);
  const click = (name) => page.getByRole("button", { name, exact: true }).first().click();
  await page.goto("http://127.0.0.1:" + host.address().port + "/");
  await click("Open project");
  await page.getByRole("button", { name: "Choose folder…", exact: true }).first().click({ timeout: 30000 });
  await click("Console");
  await click("Environment");
  await page.getByRole("checkbox", { name: "Enable account policy" }).check({ force: true });
  await page.getByLabel("Concurrent sessions", { exact: true }).fill("4");
  await page.getByRole("checkbox", { name: "Enable authenticator enrollment" }).check({ force: true });
  await click("Review settings");
  assert.match(await page.getByRole("dialog").innerText(), /sign in again/);
  await click("Save settings");
  await page.getByText("Settings saved", { exact: true }).waitFor();
  await page.reload();
  assert.equal(await page.getByLabel("Concurrent sessions", { exact: true }).inputValue(), "4");
  assert.ok(await page.getByRole("checkbox", { name: "Enable authenticator enrollment" }).isDisabled());
  const state = dir + "/private/" + fs.readdirSync(dir + "/private")[0] + "/settings.json";
  const { policy } = JSON.parse(fs.readFileSync(state));
  assert.equal(Buffer.from(policy.mfaKey, "base64").length, 32);
  assert.ok(
    !((await page.content()) + (await page.evaluate(() => JSON.stringify(localStorage)))).includes(
      policy.mfaKey,
    ),
  );
  for (const w of [1440, 320]) {
    await page.setViewportSize({ width: w, height: 900 });
    await page.emulateMedia({ colorScheme: w === 320 ? "dark" : "light", reducedMotion: "reduce" });
    await page.evaluate(
      (width) => (document.documentElement.style.fontSize = width === 320 ? "200%" : ""),
      w,
    );
    await page.getByRole("heading", {name: "Account policy", exact: true}).scrollIntoViewIfNeeded();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (process.env.KP_EVIDENCE)
      await page.screenshot({
        path: process.env.KP_EVIDENCE + "/policy-" + w + ".png",
        fullPage: w === 1440,
      });
  }
});

test("initializing a Node.js project through the console establishes a verified baseline", async (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-node-init-"));
  t.after(() => fs.rmSync(temp, { force: true, recursive: true }));
  const root = path.join(temp, "catalog");
  process.env.KIMEPOP_GUI_HOME = path.join(temp, "private");
  process.env.DATABASE_URL = "first.db";
  const run = (cwd, ...args) =>
    execFileSync(process.execPath, [require.resolve("../../bin/cli"), ...args], {
      cwd,
      encoding: "utf8",
      stdio: "pipe",
    });
  run(temp, "new", "catalog", "--db", "sqlite");
  run(root, "m", "book", "-f", "title:string!");
  const server = await gui({ port: "0", chooseFolder: async () => root });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(18000);
  await page.goto("http://127.0.0.1:" + server.address().port + "/");
  const click = (name) => page.getByRole("button", { name, exact: true }).first().click();
  for (const name of [
    "Open project",
    "Choose folder…",
    "Console",
    "Migrations & backfills",
    "Initialize database",
  ])
    await click(name);
  await initialize(page, click, "first.db");
  assert.match(run(root, "migrate", "verify"), /applied 000001-baseline/);
  const [review] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith("/fields/revision"), { timeout: 90000 }),
    click("Review schema"),
  ]);
  assert.equal(review.status(), 200);
  await page.getByText(/Revision verified/).waitFor();
  await click("Done");
  await click("Initialize database");
  await page.getByText(/Initialize an empty database only/).waitFor();
  assert.match(run(root, "migrate", "verify"), /verified/);
});
