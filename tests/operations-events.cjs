// Two real SQLite services. A separate process writes the second record while
// the console is closed. The lost HTTP reply is simulated after a real commit.
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { test } = require("node:test"),
  assert = require("node:assert/strict");
const { randomBytes, createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { chromium } = require("playwright");
const jwt = require("jsonwebtoken");

for (const go of [false, true])
  test(
    (go ? "Go" : "Node") +
      " reconciles authorized service notifications while protecting record and subject scope",
    { timeout: 155000 },
    async (t) => {
      const old = { ...process.env },
        dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-missed-")));
      const root = path.join(dir, "demo"),
        signing = randomBytes(32).toString("hex");
      t.after(() => {
        process.env = old;
        fs.rmSync(dir, { recursive: true, force: true });
      });
      for (const key of [
        "TENANT_ID",
        "JWT_AUDIENCE",
        "JWT_ISSUER",
        "KIMEPOP_IAM_ORIGIN",
        "KIMEPOP_ACCOUNT_POLICY",
      ])
        delete process.env[key];
      Object.assign(process.env, {
        KIMEPOP_GUI_HOME: path.join(dir, "home"),
        AUTH_MODE: "jwt",
        JWT_SECRET: signing,
        NODE_ENV: "test",
        LOG_LEVEL: "silent",
        DB_DRIVER: "sqlite",
        DATABASE_URL: path.join(dir, "demo.db"),
      });
      const cli = go ? [process.env.KIMEPOP_GO] : [process.execPath, require.resolve("../bin/cli")];
      const run = (cwd, ...args) => execFileSync(cli[0], [...cli.slice(1), ...args], { cwd, stdio: "pipe" });
      run(dir, "new", "demo", "--db", "sqlite");
      for (const mod of ["product", "customer"])
        run(root, "m", mod, "-f", "name:string!", ...(go ? ["--module-options", '{"auditTrail":true}'] : []));
      const policy = path.join(
        root,
        go ? "internal/modules/product/hooks.go" : "src/modules/product/policies/product.policy.js",
      );
      const source = fs.readFileSync(policy, "utf8");
      const customized = go
        ? source.replace("return true", 'return actor["userId"] != "history-denied"')
        : source.replace(
            "return true; // kimepop:policy-stub",
            "return actor?.userId !== 'history-denied'; // fixture check",
          );
      assert.notEqual(customized, source);
      fs.writeFileSync(policy, customized);
      if (!go) {
        const file = path.join(root, "src/core/audit/durable.js");
        fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("journalId:", "previousName:"));
        run(root, "upgrade", "--allow-dirty");
        assert.ok(fs.readFileSync(file, "utf8").includes("journalId:"));
      }
      assert.equal(fs.readFileSync(policy, "utf8"), customized);
      if (go) {
        run(root, "migrate", "create", "base");
        run(root, "migrate", "apply");
      } else execFileSync(process.execPath, ["src/db.js", "migrate"], { cwd: root, stdio: "pipe" });
      const browser = await chromium.launch();
      let gui, page, project;
      const close = async () => {
        if (page) await page.close();
        if (gui) await new Promise((resolve) => gui.close(resolve));
        gui = page = null;
      };
      t.after(async () => {
        await close();
        await browser.close();
      });
      const btn = (name) => page.getByRole("button", { name, exact: true }).last();
      const errors = [];
      const post = (endpoint, action, payload = {}) =>
        page.evaluate(
          async ({ endpoint, action, payload }) => {
            const send = (route, d) =>
              fetch("/" + route, {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  "X-Kimepop-Session": new URLSearchParams(location.hash.slice(1)).get("project"),
                },
                body: JSON.stringify(d),
              });
            const { revision } = await (await send("project", {})).json();
            const response = await send(endpoint, {
              revision,
              id: crypto.randomUUID(),
              confirmed: true,
              action,
              ...payload,
            });
            return response.ok ? response.json() : { error: response.status };
          },
          { endpoint, action, payload },
        );
      const ops = (a, p) => post("operations", a, p),
        admin = (a, p) => post("admin", a, p);
      const startup = async () => {
        gui = await require("../gui/server")({ port: "0", chooseFolder: async () => root });
        const origin = "http://127.0.0.1:" + gui.address().port;
        page = await browser.newPage({ viewport: { width: 1440, height: 940 }, reducedMotion: "reduce" });
        page.on("pageerror", (e) => errors.push(e.name));
        page.setDefaultTimeout(8000);
        await page.goto(origin);
        await btn("Open project").click();
        await btn("Choose folder…").click();
        await btn("Review changes").waitFor();
        project = await page.evaluate(async () =>
          (
            await fetch("/project", {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "X-Kimepop-Session": new URLSearchParams(location.hash.slice(1)).get("project"),
              },
              body: "{}",
            })
          ).json(),
        );
        await ops("start");
        for (let i = 0; i < 320; i++) {
          const { server } = await ops("status");
          if (server?.status === "Running") {
            await page.goto(origin + "/?view=events" + new URL(page.url()).hash);
            // Open the actual inbox before issuing test-only account switches.
            // A page load can finish before the first service status arrives.
            await page.getByRole("heading", { name: "Subscriptions", exact: true }).waitFor();
            return server.origin;
          }
          await page.waitForTimeout(180);
        }
        throw Error("Managed service failed to start");
      };
      const token = (permissions, userId = "owner-test") =>
        jwt.sign({ userId, permissions }, signing, { expiresIn: "3m" });
      const write = async (origin, id) => {
        const res = await fetch(origin + "/api/v1/products" + (id ? "/" + id : ""), {
          method: id ? "PATCH" : "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer " + token(["product:create", "product:update"]),
          },
          body: JSON.stringify(id ? { version: 1, name: "private-after" } : { name: "private-before" }),
        });
        assert.equal(res.status, id ? 200 : 201);
        return (await res.json()).data.productId;
      };
      const grants = [
        "product:read",
        go ? "product:audit" : "console:audit",
        go ? "product:auditExport" : "console:auditExport",
      ];
      async function login(permissions = grants, userId) {
        assert.equal((await admin("bearer", { token: token(permissions, userId) })).status, 200);
        return (await admin("describe")).archiveScope;
      }
      const check = async (recordId, archiveScope, extra = {}) =>
        admin("recover-events", {
          module: "product",
          recordId,
          archiveScope,
          version: (await ops("status")).version,
          ...extra,
        });
      const host = await startup(),
        earlier = await write(host);
      await page.waitForTimeout(120);
      const subscription = { events: ["domain"], match: "suffix", filter: "CREATED", modules: ["product"] };
      await ops("notify", subscription);
      const live = await write(host);
      for (let i = 0; i < 40 && !(await ops("status")).inbox.length; i++) await page.waitForTimeout(50);
      assert.equal((await ops("status")).inbox.length, 1);
      assert.equal((await check(live, (await admin("describe")).archiveScope)).error, 422);
      assert.equal((await check(live, await login(grants.slice(0, 2)))).error, 422);
      const scope = await login();
      const match = await check(live, scope);
      assert.deepEqual(
        match.events?.map((e) => [e.name, e.delivery]),
        [["PRODUCT_CREATED", "Live"]],
      );
      assert.deepEqual((await check(earlier, scope)).events, []);
      assert.equal((await check(live, scope, { module: "customer" })).error, 422);
      assert.equal((await check(live, scope, { version: -1 })).error, 422);
      assert.equal((await check(live, scope, { recordId: "../all" })).error, 422);
      await ops("stop");
      for (let i = 0; i < 120 && (await ops("status")).server.status !== "Stopped"; i++)
        await page.waitForTimeout(100);
      await close();
      const runtime = require("../gui/operation-runtime").runtime(
        { root, stateDir: dir, env: () => process.env },
        () => {},
        () => {},
      );
      let missed, pending;
      try {
        await runtime.start(project.design, project.revision, new AbortController().signal, [], null, null);
        missed = await write(runtime.origin());
        pending = await write(runtime.origin());
        await write(runtime.origin(), missed);
      } finally {
        await runtime.stop();
      }
      await startup();
      const other = await login(grants, "other-test");
      const current = await login();
      assert.equal((await check(missed, other)).error, 422);
      assert.equal((await check(live, current)).events[0].delivery, "Live");
      const stateDir = path.join(
        process.env.KIMEPOP_GUI_HOME,
        createHash("sha256").update(root).digest("hex"),
      );
      const settings = path.join(stateDir, "settings.json");
      assert.equal(fs.existsSync(settings), false);
      require("../gui/settings").writeJSON(settings, {
        active: "other",
        profiles: [{ id: "other", driver: "sqlite", name: "Other", uri: process.env.DATABASE_URL }],
        values: {},
      });
      assert.equal((await check(missed, current)).error, 422);
      fs.unlinkSync(settings);
      const capture = async (suffix) => {
        if (process.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(
              process.env.KP_EVIDENCE,
              "recovered-" + (go ? "go" : "node") + "-" + suffix + ".png",
            ),
          });
      };
      await btn("Recover events").click();
      const choose = page.getByRole("button", { name: "Module · product" });
      await choose.press("Enter");
      await page.getByRole("option", { name: "product", exact: true }).waitFor();
      await page.keyboard.press("Escape");
      assert.ok(await choose.evaluate((el) => document.activeElement === el));
      await choose.click();
      await page.getByRole("option", { name: "product", exact: true }).click();
      await btn("Check history").click();
      await page.getByText("Enter the record ID.").waitFor();
      await page.getByLabel("Record ID", { exact: true }).fill(missed);
      await page.keyboard.press("Escape");
      await btn("Keep editing").click();
      assert.equal(await page.getByLabel("Record ID", { exact: true }).inputValue(), missed);
      await btn("Check history").press("Enter");
      await page.getByText("Recovered now", { exact: true }).waitFor();
      const preview = page.locator("dialog[open]").last();
      const text = await preview.innerText();
      assert.match(text, /PRODUCT_CREATED/);
      assert.match(text, /1 match · 1 recovered now/);
      assert.doesNotMatch(text, /PRODUCT_UPDATED|private-|owner-test/);
      await capture("wide");
      await page.setViewportSize({ width: 320, height: 550 });
      await page.emulateMedia({ colorScheme: "dark" });
      await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
      await page.getByText("Recovered now", { exact: true }).scrollIntoViewIfNeeded();
      assert.ok(await preview.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
      await capture("narrow");
      await page.keyboard.press("Escape");
      assert.ok(await btn("Recover events").evaluate((el) => document.activeElement === el));
      await page.setViewportSize({ width: 768, height: 900 });
      await page.evaluate(() => (document.documentElement.style.fontSize = ""));
      const ids = [],
        receipts = [];
      await page.route("**/admin", async (route) => {
        const input = route.request().postDataJSON();
        if (input.action !== "recover-events") return route.continue();
        ids.push(input.id);
        const result = await route.fetch();
        assert.equal(result.status(), 200);
        assert.equal((await result.json()).events[0].delivery, "Recovered now");
        return route.abort();
      });
      await page.route("**/operations", async (route) => {
        const input = route.request().postDataJSON();
        if (input.action === "lookup") receipts.push(input.id);
        return route.continue();
      });
      await btn("Recover events").click();
      await page.getByLabel("Record ID", { exact: true }).fill(pending);
      await page.emulateMedia({ forcedColors: "active" });
      await capture("forced");
      await page.emulateMedia({ forcedColors: "none" });
      assert.deepEqual(
        await page
          .locator("dialog[open] footer button")
          .evaluateAll((buttons) => [...new Set(buttons.map((b) => b.offsetHeight))]),
        [42],
      );
      await capture("draft");
      await btn("Check history").click();
      await btn("Check status").waitFor();
      await page.reload();
      await btn("Recover events").waitFor();
      await page.getByText(/host saved the notification check/).waitFor();
      await capture("receipt");
      assert.equal(ids.length, 1);
      assert.deepEqual(receipts, ids);
      await page.unroute("**/admin");
      await page.unroute("**/operations");
      assert.equal((await check(pending, current)).events[0].delivery, "Recovered earlier");
      const seen = await check(missed, current);
      assert.deepEqual(
        seen.events.map((e) => e.delivery),
        ["Recovered earlier"],
      );
      assert.equal(
        (await check(missed, await login(grants, "other-test"))).events[0].delivery,
        "Recovered now",
      );
      assert.equal((await check(missed, await login())).events[0].delivery, "Recovered earlier");
      assert.equal((await check(missed, await login(["product:read"]))).error, 422);
      assert.equal((await check(missed, await login(grants, "history-denied"))).error, 422);
      const inbox = (await ops("status")).inbox;
      assert.deepEqual(
        inbox.map((x) => [x.message, x.module]),
        [["PRODUCT_CREATED", "product"]],
      );
      assert.ok(!JSON.stringify(seen).includes(missed));
      const saved = fs.readFileSync(path.join(stateDir, "operations.json"), "utf8");
      assert.ok(!saved.includes(missed) && !saved.includes(live) && !saved.includes(pending));
      assert.doesNotMatch(saved, /private-|owner-test|other-test/);
      await ops("notify", { events: [] });
      assert.equal((await check(live, await login())).error, 422);
      assert.deepEqual(errors, []);
    },
  );

