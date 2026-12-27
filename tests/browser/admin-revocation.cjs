const test = require("node:test");
const assert = require("node:assert/strict");
const { randomBytes, randomUUID } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const path = require("node:path"),
  fs = require("node:fs"),
  os = require("node:os");
const project = require("../../gui/project");

async function workspace(t, dir, runtime, embedded) {
  const { chromium } = require("playwright");
  const { unzipSync, strFromU8 } = require("fflate");
  const gui = require("../../gui/server");
  const browser = await chromium.launch();
  const host = await gui({ port: "0", chooseFolder: null });
  const input = path.join(dir, "stock.kimepop.json");
  const design = JSON.parse(
    fs.readFileSync(path.resolve(__dirname, "../../docs/designs/go-standalone.kimepop.json")),
  );
  delete design.iam;
  design.runtime = runtime;
  if (embedded)
    design.modules.push({
      name: "supplier/contact",
      domain: "",
      service: "vendors",
      statuses: [],
      fields: [{ name: "name", type: "string", required: true, array: false, arg: "" }],
    });
  const sqlIAM=runtime==="node" && process.env.KP_ACCOUNT_SQL==="sqlite";
  design.nodeDatabase = embedded && !sqlIAM ? "mongodb" : "sqlite";
  fs.writeFileSync(input, JSON.stringify(design));
  const issuer = embedded ? "stock-api" : "identity";
  const prefix = "stock-api/services/" + issuer + "/";
  function inspect(bytes) {
    const archive = unzipSync(bytes);
    const manifest = JSON.parse(strFromU8(archive["stock-api/services.json"])).services;
    assert.deepEqual(
      manifest.filter((s) => s.identity).map((s) => s.name),
      [issuer],
    );
    assert.equal(manifest.length, embedded ? 2 : 3);
    if(sqlIAM) assert.equal(manifest.find(service=>service.identity).database,"sqlite");
    assert.equal(manifest.find((s) => s.name === "vendors").identity, false);
    const catalogue = archive[prefix + ".kimepop/consumer-permissions.json"];
    assert.ok(catalogue, "No consumer permission catalog for " + issuer);
    const permissions = JSON.parse(strFromU8(catalogue));
    assert.ok(permissions.includes("supplier:read"));
    assert.equal(permissions.includes("product:read"), !embedded);
    assert.ok(!permissions.some((p) => p.includes("*") || /^(users?|roles?|auth|sessions?):/.test(p)));
    return archive;
  }
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 920 } });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const url = "http://127.0.0.1:" + host.address().port + "/?view=services";
    const button = (name) => page.getByRole("button", { name, exact: true });
    const download = async (name) => {
      const [file] = await Promise.all([
        page.waitForEvent("download", { timeout: 90000 }),
        button(name).click(),
      ]);
      return fs.readFileSync(await file.path());
    };
    await page.goto(url);
    const picker = page.waitForEvent("filechooser");
    await button("Open design").click();
    await (await picker).setFiles(input);
    await page.getByRole("dialog").getByRole("button", { name: "Open design", exact: true }).click();
    await page.waitForFunction(
      () => JSON.parse(localStorage.getItem("kimepop.design.1"))?.name === "stock-api",
    );
    await page.goto(url);
    const mode = embedded ? "Embedded" : "Standalone";
    if (embedded) await button("External").press("ArrowRight");
    else {
      await button("Standalone").click();
      if(sqlIAM) {
        await button("IAM database · MongoDB").click();
        await page.getByRole("option",{name:"SQLite",exact:true}).click();
      }
    }
    await page.reload();
    assert.equal(await button(mode).getAttribute("aria-pressed"), "true");
    for (const [width, colorScheme] of [
      [1440, "light"],
      [768, "dark"],
      [320, "dark"],
    ]) {
      await page.setViewportSize({ width, height: 930 });
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      await page.evaluate((width) => {
        document.documentElement.style.fontSize = width === 320 ? "200%" : "";
      }, width);
      assert.ok(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        "overflow at " + width,
      );
      if (process.env.KP_EVIDENCE)
        await page.screenshot({
          fullPage: true,
          path: path.join(process.env.KP_EVIDENCE, [runtime, mode, width].join("-") + ".png"),
        });
    }
    await page.setViewportSize({ width: 1440, height: 920 });
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "";
    });
    if (process.env.KP_COMPARE_CLI === "1") fs.writeFileSync(input, await download("Save design"));
    const archive = inspect(await download("Generate project"));
    const dirPrefix = path.resolve(dir, "stock-api/services") + "/";
    for (const [name, data] of Object.entries(archive)) {
      if (name.endsWith("/") || !name.startsWith("stock-api/services/")) continue;
      const file = path.resolve(dir, name);
      assert.ok(file.startsWith(dirPrefix));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, data, { mode: 0o600 });
    }
    // Exercise the fixed workspace layout as well as detached standalone
    // services. Only the parent manifest changes during the live request.
    if (embedded)
      fs.writeFileSync(path.join(dir, "stock-api/services.json"), archive["stock-api/services.json"]);
    if (process.env.KP_COMPARE_CLI === "1") {
      const cli = require.resolve("../../bin/cli");
      const env = { ...process.env, KIMEPOP_NODE_CLI: cli };
      for (const [command, args, name] of [
        [process.execPath, [cli], "node.zip"],
        [env.KIMEPOP_GO, [], "go.zip"],
      ]) {
        execFileSync(command, [...args, "build-design", input, "-o", name], {
          cwd: dir,
          env,
          timeout: 90000,
          stdio: "pipe",
        });
        inspect(fs.readFileSync(path.join(dir, name)));
      }
    }
    assert.deepEqual(errors, []);
    return { issuer, services: dirPrefix };
  } finally {
    await browser.close();
    host.close();
  }
}

