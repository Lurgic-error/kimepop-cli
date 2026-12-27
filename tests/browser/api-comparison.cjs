// A document stays in the browser. Live comparisons read only the owned
// server's verified public /docs.json, without forwarding a selected file.
const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const { chooseLocalJSON } = require("../fixtures/local-file-picker.cjs");
const { testEnvironment } = require("../../scripts/verify-gui.cjs");

async function fixture(t, runtime, live) {
  const previous = process.env;
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-api-compare-")));
  const project = path.join(root, "supply");
  const env = testEnvironment(previous, root);
  process.env = {
    ...env,
    KIMEPOP_GO: previous.KIMEPOP_GO,
    KIMEPOP_GUI_TEST_GO: previous.KIMEPOP_GUI_TEST_GO || previous.KIMEPOP_GO,
    NODE_ENV: "test",
    APP_ENV: "development",
    AUTH_MODE: "jwt",
    JWT_SECRET: randomBytes(32).toString("hex"),
    LOG_LEVEL: "silent",
    DATABASE_URL: path.join(root, "supply.db"),
    DB_DRIVER: "sqlite",
  };
  let gui, browser;
  t.after(async () => {
    await browser?.close();
    gui?.close();
    process.env = previous;
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const go = runtime === "go";
  const invoke = (cwd, ...args) =>
    execFileSync(
      go ? process.env.KIMEPOP_GO : process.execPath,
      go ? args : [require.resolve("../../bin/cli"), ...args],
      { cwd, stdio: "pipe" },
    );
  invoke(root, "new", "supply", "--db", "sqlite");
  invoke(project, "m", "ticket", "-f", "name:string!");
  if (live) {
    if (go) {
      invoke(project, "migrate", "create", "initial");
      invoke(project, "migrate", "apply");
    } else execFileSync(process.execPath, ["src/db.js", "migrate"], { cwd: project, stdio: "pipe" });
  }
  gui = await require("../../gui/server")({ port: "0", chooseFolder: async () => project });
  if (previous.CFFIXED_USER_HOME) env.CFFIXED_USER_HOME = previous.CFFIXED_USER_HOME;
  browser = await browserType.launch({ env });
  const page = await browser.newPage({ viewport: { width: 1440, height: 920 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(15000);
  const faults = [];
  const traffic = [];
  page.on("pageerror", (error) => faults.push(error.name));
  const base = "http://127.0.0.1:" + gui.address().port;
  const button = (name, owner = page) => owner.getByRole("button", { name, exact: true }).first();
  await page.goto(base);
  await button("Open project").click();
  await button("Choose folder…").click();
  await button("Review changes").waitFor();
  const hash = new URL(page.url()).hash;
  const view = (id) => page.goto(base + "/?view=" + id + hash);
  async function start() {
    await view("server");
    await button("Start server").click();
    await button("Start server", page.locator("dialog[open]")).click();
    const link = page.getByRole("link", { name: "Swagger UI", exact: true });
    await link.waitFor({ timeout: 100000 });
    const url = new URL(await link.getAttribute("href"));
    assert.match(url.origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    const response = await fetch(url.origin + "/docs.json", { redirect: "error" });
    assert.equal(response.status, 200);
    return response.text();
  }
  const swagger = live ? await start() : null;
  await view("docs");
  await page.locator("#startup").waitFor({ state: "detached", timeout: 30000 });
  const filter = page.getByLabel("Search Generated routes", { exact: true });
  await filter.fill("tickets");
  const launch = button("Compare OpenAPI");
  assert.equal(
    await launch.count(),
    1,
    "Developers need OpenAPI comparison beside their generated documentation",
  );
  const dialog = page.getByRole("dialog", { name: "Compare OpenAPI" });
  page.on("request", (req) => {
    if (req.postData()?.includes("baseline-no-upload")) traffic.push("sent an input");
    if (new URL(req.url()).origin !== base) traffic.push("external request");
  });
  await launch.press("Enter");
  await dialog.waitFor();
  const file = (target, content, name) => {
    const input = dialog.getByLabel(target + " OpenAPI file", { exact: true });
    if (name) {
      const trigger = dialog.getByRole("button", {
        name: new RegExp("^(Choose|Replace) file for " + target.toLowerCase() + " version$"),
      });
      return chooseLocalJSON(t, page, trigger, input, name, content);
    }
    return input.setInputFiles({
      name: target.toLowerCase() + ".json",
      mimeType: "application/json",
      buffer: Buffer.from(content),
    });
  };
  const capture = async (suffix) => {
    if (env.KP_EVIDENCE)
      await page.screenshot({
        path: path.join(env.KP_EVIDENCE, "api-compare-" + runtime + "-" + suffix + ".png"),
      });
  };
  const close = async () => {
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    assert.equal(await filter.inputValue(), "tickets");
    assert.ok(await launch.evaluate((el) => el === document.activeElement));
    assert.deepEqual(faults, []);
    assert.deepEqual(traffic, []);
    assert.equal(
      await page.evaluate(() =>
        [JSON.stringify(history.state), JSON.stringify(localStorage), JSON.stringify(sessionStorage)].some(
          (x) => x.includes("baseline-no-upload"),
        ),
      ),
      false,
    );
  };
  return { page, button, dialog, file, close, capture, swagger };
}

test(
  "API comparison keeps both files private, clears stale rows and returns to the filtered route list",
  { timeout: 165000 },
  async (t) => {
    const { page, button, dialog, file, close, capture } = await fixture(t, "go", false);
    const version = {
      openapi: "3.0.3",
      info: { title: "baseline-no-upload", version: "1" },
      paths: {
        "/older": { get: { operationId: "prior" } },
        "/items": { get: { "x-permission": "read" } },
      },
    };
    const before = JSON.stringify(version);
    const after = JSON.stringify({
      ...version,
      paths: { "/added": { post: {} }, "/items": { get: { "x-permission": "approve" } } },
    });
    assert.equal(await button("Use running service", dialog).count(), 0);
    await file("Previous", before, "previous-version-for-a-long-project-name.json");
    await file("Current", after, "current.json");
    const results = dialog.getByRole("region", { name: "Contract changes" });
    await results.getByText("GET /older", { exact: true }).waitFor();
    assert.doesNotMatch(await dialog.locator(".api-outcome").innerText(), /Comparing contracts/);
    for (const value of ["Removed", "Changed", "Added", "GET /items", "POST /added"])
      assert.equal(await results.getByText(value, { exact: true }).count(), 1);
    assert.equal(await dialog.getByText("baseline-no-upload").count(), 0);
    await button("Change", results).click();
    assert.equal(await results.locator("th[aria-sort]").getAttribute("aria-sort"), "ascending");
    assert.match(await results.locator("tbody tr").first().textContent(), /Added/);
    await capture("light");
    const search = dialog.getByLabel("Search Contract changes");
    await search.fill("no-such-operation");
    await results.getByText(/No matching results/).waitFor();
    await search.fill("");
    await page.emulateMedia({ forcedColors: "active", reducedMotion: "reduce" });
    await dialog.locator("summary").press("Enter");
    assert.ok(await dialog.getByText(/Node.js permission notes/).isVisible());
    await capture("contrast");
    await dialog.locator("summary").press("Enter");
    await page.emulateMedia({ forcedColors: "none" });
    for (const [width, height] of [
      [768, 820],
      [320, 660],
    ]) {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme: "dark" });
      if (width === 320) await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
      if (width === 768)
        assert.ok(
          await dialog
            .getByRole("heading", { name: /Contract changes/ })
            .evaluate((h) => h.clientHeight < parseFloat(getComputedStyle(h).fontSize) * 1.8),
        );
      await results.scrollIntoViewIfNeeded();
      assert.deepEqual(
        await dialog.evaluate((d) =>
          [d, ...d.querySelectorAll(".body, .adm-table")].every((n) => n.scrollWidth <= n.clientWidth + 1),
        ),
        true,
      );
      await capture("dark-" + width);
    }
    await file("Current", "\uFEFF" + after);
    await dialog.getByRole("alert").filter({ hasText: /./ }).waitFor();
    assert.equal(await results.count(), 0);
    await file("Current", Buffer.alloc((8 << 20) + 1));
    await dialog.getByText(/Choose a JSON file up to 8 MiB/).waitFor();
    await file("Current", '{"openapi":"3.0.0","paths":{},"paths":{}}');
    await dialog.getByText(/duplicate or ambiguous/).waitFor();
    await dialog.getByRole("alert").filter({ hasText: /./ }).waitFor();
    assert.equal(await results.count(), 0);
    await file("Current", before);
    await dialog.getByText(/No changes detected/).waitFor();
    assert.equal(await dialog.getByRole("alert").filter({ hasText: /./ }).count(), 0);
    await button("Remove current file", dialog).click();
    assert.equal(await dialog.getByText(/No changes detected/).count(), 0);
    assert.ok(
      await dialog.getByText("previous-version-for-a-long-project-name.json", { exact: true }).isVisible(),
    );
    await close();
  },
);

for (const runtime of ["go", "node"])
  test(
    runtime + " compares the actual managed service contract and never sends a baseline",
    { skip: process.env.KP_OPERATIONS_LIVE !== "1", timeout: 240000 },
    async (t) => {
      const { page, button, dialog, file, close, capture, swagger } = await fixture(t, runtime, true);
      await file("Previous", swagger);
      const read = page.waitForResponse(
        (r) => r.url().endsWith("/admin") && r.request().postDataJSON().action === "readOpenAPI",
      );
      await button("Use running service", dialog).click();
      const response = await read;
      assert.equal(response.status(), 200);
      assert.deepEqual(JSON.parse((await response.json()).document), JSON.parse(swagger));
      await dialog.getByText(/No changes detected/).waitFor();
      const old = JSON.parse(swagger);
      old.paths["/baseline-no-upload"] = { put: {} };
      await file("Previous", JSON.stringify(old));
      await dialog.getByText("PUT /baseline-no-upload", { exact: true }).waitFor();
      await capture("service");
      // Simulate stale project and tab selections at the normal read boundary.
      for (const changed of [
        { revision: "outdated" },
        { archiveScope: "outdated" },
        { url: "https://example.invalid/" },
      ]) {
        await page.route(
          "**/admin",
          (route) => {
            const data = route.request().postDataJSON();
            return route.continue({ postData: JSON.stringify({ ...data, ...changed }) });
          },
          { times: 1 },
        );
        const rejected = page.waitForResponse(
          (r) => r.url().endsWith("/admin") && r.request().postDataJSON().action === "readOpenAPI",
        );
        await button("Use running service", dialog).click();
        assert.equal((await rejected).ok(), false);
        await dialog.getByText(/Could not verify this service/).waitFor();
        assert.equal(await dialog.getByText("PUT /baseline-no-upload", { exact: true }).count(), 0);
        assert.equal(await dialog.getByText("previous.json", { exact: true }).count(), 1);
      }
      await button("Use running service", dialog).click();
      await dialog.getByText("PUT /baseline-no-upload", { exact: true }).waitFor();
      // Hold a normal public read after it reaches the server. Selecting a
      // newer file supersedes it immediately, including the progress text.
      let resume, ready;
      const held = new Promise((resolve) => {
        resume = resolve;
      });
      const captured = new Promise((resolve) => {
        ready = resolve;
      });
      await page.route(
        "**/admin",
        async (route) => {
          const fresh = await route.fetch();
          ready();
          await held;
          await route.fulfill({ response: fresh });
        },
        { times: 1 },
      );
      await button("Use running service", dialog).click();
      await captured;
      const delayed = page.waitForResponse((r) => r.url().endsWith("/admin"));
      await file("Current", JSON.stringify(old), "latest.json");
      await dialog.getByText(/No changes detected/).waitFor();
      const pending = await dialog.getByText(/Reading the running service/).count();
      resume();
      await delayed;
      assert.equal(pending, 0);
      assert.ok(await dialog.getByText("latest.json", { exact: true }).isVisible());
      assert.equal(await dialog.getByText("PUT /baseline-no-upload", { exact: true }).count(), 0);
      await close();
    },
  );