test("recovery markers bound to owner and module exclude late duplicates and unrelated actions", () => {
  const notices = require("../gui/operation-notices");
  const data = { events: ["domain"], version: 1, notices: notices.windowFor("active") };
  data.notices.since = 1000;
  const id = randomBytes(16).toString("hex");
  const digest = createHash("sha256").update(id).digest("hex");
  const options = {
    version: 1,
    owner: "owner",
    domain: "inventory",
    group: { name: "product", idField: "productId" },
    events: [
      { event: digest, action: "PRODUCT_CREATED", at: new Date(1200).toISOString() },
      { event: digest, action: "PRODUCT_SECRET_CREATED", at: new Date(1300).toISOString() },
      { event: digest, action: "PRODUCT_CREATED", at: new Date(950).toISOString() },
    ],
  };
  const result = notices.plan(data, "active", options, () => true);
  assert.deepEqual(
    result.result.events.map((x) => x.name),
    ["INVENTORY_PRODUCT_CREATED"],
  );
  data.notices = result.notices;
  assert.equal(notices.live(data, "active", "product", id, "INVENTORY_PRODUCT_CREATED"), false);
  assert.equal(notices.live(data, "active", "product", id, "INVENTORY_PRODUCT_PAID"), true);
  assert.equal(notices.live(data, "active", "order", id, "ORDER_CREATED"), true);
  assert.throws(() => notices.plan(data, "previous", options, () => true));
  assert.throws(() => notices.plan(data, "active", { ...options, owner: null }, () => true));
  const entries = Object.fromEntries(Array.from({ length: 4096 }, (_, index) => [index, "live"]));
  data.notices.seen = entries;
  assert.throws(() => notices.plan(data, "active", options, () => true));
  assert.equal(notices.live(data, "active", "product", id, "INVENTORY_PRODUCT_CREATED"), true);
  assert.ok(data.notices.since > 1000);
  assert.equal(notices.plan(data, "active", options, () => true).result.events.length, 0);
});
