const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const { browserType } = require("./fixture-engine.cjs");
const setup = require("../workspace-fixture.cjs");
const provision = require("../fixtures/oidc-profile.cjs");

function launch(original) {
  // Preserve the test runner's isolated macOS browser home. Never pass
  // service credentials or the private profile directory to a browser.
  const env = { ...process.env };
  delete env.KIMEPOP_GUI_OIDC_DIR;
  delete env.NODE_EXTRA_CA_CERTS;
  for (const k of ["MONGO_URI", "DATABASE_URL", "MYSQL_SERVER_PUBLIC_KEY_FILE"]) delete env[k];
  for (const type of ["KIMEPOP_CONSOLE_", "TLS_"])
    for (const key of Object.keys(env)) if (key.startsWith(type)) delete env[key];
  if (original.CFFIXED_USER_HOME) env.CFFIXED_USER_HOME = original.CFFIXED_USER_HOME;
  return browserType.launch({ env });
}

test(
  "OIDC permission review is service-bound, searchable and recoverable without resending",
  { timeout: 90000 },
  async (t) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "kp-oidc-ui-"));
    const folder = path.join(home, "operators");
    fs.mkdirSync(folder, { mode: 0o700 });
    const original = process.env;
    process.env = require("../../scripts/verify-gui.cjs").testEnvironment(original, home);
    Object.assign(process.env, { KIMEPOP_GUI_HOME: home, KIMEPOP_GUI_OIDC_DIR: folder });
    t.after(() => {
      process.env = original;
      fs.rmSync(home, { recursive: true, force: true });
    });
    const { root, request, origin, read } = await setup(t, "node", "standalone");
    const open = async (name) =>
      (await request("/service", { name, revision: (await read()).revision })).session;
    const session = await open("catalog");
    const other = await open("vendors");
    const project = await request("/project", {}, 200, session);
    const privateEnv = {
      OIDC_DISCOVERY: "true",
      AUTH_MODE: "jwt",
      JWT_ISSUER: "https://private.example.invalid",
      JWT_AUDIENCE: "private-catalog",
      TENANT_ID: "east",
      SERVICE_PURPOSE: "sales",
      KIMEPOP_OIDC_CLIENT_ID: "private-service",
      KIMEPOP_OIDC_CLIENT_SECRET: randomBytes(32).toString("hex"),
      KIMEPOP_OIDC_PERMISSIONS:
        "product:read product:create product:archive product:update product:list product:delete product:restore product:" +
        "x".repeat(64),
    };
    const { file, save, profile } = provision(
      path.join(root, "services/catalog"),
      project.design,
      folder,
      privateEnv,
    );
    const state = (id = session) => request("/settings", { action: "read" }, 200, id);
    const checklist = () =>
      request("/database", { action: "setup", revision: project.revision }, 200, session);
    assert.equal((await state()).oidcAccess?.source, "available");
    assert.equal((await state(other)).oidcAccess, undefined);
    assert.equal((await checklist()).auth, "oidc-review");
    const members = await request("/workspace-access", { action: "list", revision: (await read()).revision });
    assert.equal(members.services.find((row) => row.name === "catalog").status, "manual");
    assert.equal(members.services.find((row) => row.name === "vendors").status, "needsIssuer");
    const browser = await launch(original);
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 950 }, reducedMotion: "reduce" });
    const button = (name) => page.getByRole("button", { name, exact: true }).first();
    const choice = (name) => page.getByRole("checkbox", { name, exact: true });
    const readBox = choice("product:read");
    const review = button("Review settings");
    const filter = page.getByLabel("Filter permissions", { exact: true });
    const dialog = page.getByRole("dialog");
    const errors = [];
    page.setDefaultTimeout(7500);
    page.on("pageerror", (e) => errors.push(e.name));
    const show = (name, id = session) => page.goto(origin + "/?view=" + name + "#project=" + id);
    const shot = async (name) => {
      if (process.env.KP_EVIDENCE)
        await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "oidc-" + name + ".png") });
    };
    await show("setup");
    await button("Review OIDC permissions").click();
    await review.waitFor();
    assert.equal(await page.getByLabel("JWT issuer", { exact: true }).count(), 0);
    assert.equal(await page.getByLabel("JWT signing secret", { exact: true }).count(), 0);
    for (const k of ["JWT_ISSUER", "JWT_AUDIENCE", "KIMEPOP_OIDC_CLIENT_ID", "KIMEPOP_OIDC_CLIENT_SECRET"])
      assert.ok(!(await page.content()).includes(privateEnv[k]));
    await readBox.press("Space");
    await filter.fill("no matches");
    await page.getByText(/No permissions match/).waitFor();
    assert.equal(await readBox.isVisible(), false);
    await filter.fill("create");
    await choice("product:create").check();
    await filter.fill("");
    assert.ok(await readBox.isChecked());
    const section = readBox.locator("xpath=ancestor::section[1]");
    for (const width of [1440, 768, 320]) {
      await page.setViewportSize({ width, height: 850 });
      await page.emulateMedia({ colorScheme: width === 768 ? "dark" : "light" });
      await page.evaluate((w) => (document.documentElement.style.fontSize = w === 320 ? "200%" : ""), width);
      await section.evaluate((el) => el.scrollIntoView({ block: "start" }));
      assert.ok(
        await section.evaluate((el) =>
          [
            el,
            ...el.querySelectorAll("label"),
            document.querySelector("main"),
            document.documentElement,
          ].every((node) => node.scrollWidth <= node.clientWidth + 1),
        ),
        "OIDC fits at " + width,
      );
      await shot(String(width));
    }
    if (browserType.name() === "chromium") {
      await page.emulateMedia({ forcedColors: "active", reducedMotion: "reduce" });
      await readBox.focus();
      assert.ok(
        await readBox.evaluate(
          (input) =>
            input === document.activeElement &&
            getComputedStyle(input.nextElementSibling).color !==
              getComputedStyle(input.nextElementSibling).backgroundColor,
        ),
      );
      await shot("forced");
      await page.emulateMedia({ forcedColors: "none" });
    }
    await page.evaluate(() => (document.documentElement.style.fontSize = ""));
    await page.setViewportSize({ width: 1440, height: 950 });
    await review.click();
    assert.match(await dialog.innerText(), /product:read/);
    assert.match(await dialog.innerText(), /product:create/);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.ok(await readBox.isChecked());
    assert.equal((await state()).oidcAccess.source, "available");
    await choice("product:create").uncheck();
    let writes = 0;
    await page.route("**/settings", async (route) => {
      const data = route.request().postDataJSON();
      if (data.action !== "update") return route.continue();
      writes++;
      assert.deepEqual(data.oidcPermissions, ["product:read"]);
      assert.deepEqual(data.values, {});
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      await route.abort();
    });
    await review.press("Enter");
    await button("Save settings").click();
    await button("Check status").waitFor();
    await page.reload();
    await button("Check status").click();
    await page.getByText("Settings saved", { exact: true }).waitFor();
    assert.equal(writes, 1);
    await page.unroute("**/settings");
    assert.deepEqual((await state()).oidcAccess.selected, ["product:read"]);
    assert.equal((await checklist()).auth, "oidc");
    await show("users");
    await page.getByRole("heading", { name: "OpenID Connect", exact: true }).waitFor();
    assert.equal(await button("Add IAM").count(), 0);
    await button("Open environment").click();
    await page.reload();
    assert.ok(await readBox.isChecked());
    await readBox.uncheck();
    await review.click();
    await page.getByText(/Choose at least one permission/).waitFor();
    await choice("product:create").check();
    assert.equal(await page.getByText(/Choose at least one permission/).count(), 0);
    await review.click();
    const text = await dialog.innerText();
    assert.match(text, /Remove.*product:read/s);
    assert.match(text, /Allow.*product:create/s);
    save({ ...profile, environment: { ...privateEnv, KIMEPOP_OIDC_PERMISSIONS: "product:create" } });
    await button("Save settings").click();
    await dialog.getByText(/Settings changed/).waitFor();
    await page.keyboard.press("Escape");
    assert.ok(await choice("product:create").isChecked());
    await button("Reset").click();
    await page.getByText("Profile changed", { exact: true }).waitFor();
    assert.equal(await readBox.count(), 0);
    fs.unlinkSync(file);
    await page.reload();
    await page.getByText("Profile missing", { exact: true }).waitFor();
    assert.equal((await state()).oidcAccess.source, "missing");
    assert.equal((await state(other)).oidcAccess, undefined);
    assert.deepEqual(errors, []);
  },
);

