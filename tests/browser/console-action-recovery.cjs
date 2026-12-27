const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { unzipSync } = require("fflate");
const { project, open, isolate } = require("./fixture-admin-actions.cjs");
const { browserType } = require("./fixture-engine.cjs");
const serve = require("../../gui/server");
const limits = { timeout: 180000 };

test(
  "unknown tools return to Console, example cancellation leaves the draft intact and Generate ZIP downloads the project",
  limits,
  async (t) => {
    isolate(t);
    const server = await serve({ port: "0" });
    t.after(() => server.close());
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({
      viewport: { width: 768, height: 915 },
      colorScheme: "dark",
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(18000);
    const origin = "http://127.0.0.1:" + server.address().port;
    const errors = [];
    let generations = 0;
    page.on("pageerror", (error) => errors.push(error.name));
    page.on("request", (r) => {
      if (new URL(r.url()).pathname === "/generate") generations++;
    });
    const main = page.locator("#editor");
    const button = (name, scope = main) => scope.getByRole("button", { name, exact: true });
    await page.goto(origin + "/?view=missing-console-route");
    const panel = main
      .locator("section")
      .filter({ has: page.getByRole("heading", { name: "Unknown page", exact: true }) });
    await button("Console", panel).press("Enter");
    await page.waitForURL((url) => url.searchParams.get("view") === "console");
    await main.locator('[data-view="services"]').first().click();
    await button("Examples").press("Enter");
    const examples = page.getByRole("dialog", { name: "Service examples" });
    await button("Open copy", examples).waitFor();
    await button("Cancel", examples).click();
    await examples.waitFor({ state: "hidden" });
    assert.equal(generations, 0);
    assert.equal(page.context().pages().length, 1);
    await page.goto(origin + "/?view=records");
    // Read the binary at the HTTP boundary. Chromium's diagnostic response
    // body for a Blob download need not retain the original bytes.
    let archive;
    await page.route("**/generate", async (request) => {
      const result = await request.fetch({ timeout: 85000, maxRetries: 0 });
      assert.equal(result.status(), 200);
      archive = await result.body();
      await request.fulfill({ response: result });
    });
    const [download, response] = await Promise.all([
      page.waitForEvent("download", { timeout: 85000 }),
      page.waitForResponse((r) => r.url().endsWith("/generate"), { timeout: 85000 }),
      button("Generate ZIP").press("Enter"),
    ]);
    assert.equal(response.status(), 200);
    const bytes = fs.readFileSync(await download.path());
    assert.ok(bytes.equals(archive), "Downloaded bytes must match the generated archive");
    const files = Object.keys(unzipSync(bytes));
    assert.ok(files.some((f) => f.endsWith("/go.mod") || f.endsWith("/package.json")));
    const request = response.request().postDataJSON();
    assert.ok(
      request.modules.length > 0 &&
        request.modules.every((m) =>
          files.some((f) => f.toLowerCase().includes("/" + m.name.toLowerCase() + "/")),
        ),
    );
    assert.equal(generations, 1);
    assert.deepEqual(errors, []);
    await download.delete();
  },
);

test(
  "a failed tool import can reload the same service and preview adding IAM without touching authored files",
  limits,
  async (t) => {
    const { root, run } = project(t, "node");
    run("m", "product", "-f", "name:string!");
    const readme = path.join(root, "README.md");
    fs.writeFileSync(readme, "Fixture-owned notes");
    const { page, main, route, click, button, post, form } = await open(t, root);
    const original = await post("admin", "describe");
    assert.ok(!original.iam);
    let ignored = 0;
    await page.route(/\/privacy\.js(\?|$)/, (request) => {
      if (ignored === 0) {
        ignored++;
        return request.abort("failed");
      }
      return request.continue();
    });
    await route("privacy");
    await main
      .getByText("Could not open this tool. Check the local builder and reload.", { exact: true })
      .waitFor();
    const source = page.url();
    await button("Reload", main).press("Enter");
    await main.getByRole("heading", { name: /Saved fields/ }).waitFor();
    assert.equal(page.url(), source);
    assert.equal(ignored, 1);
    await route("services");
    await click("Add IAM module", main);
    await button("Apply changes", form).waitFor({ timeout: 70000 });
    assert.match(await form.innerText(), /users|sessions/i);
    await page.keyboard.press("Escape");
    await form.waitFor({ state: "hidden" });
    const after = await post("admin", "describe");
    assert.equal(after.revision, original.revision);
    assert.ok(!after.iam && !fs.existsSync(path.join(root, "src/modules/users")));
    assert.equal(fs.readFileSync(readme, "utf8"), "Fixture-owned notes");
  },
);

test("embedded identity management opens the users and roles of this exact service", limits, async (t) => {
  const { root, run } = project(t);
  run("add-iam");
  const { page, main, route, button, back, post } = await open(t, root);
  const { iam, revision } = await post("admin", "describe");
  assert.ok(iam);
  await route("services");
  for (const view of ["users", "roles"]) {
    const control = button("Manage " + view, main);
    await control.press("Enter");
    await page.waitForURL((url) => url.searchParams.get("view") === view);
    await button("Set up administrator", main).waitFor();
    assert.equal((await post("admin", "describe")).revision, revision);
    assert.equal(await button("Add IAM module", main).count(), 0);
    await back("services");
    await control.waitFor();
  }
});
