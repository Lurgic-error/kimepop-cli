const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const { browserType } = require("./fixture-engine.cjs");
const setup = require("../workspace-fixture.cjs");

test("tenant account pages leave source changes with the main project", { timeout: 240000 }, async (t) => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "kp-tenant-account-"));
  const before = { ...process.env };
  t.after(() => {
    fs.rmSync(state, { recursive: true, force: true });
    for (const key in process.env) if (!Object.hasOwn(before, key)) delete process.env[key];
    Object.assign(process.env, before);
  });
  for (const key of [
    "KIMEPOP_TENANT_MODE",
    "KIMEPOP_IAM_ORIGIN",
    "KIMEPOP_ACCOUNT_POLICY",
    "JWT_SECRET_FILE",
  ])
    delete process.env[key];
  Object.assign(process.env, { KIMEPOP_GUI_HOME: state, DATABASE_URL: "", AUTH_MODE: "jwt", JWT_SECRET: "" });
  const ws = await setup(t, "node", "embedded");
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 930 } });
  const editor = page.locator("#editor");
  const errors = [];
  page.setDefaultTimeout(14000);
  page.on("pageerror", () => errors.push("Script error"));
  for (const name of ["vendors", "catalog"]) {
    const issuer = name === "catalog";
    const { session } = await ws.request("/service", { name, revision: (await ws.read()).revision });
    const parent = (route, data) => ws.request(route, data, 200, session);
    const { revision } = await parent("/project", {});
    const input = { tenant: "trial", purpose: "orders", secret: randomBytes(40).toString("hex"), revision };
    const { id } = await parent("/tenants", { action: "review", ...input });
    const committed = await parent("/tenants", { action: "commit", ...input, id, confirmed: true });
    assert.equal(committed.status, "complete");
    const { session: child } = await parent("/tenants", { action: "open", id });
    const tenant = (route, data, code) => ws.request(route, data, code, child);
    // Older generated sources have no session helper. The private fixture
    // service stays stopped and no code runs from the simulated old version.
    const file = path.join(ws.root, "services", name, "src/core/iam/sessionIssuer.js");
    fs.renameSync(file, file + ".saved");
    try {
      const project = await tenant("/project", {});
      const info = await tenant("/admin", { action: "describe", revision: project.revision });
      assert.equal(info.iam, issuer);
      assert.equal(issuer ? info.nodeAccountUpgrade : info.nodeConsumerUpgrade, true);
      for (const task of ["add-iam", "upgrade-iam", "generate"])
        await tenant("/review", { task, revision: project.revision, design: project.design }, 422);
      for (const route of ["/apply", "/apply/status", "/apply/cancel", "/identity", "/tenants"])
        await tenant(route, { revision: project.revision }, 422);
      await tenant("/operations", { action: "installPackages", revision: project.revision }, 422);
      assert.equal((await tenant("/project", {})).revision, project.revision);
      for (const view of ["users", "roles"]) {
        await page.goto(ws.origin + "/?view=" + view + "#project=" + child);
        await editor.locator(".adm-main").waitFor();
        const actions = editor.getByRole("button", { name: /Add IAM|Review IAM upgrade|Export standalone/ });
        assert.equal(await actions.count(), 0, name + " " + view);
        if (!issuer || view === "users") assert.match(await editor.innerText(), /main project/i);
        if (process.env.KP_EVIDENCE && view === "users")
          await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "tenant-" + name + ".png") });
      }
      // A hash-only switch intentionally opens Overview. Request a new
      // document here to exercise the main project's Users page directly.
      await page.goto(ws.origin + "/?view=users&edit=#project=" + session);
      await editor.getByRole("button", { name: "Review IAM upgrade" }).waitFor();
    } finally {
      fs.renameSync(file + ".saved", file);
    }
    if (issuer) {
      await page.goto(ws.origin + "/?view=users#project=" + child);
      await editor.locator(".adm-main").waitFor();
      assert.doesNotMatch(await editor.innerText(), /Set AUTH_MODE|supply a signing secret/);
      const policy = editor.getByRole("button", { name: "Set account policy", exact: true });
      if (process.env.KP_EVIDENCE)
        await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "tenant-policy.png") });
      await policy.press("Enter");
      assert.equal(new URL(page.url()).searchParams.get("view"), "account-policy");
      assert.ok(new URL(page.url()).hash === "#project=" + child);
      const toggle = editor.getByRole("checkbox", { name: "Enable account policy" });
      await toggle.press("Space");
      await editor.getByRole("button", { name: "Review settings" }).click();
      await page.getByRole("dialog").getByRole("button", { name: "Save settings" }).click();
      await page.getByText("Settings saved", { exact: true }).waitFor();
      assert.equal((await tenant("/settings", { action: "read" })).policy.enabled, true);
      assert.equal((await parent("/settings", { action: "read" })).policy.enabled, false);
      await page.goBack();
      const setup = editor.getByRole("button", { name: "Set up administrator", exact: true });
      await setup.waitFor();
      assert.ok(new URL(page.url()).hash === "#project=" + child);
      // Provisioning can add the initial source migration. Use its saved
      // revision for both isolated and main database inspections.
      const ready = await tenant("/project", {});
      const status = () => tenant("/database", { action: "setup", revision: ready.revision });
      assert.equal((await status()).accounts, "empty");
      await setup.click();
      const dialog = page.locator("dialog[open]").last();
      await dialog.getByLabel("Email", { exact: true }).fill("tenant-admin@example.test");
      await dialog.getByLabel("Password", { exact: true }).fill(randomBytes(24).toString("hex"));
      await dialog.getByRole("button", { name: "Create administrator", exact: true }).click();
      await dialog.getByRole("button", { name: "Create first administrator", exact: true }).click();
      await dialog.waitFor({ state: "hidden", timeout: 90000 });
      assert.equal((await status()).accounts, "present");
      const primary = await parent("/database", { action: "setup", revision: ready.revision });
      assert.notEqual(primary.accounts, "present");
    }
  }
  assert.deepEqual(errors, []);
  await page.close();
});