const driver = process.env.KP_PRIVATE_OIDC_DB || "sqlite";
assert.ok(
  ["sqlite", "postgres", "mysql", "mongodb"].includes(driver),
  "Choose a supported private database.",
);
async function localConsumer(t, go, adjust) {
  const target =
    driver === "sqlite"
      ? null
      : driver === "postgres"
        ? await require("../fixtures/private-postgres.cjs")(t)
        : await require("../fixtures/workflow-database.cjs")(t, driver, "node");
  if (driver === "postgres") {
    t.diagnostic(target.version);
    await target.sql("CREATE DATABASE kp_workflow");
  }
  if (go) {
    const { root, idp, profileEnv, mtls, config } = await require("../fixtures/enterprise-oidc.cjs")(
      t,
      driver,
      target,
    );
    fs.unlinkSync(config.file);
    return { root, authority: idp, privateEnv: profileEnv, mtls };
  }
  const original = process.env;
  const { root, design, env } = await require("../fixtures/workflow-service.cjs").generate(
    t,
    "node",
    adjust,
    target,
  );
  const parent = path.dirname(root);
  const authority = await require("../fixtures/oidc-issuer.cjs").issuer(t, parent);
  const { NODE_EXTRA_CA_CERTS, ...privateEnv } = authority.env;
  const dir = path.join(parent, "profiles");
  fs.mkdirSync(dir, { mode: 0o700 });
  delete env.JWT_SECRET;
  process.env = { ...env, NODE_EXTRA_CA_CERTS, KIMEPOP_GUI_OIDC_DIR: dir };
  require("node:child_process").execFileSync(process.execPath, ["src/db.js", "migrate"], {
    cwd: root,
    env,
    stdio: "pipe",
  });
  t.after(() => {
    process.env = original;
  });

  return { root, authority, privateEnv };
}

