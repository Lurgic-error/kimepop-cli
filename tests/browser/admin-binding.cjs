const test = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os"),
  fs = require("node:fs"),
  path = require("node:path");
const { randomBytes } = require("node:crypto");
const jwt = require("jsonwebtoken");
const { execFileSync } = require("node:child_process");
const { chromium } = require("playwright");
const gui = require("../../gui/server");
const managedService = require("../fixtures/managed-service.cjs");

for (const runtime of ["go", "node"])
  test(
    runtime + " standard tenant deployment protects generated requests",
    { timeout: runtime === "go" ? 540000 : 180000 },
    async (t) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-binding-"));
      t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
      const root = path.join(dir, "catalog");
      const go = runtime === "go";
      const cli = go
        ? [process.env.KIMEPOP_GO || "kimepop-go"]
        : [process.execPath, require.resolve("../../bin/cli")];
      const key = () => randomBytes(48).toString("hex");
      const first = key(),
        second = key();
      for (const name of [
        "TENANT_ID",
        "JWT_AUDIENCE",
        "JWT_ISSUER",
        "KIMEPOP_ACCOUNT_POLICY",
        "MONGO_URI",
        "JWT_SECRET",
      ])
        delete process.env[name];
      Object.assign(process.env, {
        KIMEPOP_GUI_HOME: path.join(dir, "private"),
        DB_DRIVER: "sqlite",
        DATABASE_URL: path.join(root, "east.db"),
        AUTH_MODE: "jwt",
        LOG_LEVEL: "silent",
        NODE_ENV: "test",
      });
      const run = (cwd, ...args) => execFileSync(cli[0], [...cli.slice(1), ...args], { cwd, stdio: "pipe" });
      run(dir, "new", "catalog", "--db", "sqlite");
      run(root, "m", "product", "-f", "name:string!");
      if (go) {
        run(root, "migrate", "create", "base");
        run(root, "migrate", "apply");
      } else execFileSync(process.execPath, ["src/db.js", "migrate"], { cwd: root, stdio: "pipe" });
      assert.ok(fs.existsSync(path.join(root, "east.db")));
      // The runtime must use the named profile, never this inherited path.
      process.env.DATABASE_URL = path.join(root, "other.db");
      const server = await gui({ port: "0", chooseFolder: async () => root });
      t.after(() => server.close());
      const browser = await chromium.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
      page.setDefaultTimeout(14000);
      const button = (name) => page.getByRole("button", { name, exact: true }).last();
      const click = (name) => button(name).click();
      const fill = (name, value) =>
        page
          .locator("dialog[open]")
          .getByLabel(name, { exact: true })
          .last()
          .evaluate((field, value) => {
            field.value = value;
            field.dispatchEvent(new Event("input", { bubbles: true }));
          }, value);
      const post = (url, action, params = {}) =>
        page.evaluate(
          async ({ url, action, params }) => {
            const headers = {
              "Content-Type": "application/json",
              "X-Kimepop-Session": new URLSearchParams(location.hash.slice(1)).get("project"),
            };
            const send = (url, data) =>
              fetch("/" + url, { method: "POST", headers, body: JSON.stringify(data) });
            const { revision } = await (await send("project", {})).json();
            const response = await send(url, {
              revision,
              action,
              id: crypto.randomUUID(),
              confirmed: true,
              ...params,
            });
            return response.ok ? response.json() : { error: response.status };
          },
          { url, action, params },
        );
      await page.goto("http://127.0.0.1:" + server.address().port + "/");
      await click("Open project");
      await click("Choose folder…");
      await button("Review changes").waitFor();
      await click("Console");
      await click("Database connections");
      await click("Add connection");
      await fill("Connection name", "East storage");
      await fill("Database file", "east.db");
      await click("Test and activate");
      await page.getByText("East storage", { exact: true }).first().waitFor();
      await click("Console");
      await page.locator('[data-view="tenants"]').click();
      await click("Bind tenant");
      await fill("Tenant ID", "east");
      await fill("Private signing key", first);
      await click("Review binding");
      await page.keyboard.press("Escape");
      await click("Review binding");
      let writes = 0;
      await page.route("**/settings", async (route) => {
        if (route.request().postDataJSON().action !== "bind-tenant") return route.continue();
        writes++;
        const real = await route.fetch();
        if (go && real.ok()) return route.abort("failed");
        return route.fulfill({ response: real });
      });
      await click("Bind deployment");
      await button("Rotate signing key").waitFor();
      if (go) await page.getByText("Confirmed · Tenant settings saved.", { exact: true }).waitFor();
      assert.equal(writes, 1);
      await page.unroute("**/settings");
      await page.reload();
      await page.getByText("Bound", { exact: true }).waitFor();
      const saved = await post("settings", "read");
      assert.equal(saved.binding.tenant, "east");
      assert.equal(saved.binding.issuer, "urn:kimepop:east:issuer");
      assert.equal(saved.binding.audience, "urn:kimepop:east:service:catalog");
      assert.ok(!JSON.stringify(saved).includes(first));
      assert.equal((await post("database", "activate", { revision: saved.revision, id: "" })).error, 422);
      async function verify(secret, previous) {
        const base = await managedService(post, "start");
        try {
          const { issuer, audience } = saved.binding;
          const read = async (signing, iss = issuer, aud = audience) => {
            const token = jwt.sign({ userId: "reader", permissions: ["product:read"] }, signing, {
              issuer: iss,
              audience: aud,
              algorithm: "HS256",
              expiresIn: 120,
            });
            return (
              await fetch(base + "/api/v1/products", {
                headers: { authorization: "Bearer " + token },
                signal: AbortSignal.timeout(6000),
              })
            ).status;
          };
          assert.equal(await read(secret), 200);
          assert.equal(await read(secret, issuer, "urn:kimepop:west:service:catalog"), 401);
          assert.equal(await read(secret, "urn:kimepop:west:issuer"), 401);
          assert.equal(await read(previous || key()), 401);
        } finally {
          await managedService(post, "stop");
        }
      }
      await verify(first);
      await click("Rotate signing key");
      await fill("Private signing key", second);
      await click("Review rotation");
      await click("Replace key");
      await page.getByText("Signing key rotated.", { exact: true }).waitFor();
      await verify(second, first);
      assert.ok(!fs.existsSync(path.join(root, "other.db")));
      const storage = await page.evaluate(() =>
        JSON.stringify([sessionStorage, localStorage, document.body.innerText]),
      );
      assert.ok(!storage.includes(first) && !storage.includes(second));
      if (process.env.KP_EVIDENCE) {
        await page.waitForFunction(() => !document.querySelector("#notice").textContent);
        for (const width of [1440, 768, 320]) {
          await page.setViewportSize({ width, height: 920 });
          await page.emulateMedia({ colorScheme: width === 768 ? "dark" : "light", reducedMotion: "reduce" });
          await page.evaluate(
            (w) => (document.documentElement.style.fontSize = w === 320 ? "200%" : ""),
            width,
          );
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
          await page.screenshot({
            path: path.join(process.env.KP_EVIDENCE, runtime + "-binding-" + width + ".png"),
            fullPage: true,
          });
        }
      }
      const bound = new URL(page.url());
      bound.search = "?view=connections";
      await page.goto(bound.href);
      await button("Test East storage").waitFor();
      assert.equal(await button("Add connection").count(), 0);
      assert.equal(await button("Rename East storage").count(), 0);
      assert.equal(await button("Activate").count(), 0);
      assert.equal(await button("Test Project environment").count(), 0);
      await click("Test East storage");
      await page.getByText("Connected to east.db", { exact: true }).waitFor();
    },
  );
