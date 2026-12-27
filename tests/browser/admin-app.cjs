// The harness serves only the generated static assets. /api requests reach
// the generated, authenticated service and its own disposable SQLite database.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path");
const { execFileSync } = require("node:child_process");
const { browserType } = require("./fixture-engine.cjs");
const { service } = require("../fixtures/workflow-service.cjs");
const setup = require("../fixtures/admin-app.cjs");

for (const runtime of ["go", "node"]) {
  test(runtime + " administration with a generated SQLite service", async (t) => {
    const { request, root, env, design, server } = await service(t, runtime, (m) => {
      setup(m);
      m.fields.push(
        { name: "price", type: "decimal", arg: "18,2", required: false, array: false },
        { name: "issuedAt", type: "timestamp", arg: "", required: false, array: false },
      );
    });
    const base = server.origin();
    const output = path.join(root, "admin");
    const source = path.join(root, "sample.json");
    fs.writeFileSync(source, JSON.stringify(design));
    execFileSync(process.execPath, [require.resolve("../../bin/cli"), "build-admin", source, output], {
      stdio: "pipe",
    });
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1320, height: 860 } });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route(base + "/admin/*", (route) => {
      const file = path.basename(new URL(route.request().url()).pathname);
      assert.ok(fs.readdirSync(output).includes(file));
      return route.fulfill({ path: path.join(output, file) });
    });
    const signIn = async (permissions = ["claim:*"]) => {
      const token = require("jsonwebtoken").sign({ userId: "maker", permissions }, env.JWT_SECRET, {
        expiresIn: "4m",
      });
      await page.locator("#access input").fill(token);
      await page.locator("#access button").click();
    };
    const create = page.locator("#create");
    const title = page.locator("#editor").getByLabel("Title (required)");
    const quantity = page.locator("#editor").getByLabel("Quantity (required)");
    const pick = async (control, label) => {
      await control.click();
      await page.getByRole("option", { name: label, exact: true }).click();
    };
    const click = (name) => page.getByRole("button", { name, exact: true }).click();
    const reflow = async (width, text = "100%", state = "register") => {
      await page.setViewportSize({ width, height: 670 });
      await page.evaluate((size) => (document.documentElement.style.fontSize = size), text);
      const ok = await page.evaluate(() =>
        [document.documentElement, ...document.querySelectorAll("dialog[open]")].every(
          (e) => e.scrollWidth <= e.clientWidth + 1,
        ),
      );
      assert.ok(ok, width + "px at " + text);
      if (process.env.KP_EVIDENCE)
        await page.screenshot({
          path: path.join(
            process.env.KP_EVIDENCE,
            runtime + "-" + state + "-" + width + "-" + text.replace("%", "") + ".png",
          ),
        });
    };
    await page.goto(base + "/admin/index.html");
    await signIn();
    await create.click();
    await title.fill("Distribution case");
    await quantity.fill("10");
    await page.locator("#editor").getByLabel("Price").fill("1280.05");
    await page.locator("#editor").getByLabel("Issued At").fill("2026-05-02T22:30:00Z");
    await pick(page.locator("#editor .picker > button"), "Yes");
    await click("Save");
    await page.locator("#results td button").waitFor();
    const own = await request("maker", "GET");
    assert.equal(own.data.length, 1);
    const id = own.data[0].claimId;
    assert.equal(own.data[0].title, "Distribution case");
    assert.equal(own.data[0].verified, true);
    assert.equal((await request("other", "GET")).data.length, 0);
    await reflow(1320);
    await click("Design form");
    await page.getByLabel("Label for evidence").fill("Review notes");
    const row = page.locator(".layout-row").filter({ hasText: "Label for evidence" });
    await pick(row.getByRole("button", { name: /Component/ }), "Paragraph");
    await pick(row.getByRole("button", { name: /Show input/ }), "verified is true");
    await row.getByLabel("Show column").uncheck();
    await click("Move evidence up");
    const stored = await page.getByLabel("Reusable layout for layout.json").inputValue();
    assert.equal(JSON.parse(stored).claims[1].label, "Review notes");
    assert.doesNotMatch(stored, /Distribution case|accessToken/);
    await reflow(790, "100%", "designer");
    await page.emulateMedia({ colorScheme: "dark" });
    await reflow(320, "200%", "designer");
    await click("Apply layout");
    const open = page.locator("#results td button");
    await open.click();
    const notes = page.locator("#editor").getByLabel("Review notes");
    await notes.fill("Follow up");
    await reflow(320, "200%", "editor");
    const picker = page.locator("#editor .picker > button");
    await picker.press("Enter");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Escape");
    assert.ok(await picker.evaluate((n) => document.activeElement === n));
    await pick(picker, "No");
    assert.equal(await notes.isVisible(), false);
    await pick(picker, "Yes");
    assert.equal(await notes.inputValue(), "Follow up");
    await click("Save");
    await open.waitFor();
    const read = async () => (await request("maker", "GET", "/" + id)).data;
    assert.equal((await read()).evidence, "Follow up");
    assert.equal((await read()).version, 2);
    await reflow(1230);
    await click("Add condition");
    await page.locator(".query-line input").fill("Distribution case");
    await click("Add condition");
    await page.locator(".query-line input").last().fill("Another record");
    await click("Apply query");
    assert.equal(await open.count(), 0);
    await click("Any");
    await click("Apply query");
    assert.equal(await open.count(), 1);
    assert.equal(
      await page.getByRole("button", { name: "Any", exact: true }).getAttribute("aria-pressed"),
      "true",
    );
    await pick(page.getByRole("button", { name: /Sort by/ }), "Quantity");
    await click("Apply query");
    await page.locator(".skip").focus();
    await page.keyboard.press("Enter");
    assert.ok(await page.locator("main").evaluate((n) => document.activeElement === n));
    await open.click();
    await title.fill("Updated");
    page.once("dialog", (d) => d.dismiss());
    await page.keyboard.press("Escape");
    assert.equal(await title.inputValue(), "Updated");
    await click("Reset");
    assert.equal(await title.inputValue(), "Distribution case");
    await click("Close");
    assert.ok(await open.evaluate((n) => document.activeElement === n));
    // A crossed response must never choose the first accessible record.
    await page.route(
      base + "/api/v1/claims/" + id,
      (route) => route.fulfill({ json: { data: { claimId: "wrong", version: 1, title: "Other record" } } }),
      { times: 1 },
    );
    await open.click();
    await page.getByText(/Could not verify this record/).waitFor();
    assert.ok(!(await title.isVisible()));
    await open.click();
    await title.fill("New title");
    assert.equal((await request("maker", "PATCH", "/" + id, { quantity: 3, version: 2 })).code, 200);
    await click("Save");
    await page.locator("#editor [role=alert]").waitFor();
    assert.equal((await read()).title, "Distribution case");
    assert.equal((await read()).quantity, 3);
    assert.equal(await title.inputValue(), "New title");
    page.once("dialog", (d) => d.accept());
    await click("Close");
    await click("Sign out");
    await signIn(["claim:read"]);
    await open.click();
    await title.fill("Forbidden");
    await click("Save");
    await page.getByText("You do not have permission for this operation.").waitFor();
    assert.equal(await title.inputValue(), "Forbidden");
    assert.equal((await read()).version, 3);
    page.once("dialog", (d) => d.accept());
    await click("Close");
    await click("Sign out");
    await signIn();
    await open.click();
    await title.fill("Saved despite interruption");
    let attempts = 0;
    await page.route(base + "/api/v1/claims/" + id, async (route) => {
      if (route.request().method() !== "PATCH") return route.continue();
      attempts++;
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      await route.abort();
    });
    await click("Save");
    await page.getByText(/Save outcome unknown/).waitFor();
    page.once("dialog", (d) => d.accept());
    await page.reload();
    await signIn();
    await page.locator("#pending").waitFor();
    assert.ok(await create.isDisabled());
    assert.equal((await read()).version, 4);
    assert.equal(attempts, 1);
    assert.equal((await read()).title, "Saved despite interruption");
    page.once("dialog", (d) => d.accept());
    await click("I verified the result");
    await open.waitFor();
    assert.ok(await create.isEnabled());
    assert.equal(attempts, 1);
    // Upgrade into a second bundle and carry the authored layout explicitly.
    execFileSync(
      process.execPath,
      [require.resolve("../../bin/cli"), "build-admin", source, output + "-next"],
      { stdio: "pipe" },
    );
    fs.writeFileSync(path.join(output + "-next", "layout.json"), stored);
    const regional = path.join(output + "-next", "regional.json");
    const settings = JSON.parse(fs.readFileSync(regional, "utf8"));
    settings.currencies["claims.price"] = "TZS";
    fs.writeFileSync(regional, JSON.stringify(settings));
    await page.route(base + "/next/*", (route) => {
      const file = path.basename(new URL(route.request().url()).pathname);
      assert.ok(fs.readdirSync(output + "-next").includes(file));
      return route.fulfill({ path: path.join(output + "-next", file) });
    });
    await page.goto(base + "/next/index.html");
    await signIn();
    await open.click();
    assert.equal(await notes.inputValue(), "Follow up");
    assert.equal(await title.inputValue(), "Saved despite interruption");
    await click("Close");
    await click("Sign out");
    await pick(page.locator("#language .picker > button"), "Kiswahili");
    assert.equal(await page.locator("html").getAttribute("lang"), "sw-TZ");
    await signIn();
    await open.waitFor();
    await page.getByText("Chuja ukurasa huu", { exact: true }).waitFor();
    await page.getByText("TZS 1,280.05", { exact: true }).waitFor();
    await page.getByText(/03\/05\/2026.*01:30/).waitFor();
    await reflow(790, "100%", "sw-register");
    await reflow(320, "200%", "sw-register");
    await open.click();
    assert.equal(await notes.inputValue(), "Follow up");
    assert.equal(
      await page.locator("#editor").getByLabel("Title (lazima)").inputValue(),
      "Saved despite interruption",
    );
    assert.equal(await page.locator("#editor").getByLabel("Price").inputValue(), "1280.05");
    await click("Funga");
    await click("Sanifu fomu");
    await page.getByRole("button", { name: "Tumia mpangilio" }).waitFor();
    await reflow(320, "200%", "sw-designer");
    await click("Ghairi");
    assert.deepEqual(errors, []);
  });
}