test("Node OIDC assignment review adds only a named check and current human rights on " + driver,
  { timeout: 180000 }, async (t) => {
    const original = process.env;
    const { root, authority, privateEnv } = await localConsumer(t, false, m => m.behavior.recordScope = "assigned");
    privateEnv.KIMEPOP_OIDC_ASSIGNED_MODULES = "claim";
    privateEnv.KIMEPOP_OIDC_PERMISSIONS += " case:read case:create case:restore case:update";
    require("node:child_process").execFileSync(process.execPath,
      [require.resolve("../../bin/cli"), "oidc-profile", "--install"],
      { cwd: root, stdio: "pipe", input: JSON.stringify(privateEnv), timeout: 30000 });
    const gui = await require("../../gui/server")({ port: "0", chooseFolder: async () => root });
    t.after(() => gui.close());
    const origin = "http://127.0.0.1:" + gui.address().port;
    const browser = await launch(original);
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 880 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(18000);
    const button = (name, root = page) => root.getByRole("button", { name, exact: true }).first();
    const box = name => page.getByRole("checkbox", { name, exact: true });
    const dialog = page.locator("dialog[open]");
    const errors = [];
    page.on("pageerror", error => errors.push(error.name));
    await page.goto(origin);
    await button("Open project").click();
    await button("Choose folder…").click();
    await button("Review changes").waitFor();
    const hash = new URL(page.url()).hash;
    const show = (name) => page.goto(origin + "/?view=" + name + hash);
    await show("environment");
    const assignments = box("Assigned records for claim");
    const section = page.locator(".oidc-editor");
    await section.waitFor();
    assert.equal(await assignments.count(), 1, "Offer a named assignment check distinct from operations.");
    assert.equal(await assignments.isChecked(), false);
    const filter = page.getByLabel("Filter permissions", { exact: true });
    await filter.fill("assigned");
    await assignments.press("Space");
    await button("Review settings").click();
    await section.getByText("Select an operation for claim to check assigned records.", { exact: true }).waitFor();
    assert.equal(await filter.inputValue(), "");
    assert.ok(await box("claim:read").evaluate(node => node === document.activeElement));
    await assignments.press("Space");
    assert.equal(await section.locator("#oidc-error").textContent(), "",
      "Returning to the original selection clears the resolved error.");
    assert.equal(await button("Review settings").isEnabled(), false);
    await assignments.press("Space");
    await box("claim:read").press("Space");
    await box("claim:create").check();
    assert.ok(await assignments.isChecked());
    assert.equal(await section.locator("#oidc-error").textContent(), "");
    assert.equal(await section.getByRole("group").getAttribute("aria-invalid"), null);
    for (const [width, mode, forced] of [[1440, "light", "none"], [768, "dark", "none"],
      [768, "light", "active"], [320, "dark", "none"]]) {
      await page.setViewportSize({ width, height: 870 });
      await page.emulateMedia({ colorScheme: mode, forcedColors: forced });
      await page.evaluate(narrow => document.documentElement.style.fontSize = narrow ? "200%" : "", width === 320);
      await section.evaluate(node => node.scrollIntoView({ block: "start" }));
      await assignments.focus();
      await assignments.evaluate(node => node.closest("label").scrollIntoView({ block: "nearest" }));
      assert.ok(await assignments.evaluate(node => {
        const bounds = node.closest("label").getBoundingClientRect();
        return node === document.activeElement && bounds.top >= 0 && bounds.bottom <= innerHeight &&
          Math.abs(bounds.width - node.closest(".oidc-list").clientWidth) <= 1;
      }), "The named record check has a dedicated, reachable row at " + width);
      assert.ok(await section.evaluate(node => [node, ...node.querySelectorAll("label"),
        document.querySelector("main"), document.documentElement].every(element =>
          element.scrollWidth <= element.clientWidth + 1)), "No content clipped at " + width);
      if (await page.evaluate(() => matchMedia("(forced-colors: active)").matches)) {
        assert.ok(await section.evaluate(node =>
          getComputedStyle(node.querySelector("header"), "::after").height === "1px" &&
          getComputedStyle(node.querySelector(".oidc-list")).backgroundColor !==
            getComputedStyle(node.querySelector(".oidc-list label")).backgroundColor),
        "Forced colors preserve the list and header dividers.");
      }
      if (original.KP_EVIDENCE) await page.screenshot({ path: path.join(original.KP_EVIDENCE,
        "assigned-" + width + "-" + (forced === "active" ? "forced" : mode) + ".png") });
    }
    await page.setViewportSize({ width: 1440, height: 880 });
    await page.evaluate(() => document.documentElement.style.removeProperty("font-size"));
    await button("Review settings").click();
    const contents = await dialog.innerText();
    assert.match(contents, /Assigned records for claim/);
    assert.match(contents, /2 permissions and 1 assignment check/);
    assert.doesNotMatch(contents, /@assigned:|case:read/);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.ok(await assignments.isChecked());
    await button("Review settings").click();
    await button("Save settings", dialog).click();
    await page.getByText("Settings saved", { exact: true }).waitFor();
    await page.reload();
    assert.ok(await assignments.isChecked());
    assert.equal(await box("case:read").isChecked(), false);
    assert.ok(!(await page.content()).includes(privateEnv.KIMEPOP_OIDC_CLIENT_SECRET));
    await show("server");
    const action = async name => {
      await button(name).click();
      await button(name, dialog).click();
      await page.locator(".ops-table tbody tr").filter({ has: button(name) })
        .getByText("Passed", { exact: true }).waitFor({ timeout: 45000 });
    };
    await action("Start server");
    const server = await page.locator(".ops-item").filter({ hasText: "Local address" }).locator("code").innerText();
    assert.match(server, /^http:\/\/127\.0\.0\.1:\d+$/);
    const call = async (token, method, suffix = "") => {
      const response = await fetch(server + "/api/v1/claims" + suffix, {
        method, redirect: "error", headers: { authorization: "Bearer " + token, "content-type": "application/json" },
        body: method === "POST" ? JSON.stringify({ quantity: 3, cost: "10.00" }) : undefined,
      });
      return { status: response.status, data: (await response.json()).data };
    };
    const permissions = ["claim:read", "workflow:human"];
    const owner = authority.issue({ permissions: [...permissions, "claim:create"] });
    const created = await call(owner, "POST");
    assert.equal(created.status, 201);
    const id = created.data.claimId;
    const hidden = await call(owner, "POST");
    assert.equal(hidden.status, 201);
    const peer = authority.issue({ sub: "peer", permissions });
    assert.equal((await call(peer, "GET", "/" + id)).status, 403);
    const selected = authority.issue({ sub: "peer", permissions: [...permissions, "claim:assigned:" + id] });
    assert.equal((await call(selected, "GET", "/" + id)).status, 200);
    await show("users");
    await button("Use token").click();
    await page.getByLabel("Bearer token").fill(selected)
      .catch(() => { throw Error("Could not enter the synthetic credential."); });
    await button("Use token", dialog).click();
    await button("Disconnect token").waitFor();
    await show("records");
    const rows = page.locator(".adm-table tbody tr");
    await rows.filter({ hasText: id }).waitFor();
    assert.equal(await rows.count(), 1);
    assert.ok(!(await page.content()).includes(hidden.data.claimId));
    await button("View record", rows.first()).press("Enter");
    await dialog.waitFor();
    assert.ok((await dialog.innerText()).includes(id));
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    authority.state.status = { permissions };
    assert.equal((await call(selected, "GET", "/" + id)).status, 403);
    await page.reload();
    await page.getByText(/No records|No claims|no rows/i).first().waitFor();
    assert.equal(await rows.filter({ hasText: id }).count(), 0);
    assert.ok(!(await page.content()).includes(id));
    assert.equal(await page.evaluate(token =>
      [document.body.innerHTML, JSON.stringify(sessionStorage), JSON.stringify(localStorage)]
        .some(value => value.includes(token)), selected), false);
    await show("server");
    await action("Stop server");
    assert.deepEqual(errors, []);
  });

