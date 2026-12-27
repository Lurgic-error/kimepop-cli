const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
const { execFileSync } = require("node:child_process");
const { randomBytes, randomUUID } = require("node:crypto");
const { chromium } = require("playwright");
const gui = require("../../gui/server");
const managedService = require("../fixtures/managed-service.cjs");
const key = () => randomBytes(48).toString("hex");
const goTenant = process.env.KP_TEST_GO_TENANT;
const nodeIssuer = process.env.KP_NODE_ISSUER === "1";

// Optional setup is private to scripts/verify-gui-live.sh --tenant-iam.
// A fresh restricted account owns each identity database. Never pass the
// fixture provisioning password to a browser or generated project.
async function tenantDatabases() {
  const file = process.env.KP_IAM_MONGO_FIXTURE;
  if (goTenant) {
    assert.ok(["mongodb", "mysql"].includes(goTenant) && file && process.env.KP_TENANT_FIXTURE === "1");
  }
  if (!file) return null;
  if (
    process.env.KP_LIVE_FIXTURE !== "1" ||
    process.env.KP_LINK_NODE !== "1" ||
    file !== path.join(process.cwd(), "setup.json") ||
    !fs.lstatSync(file).isFile()
  )
    throw Error("Use the isolated tenant IAM runner.");
  const cfg = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.ok(/^kpguide[0-9a-f]{8}$/.test(cfg.tag) && Number.isInteger(cfg.mongo) && cfg.mongoSecret);
  if (goTenant === "mysql") {
    assert.ok(Number.isInteger(cfg.myPort));
    process.env.MYSQL_SERVER_PUBLIC_KEY_FILE = path.join(process.cwd(), "mysql.pem");
    const profiles = {};
    for (const tenant of ["east", "west"]) {
      const name = "iam" + randomBytes(10).toString("hex"),
        user = "kp" + randomBytes(8).toString("hex"),
        pwd = key();
      try {
        execFileSync(
          "docker",
          ["exec", "-i", cfg.tag + "my", "sh", "-c", "export MYSQL_PWD=$MYSQL_ROOT_PASSWORD; mysql -u root"],
          {
            stdio: "pipe",
            timeout: 10000,
            input: `CREATE DATABASE ${name};
              CREATE USER '${user}'@'%' IDENTIFIED BY '${pwd}';
              GRANT ALL PRIVILEGES ON ${name}.* TO '${user}'@'%';`,
          },
        );
        profiles[tenant] = nodeIssuer
          ? `mysql://${user}:${pwd}@127.0.0.1:${cfg.myPort}/${name}`
          : `${user}:${pwd}@tcp(127.0.0.1:${cfg.myPort})/${name}?parseTime=true`;
      } catch {
        throw Error("Could not prepare private IAM fixture accounts.");
      }
    }
    return profiles;
  }
  const { MongoClient } = require("mongodb");
  const db = new MongoClient("mongodb://127.0.0.1:" + cfg.mongo + "/admin?replicaSet=kpTest", {
    auth: { username: "fixture", password: cfg.mongoSecret },
    serverSelectionTimeoutMS: 5000,
  });
  const profiles = {};
  try {
    await db.connect();
    for (const tenant of ["east", "west"]) {
      const name = "iam" + randomBytes(10).toString("hex"),
        user = "kp" + randomBytes(8).toString("hex"),
        pwd = key();
      await db.db(name).command({ createUser: user, pwd, roles: [{ role: "readWrite", db: name }] });
      profiles[tenant] =
        "mongodb://" +
        user +
        ":" +
        pwd +
        "@127.0.0.1:" +
        cfg.mongo +
        "/" +
        name +
        "?replicaSet=kpTest&authSource=" +
        name;
    }
  } catch {
    throw Error("Could not prepare private IAM fixture accounts.");
  } finally {
    await db.close();
  }
  return profiles;
}

