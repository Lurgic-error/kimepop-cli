const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os"),
  crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { chromium } = require("playwright");
const gui = require("../../gui/server");

test(
  "enterprise profile, scoped policy, stale and cross-tenant rejection",
  { timeout: 240000 },
  async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-tenant-ui-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const root = path.join(dir, "pricing");
    const cli = process.env.KIMEPOP_GO || "kimepop-go";
    const run = (cwd, ...args) => execFileSync(cli, args, { cwd, stdio: "pipe" });
    const cert = path.join(dir, "root.pem"),
      key = path.join(dir, "key.pem");
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-nodes",
        "-newkey",
        "rsa:2048",
        "-keyout",
        key,
        "-out",
        cert,
        "-days",
        "1",
        "-subj",
        "/CN=fixture",
      ],
      { stdio: "pipe" },
    );
    const publicKey = crypto.generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" }).x;
    Object.assign(process.env, {
      KIMEPOP_GUI_HOME: path.join(dir, "state"),
      AUTH_MODE: "jwt",
      TLS_CERT_FILE: cert,
      TLS_KEY_FILE: key,
      TLS_CA_FILE: cert,
      JWT_ISSUER: "test",
      JWT_AUDIENCE: "pricing",
      TENANT_ID: "north",
      SERVICE_PURPOSE: "pricing",
      JWT_PUBLIC_KEYS: JSON.stringify({ primary: publicKey }),
      DATABASE_URL: path.join(dir, "fixture.db"),
      DB_DRIVER: "sqlite",
    });
    run(dir, "new", "pricing", "--enterprise", "--db", "sqlite");
    run(root, "m", "price", "-f", "name:string!");
    const server = await gui({ port: "0", chooseFolder: async () => root });
    const browser = await chromium.launch();
    t.after(async () => {
      await browser.close();
      server.close();
    });
    const page = await browser.newPage({ viewport: { width: 1440, height: 920 } });
    const btn = (n) => page.getByRole("button", { name: n, exact: true }).first();
    const click = (n) => btn(n).click(),
      fill = (n, v) => page.locator("dialog[open]").getByLabel(n, { exact: true }).last().fill(v);
    page.setDefaultTimeout(60000);
    await page.goto("http://127.0.0.1:" + server.address().port + "/");
    await click("Open project");
    await click("Choose folder…");
    await btn("Review changes").waitFor();
    await click("Console");
    await page.locator('[data-view="tenants"]').first().click();
    await click("Configure tenant");
    await fill("Display name", "North region");
    await fill("Record limit (0 is unlimited)", "10");
    await fill("Retention days", "180");
    assert.equal(await page.getByLabel("Minimum preservation days",{exact:true}).count(),1);
    await fill("Minimum preservation days","90");
    await fill("Hold reference","CASE-18");
    await click("Review tenant");
    await page.getByText(/Choose a module and enter both/i).waitFor();
    await fill("Hold reference","");
    await fill("Operator ID", "fixture");
    await fill("Change reference", "SET-123");
    await click("Review tenant");
    await click("Apply tenant policy");
    await page.getByText("North region", { exact: true }).last().waitFor();
    await page.reload();
    await page.getByText("North region", { exact: true }).first().waitFor();
    if (process.env.KP_EVIDENCE)
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "go-tenant.png") });
    const checks = await page.evaluate(async () => {
      const headers = {
        "Content-Type": "application/json",
        "X-Kimepop-Session": new URLSearchParams(location.hash.slice(1)).get("project"),
      };
      const api = (body) => fetch("/admin", { method: "POST", headers, body: JSON.stringify(body) });
      const { revision } = await (await api({ action: "describe" })).json();
      const { profile } = await (await api({ action: "tenantShow", revision })).json();
      const write = (changes) =>
        api({
          action: "tenantConfig",
          id: crypto.randomUUID(),
          revision,
          confirmed: true,
          profile: { ...profile, ...changes },
        });
      return [
        profile.version,
        profile.recordLimit,
        profile.minimumRetentionDays,
        (await write({version:2,minimumRetentionDays:-1})).status,
        (await write({})).status,
        (await write({ tenant: "south", version: 2 })).status,
      ];
    });
    assert.deepEqual(checks, [1, 10, 90, 422, 422, 422]);
  },
);
