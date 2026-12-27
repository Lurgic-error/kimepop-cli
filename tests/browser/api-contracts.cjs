const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { chromium } = require("playwright");
const { signAccessToken } = require("../../templates/core/iam/tokens");
const gui = require("../../gui/server");

for (const runtime of ["go", "node"])
  test(
    runtime + " regenerated route survives inspection and typed query testing with both permissions",
    { timeout: 280000 },
    async (t) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-contract-"));
      const root = path.join(dir, "inventory");
      const db = path.join(dir, "fixture.db");
      const secret = randomBytes(36).toString("hex");
      Object.assign(process.env, {
        KIMEPOP_GUI_HOME: path.join(dir, "state"),
        AUTH_MODE: "jwt",
        JWT_SECRET: secret,
        NODE_ENV: "test",
        LOG_LEVEL: "silent",
        DATABASE_URL: db,
        DB_DRIVER: "sqlite",
      });
      const node = runtime === "node";
      const cli = (cwd, ...args) =>
        execFileSync(
          node ? process.execPath : process.env.KIMEPOP_GO || "kimepop-go",
          node ? [require.resolve("../../bin/cli"), ...args] : args,
          { cwd, stdio: "pipe" },
        );
      t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
      cli(dir, "new", "inventory", "--db", "sqlite");
      const behavior = {
        basePath: "catalog",
        permissions: { read: "catalog:read" },
        customActions: {
          nextStages: {
            from: [],
            to: [],
            builtin: "transitions",
            target: "query",
            path: "next-stages",
            method: "GET",
            permission: "product:stages",
          },
          adjust: {
            from: [],
            to: [],
            path: "adjust",
            method: "POST",
            permission: "product:adjust",
            event: "ADJUSTED",
            input: { count: { type: "integer", required: true } },
            set: { stock: "input.count" },
          },
          byCode: {
            from: [],
            to: [],
            builtin: "records",
            target: "query",
            path: "by-code",
            method: "GET",
            permission: "product:summary",
            projection: {
              filters: { ref: "sku", state: "active", tier: "priority" },
              columns: { amount: "stock" },
              limit: 5,
            },
          },
        },
      };
      cli(
        root,
        "m",
        "product",
        "-f",
        "sku:string!,active:boolean!,stock:integer!,priority:enum(low,high)!,memo:string",
        "--statuses",
        "draft,ready",
        "--module-options",
        JSON.stringify(behavior),
      );
      if (node) execFileSync(process.execPath, ["src/db.js", "migrate"], { cwd: root, stdio: "pipe" });
      else {
        cli(root, "migrate", "create", "baseline");
        cli(root, "migrate", "apply");
      }
      const server = await gui({ port: "0", chooseFolder: async () => root });
      const browser = await chromium.launch();
      const page = await browser.newPage({ viewport: { width: 1440, height: 920 } });
      const errors = [];
      page.on("pageerror", (err) => errors.push(err.message));
      page.setDefaultTimeout(22000);
      const btn = (name) => page.getByRole("button", { name, exact: true }).first();
      const click = (name) => btn(name).click();
      const post = (data, url = "/admin") =>
        page.evaluate(
          async ({ data, url }) => {
            const headers = {
              "Content-Type": "application/json",
              "X-Kimepop-Session": new URLSearchParams(location.hash.slice(1)).get("project"),
            };
            const { revision } = await (
              await fetch("/project", { method: "POST", headers, body: "{}" })
            ).json();
            const r = await fetch(url, {
              method: "POST",
              headers,
              body: JSON.stringify({ revision, id: crypto.randomUUID(), confirmed: true, ...data }),
            });
            if (!r.ok) throw Error("Console HTTP " + r.status);
            return r.json();
          },
          { data, url },
        );
      const ops = (action) => post({ action }, "/operations");
      t.after(async () => {
        await ops("stop").catch(() => {});
        await browser.close();
        server.close();
      });
      const sign = async (permissions) =>
        post({
          action: "bearer",
          token: signAccessToken({ userId: "catalog-operator", permissions }, { secret }),
        });
      const call = async (route, body, params = {}) => {
        const result = await post({ action: "call", route, params, body });
        assert.ok(result.status >= 200 && result.status < 300, route + " " + result.status);
        return result.body.data;
      };
      await page.goto("http://127.0.0.1:" + server.address().port + "/");
      await click("Open project");
      await click("Choose folder…");
      await btn("Review changes").waitFor();
      const view = async (name) => {
        const url = new URL(page.url());
        url.search = "?view=" + name + "&module=product";
        await page.goto(url.href);
      };
      const capture = async (label) => {
        if (process.env.KP_EVIDENCE)
          await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, runtime + "-" + label + ".png") });
      };
      const inspect = async (path) => {
        await view("docs");
        const search = page.getByLabel("Search Generated routes");
        await search.fill(path);
        await page
          .getByRole("row")
          .filter({ hasText: path })
          .getByRole("button", { name: "Inspect" })
          .click();
        const drawer = page.locator("dialog.adm-drawer");
        await drawer.waitFor();
        return drawer;
      };
      const old = await inspect("/api/v1/catalog/by-code");
      assert.match(await old.innerText(), /product:summary/);
      await page.keyboard.press("Escape");
      await view("endpoints");
      await click("Edit endpoints");
      await page.getByLabel("Base path").fill("stockroom");
      await click("Review endpoints");
      await click("Apply endpoints");
      await click("Edit record query byCode");
      await page.getByLabel("GET path segment").fill("stock-check");
      await page.getByLabel("Required permission").fill("product:counts");
      await page.getByLabel("Response key 1").fill("units");
      await click("Review record query");
      await click("Apply record query");
      await click("Review changes");
      await click("Apply changes");
      await click("Done");
      const pathName = "/api/v1/stockroom/stock-check";
      const drawer = await inspect(pathName);
      const body = await drawer.innerText();
      await capture("contract");
      assert.match(body, /product:counts/);
      assert.match(body, /catalog:read/);
      assert.match(body, /Query parameters/);
      assert.match(body, /tier/);
      assert.match(body, /low.*high/);
      assert.match(body, /boolean/);
      assert.match(body, /units/);
      assert.match(body, /data.truncated/);
      assert.doesNotMatch(body, /memo|amount|by-code|product:summary/);
      const sizes = [
        [320, "light", 200],
        [768, "dark", 100],
        [1440, "light", 100],
      ];
      const viewport = async (width, theme, scale) => {
        await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
        await page.setViewportSize({ width, height: 860 });
        await page.evaluate((v) => (document.documentElement.style.fontSize = v + "%"), scale);
      };
      for (const size of sizes) {
        await viewport(...size);
        await capture("contract-" + size[0]);
        assert.ok(
          await drawer.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
          "contract drawer fits " + size[0],
        );
      }
      await page.keyboard.press("Escape");
      await ops("start");
      for (let i = 0; i < 120; i++) {
        if ((await ops("status")).server.status === "Running") break;
        if (i === 119) throw Error("Could not start generated service");
        await page.waitForTimeout(500);
      }
      const claims = ["product:create", "product:counts", "catalog:read", "product:stages", "product:adjust"];
      await sign(claims);
      const created = await call("POST /api/v1/stockroom", {
        sku: "M & W",
        priority: "high",
        active: false,
        stock: 0,
        memo: "omit-from-summary",
      });
      await sign(["product:counts"]);
      await inspect(pathName);
      await click("Test request");
      await btn("Endpoint · GET " + pathName).waitFor();
      const link = new URL(page.url());
      assert.deepEqual(link.searchParams.getAll("endpoint"), ["GET " + pathName]);
      const direct = await browser.newPage();
      await direct.goto(link.href);
      await direct.getByRole("button", { name: "Endpoint · GET " + pathName, exact: true }).waitFor();
      link.searchParams.append("endpoint", "GET " + pathName);
      await direct.goto(link.href);
      await direct.getByText(/endpoint is unavailable/).waitFor();
      assert.equal(await direct.getByRole("button", { name: "Send request", exact: true }).count(), 0);
      await direct.close();
      const pick = async (name, value) => {
        await page.getByRole("button", { name: new RegExp("^" + name + " · ") }).press("Enter");
        await page.getByRole("option", { name: value, exact: true }).click();
      };
      const ref = page.getByLabel("ref · string", { exact: true });
      await ref.fill("M & W");
      await pick("tier", "high");
      await click("Documentation");
      await click("Keep editing");
      assert.equal(await ref.inputValue(), "M & W");
      await click("Send request");
      await page.getByText(/Choose a value for state/).waitFor();
      await pick("state", "false");
      await click("Send request");
      await page.getByText("HTTP 403", { exact: true }).waitFor();
      await sign(claims);
      await click("Send request");
      await page.getByText(/service session changed/).waitFor();
      await page.reload();
      await btn("Endpoint · GET " + pathName).waitFor();
      await ref.fill("M & W");
      await pick("tier", "high");
      await pick("state", "false");
      await click("Use raw query");
      const raw = page.getByLabel("Query parameters", { exact: true });
      assert.deepEqual(Object.fromEntries(new URLSearchParams(await raw.inputValue())), {
        tier: "high",
        state: "false",
        ref: "M & W",
      });
      await raw.fill("state=unknown");
      await click("Use guided fields");
      await page.getByText(/allowed value/).waitFor();
      assert.equal(await raw.inputValue(), "state=unknown");
      await raw.fill("ref=M+%26+W&tier=high&state=false");
      await click("Use guided fields");
      assert.equal(await ref.inputValue(), "M & W");
      const tier = btn("tier · high");
      await tier.press("ArrowDown");
      await page.getByRole("listbox").waitFor();
      await page.keyboard.press("Escape");
      assert.ok(await tier.evaluate((el) => el === document.activeElement));
      await click("Send request");
      await page.getByText("HTTP 200", { exact: true }).waitFor();
      const result = JSON.parse(await page.locator(".adm-code").last().innerText());
      assert.deepEqual(result.data, { items: [{ units: 0 }], truncated: false });
      for (const size of sizes) {
        await viewport(...size);
        await ref.scrollIntoViewIfNeeded();
        await capture("tester-" + size[0]);
        const bounds = await page
          .locator(".adm-actions .control > :is(input,button)")
          .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height));
        assert.equal(new Set(bounds).size, 1, "peer heights " + size[0]);
        assert.ok(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
          "tester fits " + size[0],
        );
      }
      await capture("response");
      await page.goBack();
      assert.equal(await page.getByLabel("Search Generated routes").inputValue(), pathName);
      const stages = await inspect("/api/v1/stockroom/next-stages");
      assert.match(await stages.innerText(), /destinations/);
      await click("Test request");
      await pick("stage", "draft");
      await click("Send request");
      await page.getByText("HTTP 200", { exact: true }).waitFor();
      assert.deepEqual(JSON.parse(await page.locator(".adm-code").last().innerText()).data, {
        stage: "draft",
        destinations: ["ready"],
        terminal: false,
      });
      const recordPath = "/api/v1/stockroom/{productId}";
      const action = await inspect(recordPath + "/adjust");
      assert.match(await action.innerText(), /count/);
      assert.match(await action.innerText(), /integer/);
      await click("Test request");
      await page.getByLabel("productId", { exact: true }).fill(created.productId);
      await capture("action");
      assert.equal(await page.getByLabel("JSON body", { exact: true }).count(), 1);
      await page.getByLabel("JSON body", { exact: true }).fill('{"count":6}');
      await click("Send request");
      const prompt = page.getByRole("dialog", { name: "Review API write" });
      assert.ok((await prompt.innerText()).includes(created.productId));
      await click("Cancel");
      assert.equal((await call("GET " + recordPath, undefined, { productId: created.productId })).stock, 0);
      await click("Send request");
      await click("Send POST");
      await page.getByText("HTTP 200", { exact: true }).waitFor();
      assert.equal((await call("GET " + recordPath, undefined, { productId: created.productId })).stock, 6);
      // Commit a second adjustment on the real service and drop only its
      // response to the browser. Recovery must look up the same receipt.
      const writes = [],
        lookups = [];
      await page.route("**/admin", async (intercept) => {
        const data = intercept.request().postDataJSON();
        if (data.action === "call" && data.route === "POST " + recordPath + "/adjust") {
          writes.push(data.id);
          await intercept.fetch();
          return intercept.abort("connectionreset");
        }
        if (data.action === "status") lookups.push(data.id);
        await intercept.continue();
      });
      await page.getByLabel("JSON body", { exact: true }).fill('{"count":8}');
      await click("Send request");
      await click("Send POST");
      await btn("Check status").waitFor();
      await page.reload();
      await click("Check status");
      await btn("Refresh results").waitFor();
      assert.equal(writes.length, 1);
      assert.deepEqual(lookups, writes);
      assert.equal((await call("GET " + recordPath, undefined, { productId: created.productId })).stock, 8);
      assert.deepEqual(errors, []);
    },
  );