test(
  "isolated IAM pairs tenant-specific audiences and revokes one tenant without affecting another",
  // Each tenant launches both a consumer and an issuer, in sequence.
  // Reserve the same bounded build and startup time as the tenant suite.
  { timeout: 280000 + 4 * 210000 },
  async (t) => {
    const accounts = await tenantDatabases();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-scope-pairs-"));
    const go = process.env.KIMEPOP_GO || "kimepop-go";
    const node = process.env.KP_LINK_NODE === "1";
    const catalog = path.join(dir, "catalog"),
      identity = path.join(dir, "identity");
    const run = (cwd, ...args) => execFileSync(go, args, { cwd, stdio: "pipe" });
    const app = (cwd, ...args) =>
      node
        ? execFileSync(process.execPath, [require.resolve("../../bin/cli"), ...args], { cwd, stdio: "pipe" })
        : run(cwd, ...args);
    Object.assign(process.env, {
      KIMEPOP_GUI_HOME: path.join(dir, "private"),
      AUTH_MODE: "dev",
      LOG_LEVEL: "silent",
    });
    let folder = catalog;
    const running = [];
    const server = await gui({ port: "0", chooseFolder: async () => folder });
    const browser = await chromium.launch();
    t.after(async () => {
      for (const issue of running.reverse()) await issue("operations", "stop").catch(() => {});
      await browser.close();
      server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    });
    app(dir, "new", "catalog", "--db", "sqlite");
    app(catalog, "m", "product", "-f", "name:string!");
    const iam = nodeIssuer
      ? (cwd, ...args) => execFileSync(process.execPath, [require.resolve("../../bin/cli"), ...args], {cwd, stdio:"pipe"})
      : accounts && !goTenant ? app : run;
    iam(dir, "new", "identity", "--db", goTenant || (accounts ? "mongodb" : "sqlite"));
    iam(identity, "add-iam");
    const manifest = path.join(identity, ".kimepop/consumer-permissions.json");
    const grants = ["read", "create", "update", "archive", "restore", "delete"].map((k) => "product:" + k);
    fs.writeFileSync(manifest, JSON.stringify(grants));
    iam(identity, "generate");
    const errors = [];
    const provision = async (tenant, secret, isIssuer) => {
      folder = isIssuer ? identity : catalog;
      const page = await browser.newPage({ viewport: { width: 1180, height: 900 } });
      page.setDefaultTimeout(17000);
      page.on("pageerror", (e) => errors.push(e.name));
      const button = (name) => page.getByRole("button", { name, exact: true }).last();
      const click = (name) => button(name).click();
      const post = (route, data) =>
        page.evaluate(
          async ({ route, data }) => {
            const response = await fetch("/" + route, {
              method: "POST",
              headers: {
                "X-Kimepop-Session": new URLSearchParams(location.hash.slice(1)).get("project"),
                "Content-Type": "application/json",
              },
              body: JSON.stringify(data),
            });
            return response.ok ? response.json() : { error: response.status };
          },
          { route, data },
        );
      await page.goto("http://127.0.0.1:" + server.address().port + "/");
      await click("Open project");
      await click("Choose folder…");
      await click("Console");
      await page.locator('[data-view="tenants"]').click();
      await button("New tenant").waitFor();
      const directory = await post("tenants", { action: "list" });
      const connection = isIssuer && accounts ? accounts[tenant] : "";
      const review = {
        connection,
        action: "review",
        tenant,
        secret,
        purpose: "orders",
        revision: directory.revision,
        consumerService: "catalog",
      };
      assert.equal((await post("tenants", { ...review, consumerService: "foreign" })).error, 422);
      if (isIssuer) {
        assert.equal((await post("tenants", { ...review, secret: key() })).error, 422);
        assert.equal((await post("tenants", { ...review, purpose: "shipping" })).error, 422);
        const preview = await post("tenants", review);
        assert.equal(preview.audience, "urn:kimepop:" + tenant + ":service:catalog");
        assert.ok(!JSON.stringify(preview).includes(secret));
        if (connection) {
          const pwd =
            goTenant === "mysql" && !nodeIssuer
              ? connection.match(/^[a-z0-9]+:([a-f0-9]{96})@tcp\(/)?.[1]
              : new URL(connection).password;
          assert.ok(pwd && !JSON.stringify(preview).includes(pwd));
        }
        assert.equal(
          (
            await post("tenants", {
              ...review,
              action: "commit",
              confirmed: true,
              id: preview.id,
              consumerService: "",
            })
          ).error,
          422,
        );
      }
      await click("New tenant");
      const dialog = page.locator("dialog[open]").last();
      const fill = (label, value) => dialog.getByLabel(label, { exact: true }).fill(value);
      await fill("Tenant ID", tenant);
      await fill("Service purpose", "orders");
      if (isIssuer) {
        await fill("Consumer service", "catalog");
        for (const width of [1440, 768, 320]) {
          await page.setViewportSize({ width, height: 930 });
          await page.emulateMedia({
            colorScheme: width === 1440 ? "light" : "dark",
            reducedMotion: "reduce",
          });
          await page.evaluate((width) => {
            document.documentElement.style.fontSize = width === 320 ? "200%" : "";
          }, width);
          assert.ok(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth));
          if (tenant === "east" && process.env.KP_EVIDENCE)
            await dialog.screenshot({
              path: path.join(process.env.KP_EVIDENCE, "tenant-iam-" + width + ".png"),
            });
        }
        await page.setViewportSize({ width: 1180, height: 920 });
        await page.evaluate(() => {
          document.documentElement.style.fontSize = "";
        });
      }
      if (connection) await fill("Tenant connection", connection);
      await fill("Tenant signing key", secret);
      await click("Review tenant");
      await dialog.getByText("urn:kimepop:" + tenant + ":service:catalog", { exact: true }).waitFor();
      // Initializing a real issuer includes installing the baseline and
      // verifying the database. Observe its result separately from navigation.
      const [receipt] = await Promise.all([
        page.waitForResponse((response) => {
          const request = response.request();
          return response.url().endsWith("/tenants") && request.method() === "POST" &&
            request.postDataJSON()?.action === "commit";
        }, { timeout: 90000 }),
        button("Create tenant").click({ timeout: 90000 }),
      ]);
      assert.equal(receipt.status(), 200, "receive tenant creation receipt");
      assert.equal((await receipt.json()).status, "complete", "tenant migration was verified");
      await click("Open " + tenant);
      await page
        .getByText("Tenant · " + tenant, { exact: true })
        .first()
        .waitFor();
      const { revision } = await post("project", {});
      const issue = (route, action, data = {}) =>
        post(route, { revision, action, confirmed: true, id: randomUUID(), ...data });
      const settings = await issue("settings", "read");
      assert.equal(settings.binding.purpose, "orders");
      assert.equal(settings.binding.audience, "urn:kimepop:" + tenant + ":service:catalog");
      assert.equal((await issue("tenants", "list")).error, 422);
      const password = key(),
        email = "admin@example.test";
      if (isIssuer) {
        const updated = await issue("settings", "update", {
          revision: settings.revision,
          values: {},
          policy: {
            sessionLimit: 5,
            idleMinutes: 20,
            passwordLength: 12,
            passwordHistory: 1,
            enableMfa: false,
          },
        });
        assert.ok(!updated.error, "enable policy");
        assert.equal((await issue("admin", "seed", { email, password })).status, 201);
      }
      running.push(issue);
      const origin = await managedService(issue, "start");
      const api = async (path, token, data) => {
        const r = await fetch(origin + "/api/v1/" + path, {
          method: data ? "POST" : "GET",
          redirect: "error",
          headers: {
            "Content-Type": "application/json",
            ...(token ? { Authorization: "Bearer " + token } : {}),
          },
          body: data && JSON.stringify(data),
        });
        return { status: r.status, data: (await r.json()).data };
      };
      const link = async () => {
        await click("Console");
        await page.locator('[data-view="users"]').click();
        await click("Connect IAM");
        await click("Use IAM service");
        await button("Disconnect IAM").waitFor();
      };
      return {
        issue,
        link,
        api,
        login: async () => {
          const result = await api("auth/login", null, { email, password });
          assert.equal(result.status, 200);
          return result.data;
        },
      };
    };
    const tenants = [];
    for (const name of ["east", "west"]) {
      const secret = key();
      const consumer = await provision(name, secret, false);
      const issuer = await provision(name, secret, true);
      tenants.push({ consumer, issuer });
    }
    for (const item of tenants) {
      const result = await item.consumer.issue("admin", "describe");
      assert.equal(result.issuers.length, 1);
      item.id = result.issuers[0].id;
    }
    assert.notEqual(tenants[0].id, tenants[1].id);
    for (const [i, item] of tenants.entries()) {
      assert.equal((await item.consumer.issue("admin", "link", { issuer: tenants[1 - i].id })).error, 422);
      await item.consumer.link();
      item.auth = await item.issuer.login();
      const read = await item.consumer.api("products", item.auth.accessToken);
      assert.equal(read.status, 200);
      assert.equal((await tenants[1 - i].consumer.api("products", item.auth.accessToken)).status, 401);
    }
    const [east, west] = tenants;
    assert.equal((await east.issuer.api("auth/logout-all", east.auth.accessToken, {})).status, 200);
    assert.equal((await east.consumer.api("products", east.auth.accessToken)).status, 401);
    assert.equal((await west.consumer.api("products", west.auth.accessToken)).status, 200);
    assert.deepEqual(errors, []);
  },
);