function enterpriseRequest(url, method, token, mtls) {
  return new Promise((resolve, reject) => {
    const request = require("node:https").request(
      url,
      {
        method,
        ...mtls,
        agent: false,
        headers: { "content-type": "application/json", authorization: "Bearer " + token },
      },
      (response) => {
        response.on("end", () => resolve(response.statusCode));
        response.resume();
      },
    );
    request.on("error", reject);
    request.setTimeout(8000, () => request.destroy(new Error("Enterprise request timeout")));
    request.end(method === "POST" ? JSON.stringify({ name: "Claim" }) : undefined);
  });
}

for (const go of ["sqlite", "postgres"].includes(driver) ? [false, true] : [false])
  test(
    "the browser selects a permission, starts a real " +
      (go ? "Go enterprise" : "Node.js") +
      " service and uses its local HTTPS issuer on " +
      driver,
    { timeout: 120000, skip: go && !process.env.KIMEPOP_GUI_TEST_GO },
    async (t) => {
      const original = process.env;
      const { root, authority, privateEnv, mtls } = await localConsumer(t, go);
      const gui = await require("../../gui/server")({ port: "0", chooseFolder: async () => root });
      t.after(() => gui.close());
      const origin = "http://127.0.0.1:" + gui.address().port;
      const browser = await launch(original);
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width: 1380, height: 890 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(16000);
      const button = (name, ctx = page) => ctx.getByRole("button", { name, exact: true }).first();
      const dialog = page.locator("dialog[open]");
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.name));
      await page.goto(origin);
      await button("Open project").click();
      await button("Choose folder…").click();
      await button("Review changes").waitFor();
      const hash = new URL(page.url()).hash;
      const show = (name) => page.goto(origin + "/?view=" + name + hash);
      await show("users");
      const guide = button("Set up OpenID Connect");
      await guide.waitFor({ timeout: 5000 });
      await guide.focus();
      await page.keyboard.press("Enter");
      const launcher = go ? "kimepop-go" : "kimepop";
      const command = (mode) => launcher + " oidc-profile --" + mode;
      for (const mode of ["template", "install", "check"])
        await dialog.getByText(command(mode), { exact: true }).waitFor();
      if (go) assert.match(await dialog.innerText(), /matching Node\.js CLI/i);
      for (const width of [1440, 768, 320]) {
        await page.setViewportSize({ width, height: width === 320 ? 600 : 900 });
        await page.evaluate(
          (small) => (document.documentElement.style.fontSize = small ? "200%" : ""),
          width === 320,
        );
        await page.emulateMedia({ colorScheme: width === 1440 ? "light" : "dark" });
        assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
        assert.ok(
          await button("Copy template command", dialog).evaluate((control) => {
            const box = control.getBoundingClientRect();
            return box.top >= 0 && box.bottom <= innerHeight && box.width >= 24 && box.height >= 24;
          }),
          "The first command should be available without scrolling at " + width,
        );
        assert.ok(
          await dialog
            .locator("code")
            .first()
            .evaluate((node) => node.getBoundingClientRect().bottom <= innerHeight),
          "The entire first command should be in view at " + width,
        );
        if (original.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(
              original.KP_EVIDENCE,
              "oidc-provision-" + (go ? "go" : "node") + "-" + width + ".png",
            ),
          });
      }
      // Keep clipboard exercises local to this page. A failed copy must never
      // read or replace the operator's real clipboard, even in a test.
      await page.evaluate(() => {
        const writes = [];
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: {
            writes,
            async writeText(value) {
              writes.push(value);
              if (writes.length === 1) throw new DOMException("Denied", "NotAllowedError");
            },
          },
        });
      });
      const copyTemplate = button("Copy template command", dialog);
      await copyTemplate.focus();
      await page.keyboard.press("Enter");
      const copyResult = dialog.locator('li [role="status"]').first();
      await copyResult.filter({ hasText: /Command selected/ }).waitFor({ timeout: 4000 });
      assert.equal(await page.evaluate(() => getSelection().toString()), command("template"));
      await copyTemplate.click();
      assert.equal(await copyResult.innerText(), "Command copied.");
      assert.deepEqual(
        await page.evaluate(() => navigator.clipboard.writes),
        Array(2).fill(command("template")),
      );
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      assert.ok(await guide.evaluate((el) => el === document.activeElement));
      await page.evaluate(() => (document.documentElement.style.fontSize = ""));
      await page.setViewportSize({ width: 1380, height: 890 });
      await guide.click();
      const script = require.resolve("../../bin/cli");
      const run = (mode, input, directory = process.env.KIMEPOP_GUI_OIDC_DIR) => require("node:child_process").execFileSync(
        go ? original.KIMEPOP_GUI_TEST_GO : process.execPath,
        [...(go ? [] : [script]), "oidc-profile", "--" + mode],
        {cwd:root, env:{...process.env,KIMEPOP_GUI_OIDC_DIR:directory,KIMEPOP_NODE_CLI:script}, stdio:"pipe", input, timeout:15000},
      ).toString();
      assert.equal(JSON.parse(run("template")).KIMEPOP_OIDC_CLIENT_SECRET, "");
      if (original.KP_OIDC_DIRECT === "1") {
        assert.match(run("install", JSON.stringify(privateEnv)), /review/i);
      } else {
        const pending = path.join(process.env.KIMEPOP_GUI_OIDC_DIR, "pending");
        fs.mkdirSync(pending, {mode:0o700});
        assert.match(run("install", JSON.stringify(privateEnv), pending), /review/i);
        await button("Check local profile", dialog).click();
        await button("Review staged profile", dialog).click();
        await dialog.getByText("claim:read", {exact:true}).waitFor();
        assert.ok(!(await page.content()).includes(privateEnv.SERVICE_SUBJECTS));
        assert.ok(!(await page.content()).includes(privateEnv.KIMEPOP_OIDC_CLIENT_SECRET));
        await button("Install profile", dialog).click();
        await dialog.getByText("Profile installed", {exact:true}).waitFor();
      }
      assert.match(run("check"), /valid/i);
      await button("Open environment", dialog).click();
      await page.getByRole("checkbox", { name: "claim:read" }).check();
      const human = page.getByRole("checkbox", { name: "Require human sign-in", exact: true });
      assert.equal(await human.count(), 1, "Surface the reviewed service identity limit beside the provider operations.");
      assert.ok(await human.isChecked());
      await human.press("Space");
      await button("Review settings").click();
      assert.match(await dialog.innerText(), /Allow 1 service identity/);
      await page.keyboard.press("Escape");
      await dialog.waitFor({state:"detached"});
      assert.ok(!await human.isChecked());
      await human.check();
      const panel = page.locator(".oidc-editor");
      for (const [width, dark, forced] of [[1440,false,false],[768,true,false],[768,false,true],[320,true,false]]) {
        await page.setViewportSize({width,height:860});
        await page.emulateMedia({colorScheme:dark?"dark":"light", forcedColors:forced?"active":"none"});
        await page.evaluate(value => document.documentElement.style.fontSize=value,width === 320 ? "200%" : "");
        await human.focus();
        await human.evaluate(node=>node.scrollIntoView({block:"center"}));
        await human.click({trial:true});
        assert.ok(await human.evaluate(node => node === document.activeElement));
        assert.ok(await panel.evaluate(section =>
          [section, ...section.querySelectorAll(".box"),document.documentElement]
            .every(node => node.scrollWidth <= node.clientWidth+1)));
        if (original.KP_EVIDENCE)
          await page.screenshot({path:path.join(original.KP_EVIDENCE,
            "oidc-machines-" + (go ? "go":"node") + "-" + width + (forced ? "-forced" : "") + ".png")});
      }
      await page.evaluate(()=>document.documentElement.style.fontSize="");
      await page.setViewportSize({width:1380,height:890});
      await page.emulateMedia({colorScheme:"light", forcedColors:"none"});
      await button("Review settings").click();
      assert.match(await dialog.innerText(), /Block 1 service identity/);
      assert.ok(!(await page.content()).includes(privateEnv.SERVICE_SUBJECTS));
      await button("Save settings", dialog).click();
      await page.getByText("Settings saved", { exact: true }).waitFor();
      await page.reload();
      assert.ok(await human.isChecked());
      if (original.KP_EVIDENCE) {
        await page.getByRole("heading", { name: "OpenID Connect" }).scrollIntoViewIfNeeded();
        await page.screenshot({
          path: path.join(
            original.KP_EVIDENCE,
            "oidc-consumer-" + (go ? "go" : "node") + "-" + driver + ".png",
          ),
        });
      }
      await show("server");
      const perform = async (name) => {
        await button(name).click();
        await button(name, dialog).click();
        const result = page
          .locator(".ops-table tbody tr")
          .filter({ has: button(name) })
          .getByText(/^(Passed|Failed|Cancelled|Outcome unknown)$/).first();
        // The managed Go start includes a local build. Wait for its actual
        // receipt instead of applying the 16 s navigation timeout to it.
        await result.waitFor({ timeout: name === "Start server" ? 65000 : 16000 });
        assert.equal(await result.innerText(),"Passed",name);
      };
      await perform("Start server");
      const server = await page
        .locator(".ops-item")
        .filter({ hasText: "Local address" })
        .locator("code")
        .innerText();
      assert.match(server, go ? /^https:\/\/127\.0\.0\.1:\d+$/ : /^http:\/\/127\.0\.0\.1:\d+$/);
      const token = authority.issue({ permissions: ["claim:read", "claim:create"] });
      const check = async (method, access = token) => {
        if (go) return enterpriseRequest(server + "/api/v1/claims", method, access, mtls);
        const res = await fetch(server + "/api/v1/claims", {
          method,
          headers: { "content-type": "application/json", authorization: "Bearer " + access },
          redirect: "error",
          body: method === "POST" ? JSON.stringify({ quantity: 1, cost: "5.50" }) : undefined,
        });
        await res.arrayBuffer();
        return res.status;
      };
      assert.equal(await check("GET"), 200);
      assert.equal(await check("POST"), 403);
      const machine = { sub:"reader-service", permissions:["claim:read"] };
      assert.equal(await check("GET", authority.issue({...machine, principalType:"service",amr:[]})),401);
      assert.equal(await check("GET", authority.issue({...machine, principalType:"human",amr:["mfa"]})),401);
      await show("users");
      await button("Use token").click();
      await page.getByLabel("Bearer token").fill(token);
      await button("Use token", dialog).click();
      await button("Disconnect token").waitFor();
      const baseline = authority.state.introspections;
      await show("records");
      await page
        .getByText(/No records|No claims|no rows/i)
        .first()
        .waitFor();
      assert.ok(authority.state.introspections > baseline);
      for (const item of [token, privateEnv.KIMEPOP_OIDC_CLIENT_SECRET]) {
        assert.ok(
          !(await page.evaluate(
            (secret) =>
              [JSON.stringify(localStorage), JSON.stringify(sessionStorage), document.body.innerHTML].some(
                (v) => v.includes(secret),
              ),
            item,
          )),
        );
      }
      authority.state.active = false;
      assert.equal(await check("GET"), 401);
      await show("server");
      await perform("Stop server");
      assert.deepEqual(errors, []);
    },
  );