for (const provider of ["node", "go"])
  for (const embedded of [false, true]) {
    test(
      provider +
        (embedded ? " embedded" : " standalone") +
        " issuer revokes existing service tokens immediately",
      { timeout: 330000 },
      async (t) => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-live-sessions-"));
        const password = randomBytes(20).toString("hex"),
          owner = "admin@example.test",
          member = "member@example.test";
        const managed = [];
        const node = [process.execPath, require.resolve("../../bin/cli")];
        const go = [process.env.KIMEPOP_GO || "kimepop-go"];
        const config = {
          AUTH_MODE: "jwt",
          JWT_ISSUER: "iam-east",
          JWT_AUDIENCE: "inventory-east",
          TENANT_ID: "east",
          SERVICE_PURPOSE: "inventory",
          JWT_SECRET: randomBytes(40).toString("hex"),
        };
        for (const key of [
          "KIMEPOP_TENANT_MODE",
          "KIMEPOP_API_KEYS",
          "KIMEPOP_IAM_ORIGIN",
          "KIMEPOP_ACCOUNT_POLICY",
          "MONGO_URI",
          "DATABASE_URL",
          "KIMEPOP_CONSOLE_IAM",
        ])
          delete process.env[key];
        if (embedded) config.KIMEPOP_TENANT_MODE = "isolated";
        Object.assign(process.env, config, {
          KIMEPOP_GUI_HOME: path.join(dir, "state"),
          LOG_LEVEL: "silent",
          NODE_ENV: "test",
        });
        t.after(async () => {
          for (const service of managed.reverse()) await service.close();
          fs.rmSync(dir, { recursive: true, force: true });
        });
        const { issuer: issuerName, services } = await workspace(t, dir, provider, embedded);
        let mongo;
        if (provider === "node" && process.env.KP_ACCOUNT_SQL!=="sqlite") {
          if (process.env.KIMEPOP_TEST_MONGO_URI) throw Error("Use isolated IAM fixtures.");
          mongo = await require("../integration/mongo").connect(t, { replicaSet: true });
        }
        const open = async (iam, engine) => {
          const cli = engine === "go" ? go : node;
          const name = iam ? issuerName : "vendors";
          const root = path.join(services, name);
          const database = (iam || embedded) && mongo ? "mongodb" : "sqlite";
          const vars =
            database === "mongodb"
              ? {
                  MONGO_URI:
                    "mongodb://127.0.0.1:" +
                    mongo.port +
                    "/" +
                    mongo.name +
                    (iam ? "" : "_consumer") +
                    "?replicaSet=rs0",
                }
              : { DATABASE_URL: path.join(root, "store.db") };
          const run = (cwd, ...args) =>
            execFileSync(cli[0], [...cli.slice(1), ...args], {
              cwd,
              stdio: "pipe",
              env: { ...process.env, ...vars, DB_DRIVER: database },
            });
          if (iam) vars.KIMEPOP_ACCOUNT_POLICY = JSON.stringify({ sessionLimit: 8, idleMinutes: 20 });
          if (engine === "go") {
            run(root, "migrate", "create", "initial");
            run(root, "migrate", "apply");
          } else if (database === "sqlite")
            execFileSync(process.execPath, ["src/db.js", "migrate"], {
              cwd: root,
              env: { ...process.env, ...vars },
              stdio: "pipe",
            });
          fs.writeFileSync(
            path.join(root, ".env"),
            Object.entries(vars)
              .map(([k, v]) => k + "='" + v + "'\n")
              .join(""),
            { mode: 0o600 },
          );
          const host = project(root, cli),
            { revision } = host.read();
          managed.push(host.console);
          const action = (route, action, props = {}) =>
            host.console.handle(route, { action, confirmed: true, id: randomUUID(), revision, ...props });
          if (iam) assert.equal((await action("admin", "seed", { email: owner, password })).status, 201);
          await action("operations", "start");
          let origin;
          for (let i = 0; i < 180; i++) {
            const { server } = await action("operations", "status");
            if (server.status === "Running") {
              origin = server.origin;
              break;
            }
            await new Promise((r) => setTimeout(r, 350));
          }
          assert.ok(origin, "service unavailable");
          async function api(method, url, token, body) {
            const response = await fetch(origin + "/api/v1/" + url, {
              method,
              redirect: "error",
              headers: {
                "Content-Type": "application/json",
                ...(token ? { Authorization: "Bearer " + token } : {}),
              },
              body: body && JSON.stringify(body),
            });
            return { status: response.status, data: (await response.json()).data };
          }
          return { api, action };
        };
        const issuer = await open(true, provider),
          consumer = await open(false, provider);
        const login = async (email) => {
          const pair = await issuer.api("POST", "auth/login", null, { email, password });
          assert.equal(pair.status, 200);
          return pair.data;
        };
        const ownerAuth = await login(owner);
        const create = async (url, body) => {
          const result = await issuer.api("POST", url, ownerAuth.accessToken, body);
          assert.equal(result.status, 201);
          return result.data;
        };
        const role = await create("roles", { name: "reader", permissions: ["supplier:read"] });
        await create("users", { email: member, fullName: "Sample reader", roles: ["reader"], password });
        const actor = await login(member);
        const check = async (token, status) => {
          assert.equal((await consumer.api("GET", "suppliers", token)).status, status);
        };
        await check(actor.accessToken, 401);
        const description = await consumer.action("admin", "describe");
        if (embedded) {
          const jwt = require("jsonwebtoken");
          const claims = jwt.verify(actor.accessToken, config.JWT_SECRET, {
            issuer: config.JWT_ISSUER,
            audience: config.JWT_AUDIENCE,
          });
          assert.equal(claims.tenant, config.TENANT_ID);
          assert.equal(claims.purpose, config.SERVICE_PURPOSE);
          const nested = description.routes.find(
            (r) => r.module === "supplier/contact" && r.method === "GET",
          );
          assert.ok(nested, "missing nested consumer route");
          const nestedPath = nested.path.replace(/^\/api\/v1\//, "").replace(/\{\w+\}/g, randomUUID());
          for (const change of [
            { tenant: "west" },
            { purpose: "shipping" },
            { kpTenant: "west" },
            { servicePurpose: "shipping" },
            { tenant: undefined },
            { purpose: undefined },
          ]) {
            const signed = jwt.sign({ ...claims, ...change }, config.JWT_SECRET);
            await check(signed, 401);
            assert.equal((await consumer.api("GET", nestedPath, signed)).status, 401);
            assert.equal((await consumer.api("POST", "suppliers", signed, { name: "denied" })).status, 401);
            assert.equal((await issuer.api("GET", "auth/me", signed)).status, 401);
          }
        }
        const identity = description.issuers[0];
        assert.ok(identity);
        await consumer.action("admin", "link", { issuer: identity.id });
        await check(actor.accessToken, 200);
        if (embedded) {
          assert.deepEqual(description.membership, { owner: issuerName });
          const file = path.join(services, "../services.json");
          const original = fs.readFileSync(file);
          const changed = JSON.parse(original);
          changed.services.find((s) => s.name === "vendors").database = "mysql";
          fs.writeFileSync(file, JSON.stringify(changed));
          try {
            // No UI refresh or admin request before the running consumer
            // uses the session. The invalid membership must fail closed.
            await check(actor.accessToken, 401);
          } finally {
            fs.writeFileSync(file, original);
          }
          await check(actor.accessToken, 401);
          assert.equal((await consumer.action("admin", "describe")).linked, false);
          await consumer.action("admin", "link", { issuer: identity.id });
          await check(actor.accessToken, 200);
          // The issuer can reply successfully while the manifest changes.
          // Observe only the request path, leaving both real services intact.
          const responses = require("node:diagnostics_channel").channel("http.client.response.finish");
          let changedOwner = false;
          const changeOwner = ({ request }) => {
            if (request.path !== "/api/v1/auth/me" || changedOwner) return;
            const value = JSON.parse(original);
            value.services.find((s) => s.identity).identity = false;
            fs.writeFileSync(file, JSON.stringify(value));
            changedOwner = true;
          };
          responses.subscribe(changeOwner);
          try {
            await check(actor.accessToken, 401);
            assert.ok(changedOwner);
          } finally {
            responses.unsubscribe(changeOwner);
            fs.writeFileSync(file, original);
          }
          await check(actor.accessToken, 401);
          await consumer.action("admin", "link", { issuer: identity.id });
          await check(actor.accessToken, 200);
        }
        assert.equal(
          (await consumer.api("POST", "suppliers", actor.accessToken, { name: "denied" })).status,
          403,
        );
        const sessions = await issuer.api("GET", "auth/sessions", actor.accessToken);
        const adminSessions = await issuer.api("GET", "auth/sessions", ownerAuth.accessToken);
        assert.equal(
          (
            await issuer.api("POST", "auth/end-session", actor.accessToken, {
              sessionId: adminSessions.data.sessions[0].sessionId,
            })
          ).status,
          403,
        );
        await check(ownerAuth.accessToken, 200);
        assert.equal(
          (
            await issuer.api("POST", "auth/end-session", actor.accessToken, {
              sessionId: sessions.data.sessions[0].sessionId,
            })
          ).status,
          200,
        );
        await check(actor.accessToken, 401);
        const second = await login(member);
        const renewed = await issuer.api("POST", "auth/refresh", null, { refreshToken: second.refreshToken });
        assert.equal(renewed.status, 200);
        await check(second.accessToken, 401);
        await check(renewed.data.accessToken, 200);
        const changed = await issuer.api("PATCH", "roles/" + role.roleId, ownerAuth.accessToken, {
          version: role.version,
          permissions: ["supplier:create"],
        });
        assert.equal(changed.status, 200);
        assert.ok(
          [401, 403].includes((await consumer.api("GET", "suppliers", renewed.data.accessToken)).status),
        );
        assert.ok(
          [401, 403].includes(
            (await consumer.api("POST", "suppliers", renewed.data.accessToken, { name: "forbidden" })).status,
          ),
        );
        await check(ownerAuth.accessToken, 200);
        await issuer.action("operations", "stop");
        for (let i = 0; i < 100; i++) {
          if ((await issuer.action("operations", "status")).server.status === "Stopped") break;
          await new Promise((r) => setTimeout(r, 120));
        }
        await check(ownerAuth.accessToken, 401);
      },
    );
  }
