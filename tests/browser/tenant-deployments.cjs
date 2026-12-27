// Two simultaneous, independently authenticated, service processes from
// one generated application. Each receives only its own database profile.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
const crypto = require("node:crypto");
const { chromium } = require("playwright");
const { execFileSync } = require("node:child_process");
const gui = require("../../gui/server");
const managedService = require("../fixtures/managed-service.cjs");
const jwt = require("jsonwebtoken");
const createKey = () => crypto.randomBytes(38).toString("base64url");
const network = process.env.KP_TENANT_FIXTURE === "1";
for (const driver of network ? ["postgres", "mysql", "mongodb"] : ["sqlite"])
  for (const runtime of ["go", "node"])
    test(
      runtime +
        (network ? " " + driver : "") +
        " serves two isolated tenant deployments of one project through the GUI",
      // Both tenants start their own generated service before isolation checks.
      { timeout: 240000 + 2 * 210000 },
      async (t) => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-tenant-ui-"));
        t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
        const root = path.join(tmp, "catalog");
        process.env.KIMEPOP_GUI_HOME = path.join(tmp, "private");
        process.env.DATABASE_URL = path.join(root, "wrong.db");
        process.env.AUTH_MODE = "dev";
        process.env.JWT_SECRET = createKey();
        const cli =
          runtime === "go"
            ? [process.env.KIMEPOP_GO || "kimepop-go"]
            : [process.execPath, require.resolve("../../bin/cli")];
        const run = (cwd, ...a) =>
          execFileSync(cli[0], [...cli.slice(1), ...a], { cwd, stdio: "pipe", timeout: 60000 });
        const fixture = network
          ? await require(path.join(process.cwd(), "tenants.cjs"))(runtime, driver)
          : null;
        run(tmp, "new", "catalog", "--db", driver);
        run(root, "m", "product", "-f", "name:string!,memo:encrypted");
        const server = await gui({ port: "0", chooseFolder: async () => root });
        t.after(() => server.close());
        const browser = await chromium.launch();
        t.after(() => browser.close());
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
        page.setDefaultTimeout(20000);
        const errors = [];
        page.on("pageerror", (e) => errors.push(e.message));
        const base = "http://127.0.0.1:" + server.address().port + "/";
        await page.goto(base);
        const button = (name) => page.getByRole("button", { name, exact: true }).last(),
          click = (name) => button(name).click();
        const shot = async (label, width) => {
          await page.setViewportSize({ width, height: width === 320 ? 700 : 900 });
          await page.emulateMedia({
            colorScheme: width === 1440 ? "light" : "dark",
            reducedMotion: "reduce",
          });
          await page.evaluate(
            (w) => (document.documentElement.style.fontSize = w === 320 ? "200%" : ""),
            width,
          );
          if (process.env.KP_EVIDENCE)
            await page.screenshot({
              path: path.join(
                process.env.KP_EVIDENCE,
                runtime + (network ? "-" + driver : "") + "-deployment-" + label + "-" + width + ".png",
              ),
            });
          assert.ok(
            await page.evaluate(
              () =>
                innerWidth >= document.documentElement.scrollWidth &&
                [...document.querySelectorAll("dialog[open]")].every((d) => d.scrollWidth <= d.clientWidth),
            ),
          );
        };
        const post = async (path, data, token) =>
          page.evaluate(
            async ({ path, data, token }) => {
              const r = await fetch("/" + path, {
                method: "POST",
                headers: {
                  "content-type": "application/json",
                  "x-kimepop-session": token || new URLSearchParams(location.hash.slice(1)).get("project"),
                },
                body: JSON.stringify(data),
              });
              return r.ok ? await r.json() : { error: r.status };
            },
            { path, data, token },
          );
        await click("Open project");
        await click("Choose folder…");
        await click("Console");
        await page.locator('[data-view="tenants"]').click();
        const primary = page.url();
        const newButton = button("New tenant");
        await newButton.waitFor();
        await shot("empty", 1440);
        const tenants = { east: { key: createKey() }, west: { key: createKey() } };
        const privateFields = new Set();
        if(!network){
          let delayed;
          await page.route("**/tenants",async route=>{
            const data=route.request().postDataJSON();
            if(data.action!=="commit")return route.continue();
            delayed=data;
            return route.abort("failed");
          });
          await click("New tenant");
          const dialog=page.getByRole("dialog",{name:"New tenant",exact:true});
          await dialog.getByLabel("Tenant ID",{exact:true}).fill("withdrawn");
          await dialog.getByLabel("Tenant signing key",{exact:true}).fill(createKey());
          await click("Review tenant");
          await click("Create tenant");
          await click("Check status");
          await click("Cancel request");
          await click("Cancel setup");
          await page.getByText(/No deployment was created/).waitFor();
          await page.unroute("**/tenants");
          assert.equal((await post("tenants",delayed)).error,422);
          assert.deepEqual((await post("tenants",{action:"list"})).tenants,[]);
          assert.ok(await newButton.isEnabled());
        }
        let commits = 0;
        for (const [name, info] of Object.entries(tenants)) {
          await click("New tenant");
          const dialog = page.locator("dialog[open]").last();
          const fill = (label, value) => dialog.getByLabel(label, { exact: true }).fill(value);
          await fill("Tenant ID", name);
          await fill("Service purpose", "orders");
          if (name === "east") {
            await page.keyboard.press("Escape");
            await click("Keep editing");
            assert.equal(await dialog.getByLabel("Tenant ID", { exact: true }).inputValue(), name);
            await shot("create", 768);
            await page.route("**/tenants", async (route) => {
              if (route.request().postDataJSON().action !== "commit") return route.continue();
              commits++;
              const result = await route.fetch({ timeout: 90000 });
              assert.equal(result.status(), 200);
              return route.abort("failed");
            });
          }
          await fill("Tenant signing key", info.key);
          if (network) {
            const { connection, wrong, owner } = fixture.accounts[name];
            if (owner) await fill("One-time provisioning connection", owner);
            if (name === "east") {
              const invalid = await post("tenants", {
                action: "review",
                tenant: name,
                purpose: "orders",
                secret: info.key,
                connection: wrong,
                owner,
                revision: (await post("project", {})).revision,
              });
              assert.equal(invalid.error, 422);
            }
            await fill("Tenant connection", connection);
          }
          await click("Review tenant");
          await dialog.getByText("urn:kimepop:" + name + ":service:catalog", { exact: true }).waitFor();
          assert.doesNotMatch(await dialog.innerText(), new RegExp(info.key));
          await click("Create tenant");
          if (name === "east") {
            await button("Check status").waitFor({timeout:90000});
            await page.reload();
            await page.unroute("**/tenants");
          }
          // A direct commit and a recovered commit use the same provisioning budget.
          await button("Open " + name).waitFor({ timeout: 90000 });
          assert.equal(commits, 1);
          const registry = await post("tenants", { action: "list" });
          assert.ok(!JSON.stringify(registry).includes(info.key));
          info.id = registry.tenants.find((t) => t.tenant === name).id;
          assert.ok(info.id);
          if (fixture) {
            const { pass, owner } = fixture.accounts[name];
            assert.ok(!JSON.stringify(registry).includes(pass));
            if (owner) {
              const privateDir = process.env.KIMEPOP_GUI_HOME;
              const data = fs.readFileSync(
                path.join(privateDir, fs.readdirSync(privateDir)[0], "deployments", info.id, "settings.json"),
                "utf8",
              );
              assert.ok(!data.includes(new URL(owner).password));
            }
          }
          assert.equal(
            (await post("tenants", { action: "commit", confirmed: true, id: info.id })).error,
            422,
          );
          await click("Open " + name);
          await page
            .getByText("Tenant · " + name, { exact: true })
            .first()
            .waitFor();
          info.token = new URLSearchParams(new URL(page.url()).hash.slice(1)).get("project");
          const setting = await post("settings", { action: "read" });
          assert.equal(setting.binding.tenant, name);
          assert.equal(setting.binding.purpose, "orders");
          assert.equal(setting.fieldProtection, "configured");
          const storage = process.env.KIMEPOP_GUI_HOME;
          const location = path.join(storage, fs.readdirSync(storage)[0], "deployments", info.id);
          const privateValues = JSON.parse(fs.readFileSync(path.join(location, "settings.json"))).values;
          const fieldKey = privateValues.KIMEPOP_FIELD_KEY;
          assert.ok(fieldKey && Buffer.from(fieldKey, "base64").length === 32);
          assert.ok(!privateFields.has(fieldKey));
          assert.ok(![info.key, privateValues.ENCRYPTION_KEY, process.env.KIMEPOP_FIELD_KEY].includes(fieldKey));
          assert.ok(!JSON.stringify([registry, setting]).includes(fieldKey));
          privateFields.add(fieldKey);
          if (name === "east" && !network) {
            const tab = await browser.newPage();
            tab.setDefaultTimeout(9000);
            tab.on("pageerror", (e) => errors.push(e.message));
            const route = (view) => tab.goto(base + "?view=" + view + "#project=" + info.token);
            const action = (label) => tab.getByRole("button", { name: label, exact: true });
            await route("connections");
            await tab.getByRole("heading", { name: /Connection profiles/ }).waitFor();
            assert.equal(await action("Add connection").count(), 0);
            assert.equal(await action("Activate").count(), 0);
            assert.equal(await tab.getByText("Project environment", { exact: true }).count(), 0);
            await action("Test Tenant east").click();
            await tab.getByText("Connected to service.db", { exact: true }).waitFor();
            await route("environment");
            await tab.getByText("Service configuration", { exact: true }).waitFor();
            for (const name of [
              "Tenant ID",
              "JWT audience",
              "JWT issuer",
              "Service purpose",
              "Authentication",
            ]) {
              assert.equal(await tab.getByLabel(name, { exact: true }).isEditable(), false);
            }
            await route("migrations");
            await action("Review schema").waitFor();
            assert.equal(await action("Initialize database").count(), 0);
            await route("backups");
            await action("Create backup").waitFor();
            for (const width of [1440, 768, 320]) {
              await tab.setViewportSize({ width, height: 890 });
              await tab.emulateMedia({
                colorScheme: width === 768 ? "dark" : "light",
                forcedColors: width === 320 ? "active" : "none",
                reducedMotion: "reduce",
              });
              await tab.evaluate(
                (w) => (document.documentElement.style.fontSize = w === 320 ? "200%" : ""),
                width,
              );
              assert.ok(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
              if (process.env.KP_EVIDENCE)
                await tab.screenshot({
                  path: path.join(process.env.KP_EVIDENCE, runtime + "-bound-" + width + ".png"),
                  fullPage: true,
                });
            }
            await tab.close();
          }
          assert.equal(
            (
              await post("settings", {
                action: "update",
                revision: setting.revision,
                confirmed: true,
                values: { SERVICE_PURPOSE: "other" },
              })
            ).error,
            422,
          );
          const scope = await post("project", {});
          assert.equal(
            (await post("review", { task: "generate", revision: scope.revision, design: scope.design }))
              .error,
            422,
          );
          assert.equal((await post("tenants", { action: "list" })).error, 422);
          const operations = (endpoint, action, payload) =>
            post(endpoint, { action, revision: scope.revision, confirmed: action === "start", ...payload });
          info.origin = await managedService(operations, "start");
          assert.ok(info.origin, "tenant server is running");
          await click("Switch tenant");
          await button("New tenant").waitFor();
          assert.equal(new URL(primary).hash, new URL(page.url()).hash);
        }
        for (const width of [320, 768, 1440]) await shot("list", width);
        const request = async (name, actor = name, claims = {}, body, suffix = "") => {
          const token = jwt.sign(
            {
              userId: "fixture",
              permissions: ["product:read", "product:create"],
              tenant: actor,
              purpose: "orders",
              ...claims,
            },
            tenants[actor].key,
            {
              issuer: "urn:kimepop:" + actor + ":issuer",
              audience: "urn:kimepop:" + actor + ":service:catalog",
              expiresIn: 120,
            },
          );
          const res = await fetch(tenants[name].origin + "/api/v1/products" + suffix, {
            method: body ? "POST" : "GET",
            headers: { authorization: "Bearer " + token, "content-type": "application/json" },
            body: body ? JSON.stringify(body) : undefined,
            signal: AbortSignal.timeout(6000),
          });
          return { status: res.status, body: await res.json() };
        };
        const memo = createKey();
        const created = await request("east", "east", {}, { name: "isolated-east", memo });
        assert.equal(created.status, 201);
        assert.ok(!JSON.stringify(created.body).includes(memo));
        const id = created.body.data.productId;
        const retrieved = await request("east", "east", {}, null, "/" + id);
        assert.equal(retrieved.status, 200);
        assert.ok(!JSON.stringify(retrieved.body).includes(memo));
        assert.equal((await request("west", "west", {}, null, "/" + id)).status, 404);
        assert.equal((await request("east", "west")).status, 401);
        assert.equal((await request("west", "east")).status, 401);
        for (const invalid of [
          { tenant: "west" },
          { purpose: "billing" },
          { purpose: undefined },
          { tenantId: "west" },
        ])
          assert.equal((await request("east", "east", invalid)).status, 401);
        assert.doesNotMatch(JSON.stringify((await request("west")).body), /isolated-east/);
        assert.equal((await request("west", "west", {}, { name: "isolated-west", memo })).status, 201);
        for (const info of Object.values(tenants)) {
          const current = await post("project", {}, info.token);
          assert.ok(
            !(
              await post(
                "operations",
                { action: "stop", id: crypto.randomUUID(), confirmed: true, revision: current.revision },
                info.token,
              )
            ).error,
          );
          const local = await page.evaluate(() =>
            JSON.stringify([localStorage, sessionStorage, document.body.innerText]),
          );
          assert.ok(!local.includes(info.key));
          for (const fieldKey of privateFields) assert.ok(!local.includes(fieldKey));
        }
        assert.equal(privateFields.size, 2);
        if (fixture) {
          const registry = await post("tenants", { action: "list" });
          const undo = await fixture.verify(registry.tenants);
          const east = tenants.east;
          const { revision } = await post("database", { action: "read" }, east.token);
          const test = () => post("database", { action: "test", revision }, east.token);
          try {
            assert.equal((await test()).error, 422);
          } finally {
            await undo();
          }
          assert.ok((await test()).database);
        }
        const east = tenants.east;
        const from = await post("database", { action: "read" }, east.token);
        const dbCall = (action, extra) =>
          post("database", { revision: from.revision, action, ...extra }, east.token);
        const prep = await dbCall("prepare", { operation: "backup" });
        assert.ok(prep.id);
        const backup = await dbCall("commit", { confirmed: true, id: prep.id });
        assert.equal(backup.status, "complete");
        const { name: target, connection: uri, pass } = fixture?.accounts.recovery || { name: "inspection" };
        const restore = { operation: "restore", target, uri, backup: backup.id };
        if (fixture) {
          assert.equal(
            (await dbCall("prepare", { ...restore, uri: fixture.accounts.west.connection })).error,
            422,
          );
          const plan = await dbCall("prepare", restore);
          assert.ok(plan.id, "prepared verified restore");
          assert.ok(!JSON.stringify(plan).includes(pass));
          assert.equal(
            (await dbCall("commit", { id: plan.id, confirmed: true, uri: fixture.accounts.west.connection }))
              .error,
            422,
          );
        }
        await page.goto(base + "?view=backups#project=" + east.token);
        await page.getByRole("heading", { name: /Recovery history/ }).waitFor();
        await click("Restore copy");
        await page.getByLabel("New database name", { exact: true }).fill(target);
        if (fixture) await page.getByLabel("Recovery connection", { exact: true }).fill(uri);
        await click("Review restore");
        await button("Restore " + target).waitFor();
        await page.keyboard.press("Escape");
        assert.equal(await page.getByLabel("New database name", { exact: true }).inputValue(), target);
        await click("Review restore");
        await click("Restore " + target);
        await page
          .getByText("Restored " + target + ". Your original connection is still active.", { exact: true })
          .waitFor();
        if (fixture) {
          assert.equal((await dbCall("prepare", restore)).error, 422);
          assert.ok(!JSON.stringify(await dbCall("read", {})).includes(pass));
          await fixture.verifyRecovery();
        }
        const after = await dbCall("read", {});
        assert.equal(after.active, east.id);
        assert.equal(after.profiles.length, 1);
        const copy = after.history.find((item) => item.operation === "restore");
        assert.equal(copy.status, "complete");
        if (!fixture) {
          const privateDir = process.env.KIMEPOP_GUI_HOME;
          const data = fs.readFileSync(
            path.join(privateDir, fs.readdirSync(privateDir)[0], "deployments", east.id, copy.id + ".db"),
          );
          assert.ok(data.includes("isolated-east"));
          assert.ok(!data.includes("isolated-west"));
        }
        run(root, "m", "supplier", "-f", "name:string!");
        await page.goto(base + "?view=migrations" + new URL(primary).hash);
        await button("Review schema").waitFor();
        await click("Prepare revision");
        const prompt = page.getByRole("dialog", { name: "Review revision file", exact: true });
        await prompt.waitFor();
        assert.match(await prompt.innerText(), /supplier/i);
        await click("Rename revision");
        await page.getByLabel("Revision name", { exact: true }).fill("add-supplier");
        await click("Update preview");
        await prompt
          .getByText(/add-supplier[.]json/)
          .first()
          .waitFor();
        // The CLI rechecks the reviewed source before creating the file. Await
        // that one write independently of the browser's UI interaction budget.
        const [response] = await Promise.all([
          page.waitForResponse(
            (r) => new URL(r.url()).pathname === "/fields/apply" && r.request().method() === "POST",
            { timeout: 90000 },
          ),
          click("Create revision file"),
        ]);
        assert.equal(response.status(), 200);
        const revisionResult = await response.json();
        assert.equal(revisionResult.kind, "source");
        assert.equal(revisionResult.status, "complete");
        assert.match(revisionResult.file, /add-supplier[.]json$/);
        await page.getByRole("dialog", { name: "Revision file created", exact: true }).waitFor();
        await click("Done");
        assert.ok(!fs.existsSync(process.env.DATABASE_URL));
        for (const tenant of Object.values(tenants)) {
          const dbStatus = await post("project", {}, tenant.token);
          const preview = await post(
            "fields/revision",
            { wholeProject: true, revision: dbStatus.revision },
            tenant.token,
          );
          assert.ok(preview.id);
          assert.equal(preview.kind, "revision");
          assert.match(preview.file, /add-supplier[.]json$/);
          assert.equal(preview.versions.at(-1).phase, "pending");
          assert.equal(preview.count, 1);
          if (tenant === east) {
            const outcome = await post(
              "fields/apply",
              { kind: "revision", id: preview.id, confirmed: true },
              tenant.token,
            );
            assert.equal(outcome.status, "complete");
          }
        }
        assert.ok(!fs.existsSync(process.env.DATABASE_URL));
        assert.deepEqual(errors, []);
      },
    );
