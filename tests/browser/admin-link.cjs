const test = require("node:test"),
  assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os"),
  crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { chromium } = require("playwright");
const gui = require("../../gui/server");

test("connect a running standalone issuer through the consumer UI", { timeout: 250000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-link-ui-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cli = process.env.KIMEPOP_GO || "kimepop-go";
  const run = (cwd, ...args) =>
    execFileSync(cli, args, {
      cwd,
      stdio: "pipe",
      env: { ...process.env, DATABASE_URL: path.join(cwd, "app.db") },
    });
  const password = crypto.randomBytes(24).toString("hex");
  delete process.env.DATABASE_URL;
  delete process.env.KIMEPOP_IAM_ORIGIN;
  Object.assign(process.env, {
    KIMEPOP_GUI_HOME: path.join(dir, "state"),
    AUTH_MODE: "jwt",
    JWT_ISSUER: "fixture",
    JWT_AUDIENCE: "inventory",
    JWT_SECRET: crypto.randomBytes(40).toString("hex"),
    DB_DRIVER: "sqlite",
  });
  const folders = ["identity", "inventory"].map((name) => {
    const root = path.join(dir, name);
    run(dir, "new", name, "--db", "sqlite");
    if (name === "identity") {
      run(root, "add-iam");
      fs.writeFileSync(
        path.join(root, ".kimepop/consumer-permissions.json"),
        JSON.stringify(["product:read"]),
      );
      run(root, "generate");
    } else run(root, "m", "product", "-f", "name:string!");
    fs.writeFileSync(path.join(root, ".env"), "DATABASE_URL=" + path.join(root, "app.db") + "\n");
    run(root, "migrate", "create", "base");
    run(root, "migrate", "apply");
    return root;
  });
  const server = await gui({ port: "0", chooseFolder: async () => folders.shift() });
  const browser = await chromium.launch();
  t.after(async () => {
    await browser.close();
    server.close();
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 920 } });
  const btn = (n) => page.getByRole("button", { name: n, exact: true }).first();
  const click = (n) => btn(n).click(),
    fill = (n, v) => page.locator("dialog[open]").getByLabel(n, { exact: true }).last().fill(v);
  page.setDefaultTimeout(30000);
  const service = async (isIssuer) => {
    await page.goto("http://127.0.0.1:" + server.address().port + "/");
    await click("Open project");
    await click("Choose folder…");
    await btn("Review changes").waitFor();
    await page.evaluate(
      async ({ isIssuer, password }) => {
        const headers = {
          "Content-Type": "application/json",
          "X-Kimepop-Session": new URLSearchParams(location.hash.slice(1)).get("project"),
        };
        const post = async (path, data) => {
          const r = await fetch(path, { method: "POST", headers, body: JSON.stringify(data) });
          if (!r.ok) throw Error("Service returned HTTP " + r.status);
          return r.json();
        };
        const { revision } = await post("/project", {});
        if (isIssuer) {
          const result = await post("/admin", {
            action: "seed",
            id: crypto.randomUUID(),
            email: "fixture@example.test",
            password,
            revision,
            confirmed: true,
          });
          if (result.state !== "complete") throw Error("Bootstrap failed");
        }
        await post("/operations", { action: "start", revision, id: crypto.randomUUID(), confirmed: true });
        for (let i = 0; i < 200; i++) {
          const { server } = await post("/operations", { action: "status" });
          if (server.status === "Running") return;
          await new Promise((r) => setTimeout(r, 400));
        }
        throw Error("Startup timed out");
      },
      { isIssuer, password: isIssuer ? password : "" },
    );
  };
  await service(true);
  await service(false);
  const route = async (view) => {
    await click("Console");
    await page
      .locator('[data-view="' + view + '"]')
      .first()
      .click();
  };
  await route("users");
  await click("Connect IAM");
  const issuer = page.getByRole("button", { name: /^Identity service · identity · Go ·/ });
  await issuer.press("Enter");
  const selected = page.getByRole("option", { name: /^identity · Go ·/ });
  assert.equal(await selected.count(), 1);
  await selected.click();
  assert.ok(await issuer.evaluate(el => el === document.activeElement));
  if (process.env.KP_EVIDENCE)
    await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "go-link.png") });
  await click("Use IAM service");
  await click("Sign in");
  // Clear the optional second factor using the keyboard before signing in.
  const code = page.getByLabel("Authenticator or recovery code", { exact: true });
  await code.press("1");
  assert.ok(await code.evaluate(input => input.type === "password" && input.value === "1"));
  await code.press("Backspace");
  assert.ok(await code.evaluate(input => input.value === ""));
  await fill("Email", "fixture@example.test");
  await fill("Password", password);
  await page.locator("dialog").getByRole("button", { name: "Sign in", exact: true }).click();
  await btn("Sign out").waitFor();
  await route("records");
  assert.ok(await btn("Add record").isEnabled());
  await click("Sign out");
  await route("users");
  await click("Disconnect IAM");
  await page.locator("dialog[open]").getByRole("button", { name: "Disconnect IAM" }).click();
  await btn("Connect IAM").waitFor();
});
