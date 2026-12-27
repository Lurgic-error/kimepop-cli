const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const https = require("node:https");
const { execFileSync } = require("node:child_process");
const { chromium } = require("playwright");
const gui = require("../../gui/server");
const nodeIAM = process.env.KP_TEST_NODE_ACCOUNTS === "1";
const goDocument = !nodeIAM && process.env.KP_TEST_GO_DOCUMENT;
if (goDocument) {
  assert.ok(["mysql", "mongodb"].includes(goDocument));
  assert.equal(process.env.KP_LIVE_FIXTURE, "1");
  assert.equal(process.env.DB_DRIVER, goDocument);
}

test((nodeIAM ? "Node" : "Go") + " IAM passkeys require the exact trusted HTTPS editor origin", { timeout: 180000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-iam-pk-"));
  const mongo = nodeIAM ? await require("../integration/account-fixture.cjs")(t, {policy:false}) : null;
  const root = mongo?.root || path.join(dir, "issuer");
  if (nodeIAM) {
    // Emulate a pre-policy generated issuer. Only the staged GUI upgrade may
    // restore the source files under test. Dependencies are fixture-local.
    fs.rmSync(path.join(root, "src/modules/auth/account-policy"), { recursive:true });
    fs.rmSync(path.join(root, "src/core/iam/sessionIssuer.js"));
    const pkg = path.join(root, "package.json");
    const source = JSON.parse(fs.readFileSync(pkg));
    delete source.dependencies.otpauth;
    delete source.dependencies["@simplewebauthn/server"];
    fs.writeFileSync(pkg, JSON.stringify(source));
    fs.writeFileSync(path.join(root,"src/modules/auth/README.md"),"Authored content");
  }
  const cert = path.join(dir, "cert.pem"),
    key = path.join(dir, "key.pem");
  let server, browser;
  t.after(async () => {
    await browser?.close();
    server?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      key,
      "-out",
      cert,
      "-days",
      "1",
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=DNS:localhost",
    ],
    { stdio: "pipe" },
  );
  fs.chmodSync(key, 0o600);
  process.env.KIMEPOP_GUI_TLS_CERT_FILE = cert;
  delete process.env.KIMEPOP_GUI_TLS_KEY_FILE;
  await assert.rejects(async () => {
    server = await gui({ port: "0" });
  }, /certificate and private key/i);
  process.env.KIMEPOP_GUI_TLS_KEY_FILE = key;
  if (process.platform !== "win32") {
    fs.chmodSync(key, 0o644);
    await assert.rejects(async () => {
      server = await gui({ port: "0" });
    }, /private key/i);
    fs.chmodSync(key, 0o600);
  }
  const password = crypto.randomBytes(22).toString("hex"),
    email = "owner@example.test";
  Object.assign(process.env, {
    KIMEPOP_GUI_HOME: path.join(dir, "state"),
    AUTH_MODE: "jwt",
    JWT_SECRET: crypto.randomBytes(40).toString("hex"),
    DATABASE_URL: nodeIAM ? (process.env.KP_ACCOUNT_SQL ? process.env.DATABASE_URL : process.env.MONGO_URI) : goDocument ? process.env.DATABASE_URL : path.join(dir, "accounts.db"),
    DB_DRIVER: nodeIAM ? process.env.KP_ACCOUNT_SQL || "mongodb" : goDocument || "sqlite",
    LOG_LEVEL: "silent",
  });
  server = await gui({ port: "0", chooseFolder: async () => root });
  const port = server.address().port,
    base = "https://localhost:" + port;
  const certificate = fs.readFileSync(cert);
  function status(host, origin) {
    return new Promise((resolve, reject) => {
      const req = https.request(
        base + "/choose",
        {
          method: "POST",
          family: 4,
          ca: certificate,
          servername: "localhost",
          headers: { host, origin, "content-type": "application/json" },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode);
        },
      );
      req.on("error", reject);
      req.end('{"unsupported":true}');
    });
  }
  assert.equal(await status("127.0.0.1:" + port, base), 403);
  assert.equal(await status("localhost:" + port, "http://localhost:" + port), 403);
  assert.equal(await status("localhost:" + port, base), 400);
  // Pin just this fixture key in a temporary browser profile. Neither the
  // machine's trust store nor WebAuthn's origin and RP checks are changed.
  const spki = new crypto.X509Certificate(certificate).publicKey.export({ type: "spki", format: "der" });
  const pin = crypto.createHash("sha256").update(spki).digest("base64");
  browser = await chromium.launch({ args: ["--ignore-certificate-errors-spki-list=" + pin] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 920 } });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  const run = (cwd, ...args) =>
    execFileSync(process.env.KIMEPOP_GO || "kimepop-go", args, { cwd, stdio: "pipe" });
  delete process.env.KIMEPOP_ACCOUNT_POLICY;
  if (!nodeIAM) {
    run(dir, "new", "issuer", "--db", goDocument || "sqlite");
    run(root, "add-iam");
    if (!goDocument) run(root, "migrate", "create", "base");
    run(root, "migrate", "apply");
    if (goDocument) run(root, "migrate", "verify");
  }
  page.setDefaultTimeout(18000);
  const button = (name) => page.getByRole("button", { name, exact: true }).last();
  const click = (name) => button(name).click();
  // Keep actual passwords and factors out of locator failure details.
  // Exercise keyboard editing and browser validity with disposable text.
  const clearDraft = async (name, type, required) => {
    const input = page.locator("dialog[open]").last().getByLabel(name, {exact:true});
    await input.press("x");
    assert.ok(await input.evaluate((el, expected) =>
      el.type === expected && el.value === "x" && (expected !== "email" || el.validity.typeMismatch), type));
    await input.press("Backspace");
    assert.ok(await input.evaluate((el, missing) =>
      !el.value && el.validity.valueMissing === missing, required));
  };
  const fill = (name, value) =>
    page
      .locator("dialog[open]")
      .getByLabel(name, { exact: true })
      .last()
      .evaluate((input, v) => {
        input.value = v;
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }, value);
  const calls = [];
  let completedFlow;
  page.on("request", (req) => {
    if (req.url() !== base + "/admin") return;
    const { action, id } = req.postDataJSON();
    if (action === "passkey-confirm") completedFlow = req.postDataJSON().flow;
    if (action.startsWith("passkey-")) calls.push({ action, id });
  });
  const post = (url, action, body = {}) =>
    page.evaluate(
      async ({ url, action, body }) => {
        const headers = {
          "Content-Type": "application/json",
          "X-Kimepop-Session": new URLSearchParams(location.hash.slice(1)).get("project"),
        };
        const send = (url, v) => fetch("/" + url, { method: "POST", headers, body: JSON.stringify(v) });
        const { revision } = await (await send("project", {})).json();
        const response = await send(url, {
          revision,
          action,
          id: crypto.randomUUID(),
          confirmed: true,
          ...body,
        });
        return response.ok ? response.json() : { error: response.status };
      },
      { url, action, body },
    );
  await page.goto(base + "/");
  await click("Open project");
  await click("Choose folder…");
  await button("Review changes").waitFor();
  await click("Console");
  if (nodeIAM) {
    await page.locator('[data-view="services"]').click();
    await click("Manage roles");
    await page.getByText("Account setup", {exact:true}).waitFor();
    await click("Console");
    await page.locator('[data-view="services"]').click();
    await click("Manage users");
    await click("Review IAM upgrade");
    await button("Apply changes").waitFor();
    const changes = await page.getByRole("dialog").innerText();
    assert.match(changes,/account-policy\/factors.js/);
    assert.match(changes,/sessionIssuer.js/);
    assert.ok(!fs.existsSync(path.join(root,"src/modules/auth/account-policy")));
    await click("Apply changes");
    await click("Done");
    assert.ok(fs.existsSync(path.join(root,"src/modules/auth/account-policy/store.js")));
    assert.equal(fs.readFileSync(path.join(root,"src/modules/auth/README.md"),"utf8"),"Authored content");
    await click("Console");
  }
  await click("Environment");
  await page.getByRole("checkbox", { name: "Enable account policy" }).press("Space");
  await page.getByRole("checkbox", { name: "Enable passkeys" }).press("Space");
  await click("Review settings");
  assert.ok((await page.getByRole("dialog").innerText()).includes(base));
  await click("Save settings");
  await page.getByText("Settings saved", { exact: true }).waitFor();
  await page.reload();
  const toggle = page.getByRole("checkbox", { name: "Enable passkeys" });
  assert.ok((await toggle.isChecked()) && (await toggle.isDisabled()));
  const settings = await post("settings", "read");
  assert.equal(settings.policy.passkeyOrigin, base);
  const { enabled, ...policy } = settings.policy;
  const foreign = "https://localhost:" + (port === 4417 ? 4418 : 4417);
  const forged = await post("settings", "update", {
    values: {},
    revision: settings.revision,
    policy: { ...policy, passkeyOrigin: foreign },
    consoleOrigin: foreign,
  });
  assert.equal(forged.error, 422);
  assert.equal((await post("admin", "seed", { email, password })).state, "complete");
  await post("operations", "start");
  try {
    for (let attempt = 0; attempt < 140; attempt++) {
      if ((await post("operations", "status")).server.status === "Running") break;
      if (attempt === 139) throw Error("Managed server unavailable");
      await page.waitForTimeout(500);
    }
    await click("Console");
    await page.locator('[data-view="users"]').click();
    await click("Sign in");
    await fill("Email", email);
    await fill("Password", password);
    await click("Sign in");
    await button("My account").waitFor();
    // The header is available before the directory finishes loading. Let that
    // request complete before the separate host-level enrollment checks.
    await page.locator(".adm-main table").first().waitFor();
    const account = (await post("admin", "describe")).account.ref;
    if (goDocument) {
      const sessionList = await post("admin", "sessions", { account });
      assert.equal(sessionList.status, 200);
      assert.equal(sessionList.body.data.sessions.length, 1);
      assert.equal((await post("admin", "login-history", { account: crypto.randomUUID() })).error, 422);
      const activity = await post("admin", "login-history", { account });
      assert.equal(activity.status, 200);
      assert.ok(activity.body.data.history.some((row) => row.event === "IAM_AUTH_LOGIN_SUCCEEDED"));
      for (const row of activity.body.data.history)
        assert.deepEqual(Object.keys(row).sort(), ["at", "event"]);
    }
    assert.equal(
      (await post("admin", "passkey-enroll", { password, account: crypto.randomUUID() })).error,
      422,
    );
    assert.equal((await post("admin", "passkey-enroll", { password: "wrong", account })).status, 401);
    await click("My account");
    await click("Set up passkey");
    if (process.env.KP_EVIDENCE) {
      for (const width of [1440, 768, 320]) {
        await page.setViewportSize({ width, height: 940 });
        await page.emulateMedia({ colorScheme: width === 768 ? "dark" : "light", reducedMotion: "reduce" });
        await page.evaluate(
          (w) => (document.documentElement.style.fontSize = w === 320 ? "200%" : ""),
          width,
        );
        const dialog = page.getByRole("dialog", { name: "Set up passkey" });
        assert.ok(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth));
        await dialog.screenshot({ path: path.join(process.env.KP_EVIDENCE, (nodeIAM ? "node-" : "go-") + "passkey-" + width + ".png") });
        await button("Review passkey").scrollIntoViewIfNeeded();
        assert.ok(
          await button("Review passkey").evaluate((btn) => {
            const rect = btn.getBoundingClientRect(),
              bounds = btn.closest("dialog").getBoundingClientRect();
            return rect.top >= bounds.top && rect.bottom <= bounds.bottom;
          }),
        );
      }
      await page.setViewportSize({ width: 1440, height: 940 });
      await page.evaluate(() => (document.documentElement.style.fontSize = ""));
    }
    await clearDraft("Current password", "password", true);
    await clearDraft("Authenticator or recovery code", "password", false);
    await fill("Current password", password);
    await click("Review passkey");
    await page.keyboard.press("Escape");
    await click("Review passkey");
    await click("Register passkey");
    await page.getByText("Passkey registered.", { exact: true }).waitFor();
    assert.equal(calls.filter((c) => c.action === "passkey-confirm").length, 1);
    assert.ok(completedFlow);
    const replay = await post("admin", "passkey-confirm", {
      account,
      flow: completedFlow,
      credential: { type: "public-key", response: {} },
    });
    assert.equal(replay.error, 422);
    await click("Sign out");
    const login = async () => {
      await click("Sign in with passkey");
      await clearDraft("Email", "email", true);
      await fill("Email", email);
      await click("Use passkey");
    };
    await login();
    // Use the drawer's ordered read, including when the directory is still
    // loading. A second, out-of-band profile request can hit the host lock.
    const [profile] = await Promise.all([
      page.waitForResponse((response) =>
        response.url() === base + "/admin" && response.request().postDataJSON().action === "me",
      ),
      click("My account"),
    ]);
    assert.equal(profile.status(), 200);
    assert.equal((await profile.json()).body.data.user.email, email);
    const drawer = page.getByRole("dialog", { name: "My account", exact: true });
    await drawer.getByText(email, { exact: true }).waitFor();
    assert.equal(calls.filter((c) => c.action === "passkey-login").length, 1);
    await click("Remove passkey");
    await clearDraft("Current password", "password", true);
    await clearDraft("Authenticator or recovery code", "password", false);
    await fill("Current password", password);
    await click("Review removal");
    await click("Remove passkey");
    await button("Sign in").waitFor();
    await login();
    await page
      .locator("dialog[open] [role=alert]")
      .filter({ hasText: /passkey/i })
      .waitFor();
    assert.equal((await post("admin", "describe")).authenticated, false);
    const denied = calls.filter((c) => c.action === "passkey-login");
    assert.equal(denied.length, 2);
    assert.equal((await post("admin", "status", { id: denied.at(-1).id })).status, 401);
    for (const { id } of calls) {
      const receipt = await post("admin", "status", { id });
      assert.ok(
        !/credential|publicKey|password|challenge|oneTime|userHandle|token|clientDataJSON|private key/i.test(
          JSON.stringify(receipt),
        ),
      );
    }
    const storage = await page.evaluate(() => JSON.stringify([sessionStorage, localStorage]));
    assert.ok(!storage.includes(password) && !/clientDataJSON|attestationObject|private key/i.test(storage));
  } finally {
    await post("operations", "stop");
  }
});
