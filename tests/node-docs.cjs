const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn, spawnSync } = require("node:child_process");
const { once } = require("node:events");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const cli = require.resolve("../bin/cli");
const guide = "docs/_generated/API.md";
const api = "docs/_generated/openapi.json";
const live = { skip: process.env.KP_OPERATIONS_LIVE !== "1", timeout: 120000 };

function project(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp docs ")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, "warehouse");
  const env = { HOME: dir, TMPDIR: dir, PATH: process.env.PATH, NODE_ENV: "test" };
  const file = (name) => path.join(root, name);
  const read = (name) => fs.readFileSync(file(name), "utf8");
  const write = (name, value) => fs.writeFileSync(file(name), value);
  const run = (args, changes) =>
    spawnSync(process.execPath, [cli, ...args], {
      cwd: args[0] === "new" ? dir : root,
      env: { ...env, ...changes },
      encoding: "utf8",
      timeout: 60000,
    });
  const ok = (...args) => {
    const result = run(args);
    assert.equal(result.status, 0, args[0] + " failed. " + result.stderr.slice(-300));
    return result.stdout;
  };
  const reject = (args, pattern, extra) => {
    const result = run(args, extra);
    assert.equal(result.status, 1);
    assert.match(result.stderr, pattern);
    assert.doesNotMatch(result.stderr, /private-fixture|node:internal|\n\s+at /);
    assert.equal(result.stdout, "");
    assert.equal(fs.existsSync(file("unexpected")), false);
  };
  ok("new", "warehouse", "--db", "sqlite");
  ok(
    "m",
    "product",
    "-f",
    "sku:string!,price:integer",
    "--module-options",
    JSON.stringify({
      basePath: "stock-items",
      actions: ["list", "find", "create"],
      permissions: { read: "inventory:read" },
    }),
  );
  return { root, file, read, write, env, ok, reject, run };
}

test("Node docs previews the generated contract without an install or loading application code", (t) => {
  const p = project(t);
  const sideEffect = 'require("node:fs").writeFileSync("unexpected", "private-fixture");';
  p.write("kimepop.config.js", sideEffect);
  p.write(".env", "API_PREFIX=/custom/v2\nJWT_SECRET=private-fixture\n");
  const preview = p.ok("docs", "--dry-run");
  assert.ok(preview.includes(guide) && preview.includes(api));
  assert.match(preview, /\/custom\/v2/);
  assert.doesNotMatch(preview, /private-fixture/);
  assert.match(p.ok("docs", "--help"), /--dry-run/);
  p.reject(["docs", "--dry-run", "--dry-run"], /once|usage/i);
  p.reject(["docs"], /install|npm ci/i, { NODE_PATH: process.env.NODE_PATH });
  p.reject(["docs", "--dry-run"], /prefix/i, { API_PREFIX: "https://private-fixture.invalid" });
  const index = "src/docs/index.js";
  const stock = p.read(index);
  p.write(index, sideEffect + stock);
  p.reject(["docs"], /loader|upgrade/i);
  assert.equal(p.read(index), sideEffect + stock);
  p.write(index, stock);
  const spec = "src/modules/product/product.spec.js";
  const source = p.read(spec);
  p.write(spec, source.replace("inventory:read", "inventory:restricted"));
  p.reject(["docs", "--dry-run"], /generate product/i);
  p.write(spec, sideEffect + source);
  p.reject(["docs"], /static/i);
  p.write(spec, source);
  const mount = "src/modules/product/index.js";
  const redirected = p.read(mount).replace('basePath: "stock-items"', 'basePath: "different-mount"');
  p.write(mount, redirected);
  p.reject(["docs", "--dry-run"], /mount|generate product/i);
  assert.equal(p.read(mount), redirected);
  for (const name of [guide, api, "unexpected"]) assert.ok(!fs.existsSync(p.file(name)));
});

// Mirror a local dependency install from the verifier's offline fixture.
// Only the package under verification is copied. Its peers stay shared.
function install(p) {
  const shared = path.resolve(require.resolve("swagger-jsdoc"), "../..");
  fs.mkdirSync(p.file("node_modules"));
  for (const name of fs.readdirSync(shared)) {
    if (name.startsWith(".")) continue;
    const target = p.file("node_modules/" + name);
    if (name === "swagger-jsdoc") fs.cpSync(path.join(shared, name), target, { recursive: true });
    else fs.symlinkSync(path.join(shared, name), target, "junction");
  }
}

async function running(t, p) {
  const env = {
    ...p.env,
    NODE_PATH: process.env.NODE_PATH,
    AUTH_MODE: "jwt",
    JWT_SECRET: randomBytes(48).toString("hex"),
    DB_DRIVER: "sqlite",
    DATABASE_URL: path.join(p.root, "../private.db"),
    LOG_LEVEL: "silent",
  };
  const migration = spawnSync(process.execPath, ["src/db.js", "migrate"], {
    cwd: p.root,
    env,
    timeout: 30000,
  });
  assert.equal(migration.status, 0, "Synthetic SQLite migration failed");
  const child = spawn(
    process.execPath,
    [
      "-e",
      `
    const db = require("./src/db");
    db.connectDatabase().then(() => {
      const server = require("./src/app").createApp().listen(0, "127.0.0.1", () => process.send(server.address().port));
      process.on("message", () => server.close(async () => { await db.disconnectDatabase(); process.exit(0); }));
    });
  `,
    ],
    { cwd: p.root, env, stdio: ["ignore", "ignore", "ignore", "ipc"] },
  );
  const exited = once(child, "exit");
  t.after(async () => {
    if (child.connected) child.send("stop");
    const timer = setTimeout(() => child.kill(), 3000);
    try {
      await exited;
    } finally {
      clearTimeout(timer);
    }
  });
  const [port] = await Promise.race([once(child, "message", { signal: AbortSignal.timeout(20000) }), exited]);
  assert.ok(Number.isInteger(port) && port > 1024, "Synthetic API failed to start");
  return (url, permissions) => {
    const headers = {};
    if (permissions) {
      const token = require("jsonwebtoken").sign({ userId: "reviewer", permissions }, env.JWT_SECRET, {
        expiresIn: "2m",
      });
      headers.authorization = "Bearer " + token;
    }
    return fetch("http://127.0.0.1:" + port + url, {
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
  };
}

for (const upgrade of [false, true]) {
  test(
    "Node docs matches " + (upgrade ? "upgraded" : "fresh") + " service OpenAPI, nested routes and grants",
    live,
    async (t) => {
      const p = project(t);
      p.ok("add-sub-module", "product", "line", "-f", "quantity:integer!");
      const prefix = upgrade ? "/custom/v2" : "/api/v1";
      p.write(".env", "API_PREFIX=" + prefix + "\n");
      if (upgrade) {
        const legacy = path.join(__dirname, "fixtures/project-3.1.0/src/docs");
        for (const name of ["index.js", "swagger.config.js"]) {
          p.write(
            "src/docs/" + name,
            fs.readFileSync(path.join(legacy, name), "utf8").replace("project-3.1.0 API", "warehouse API"),
          );
        }
        p.reject(["docs"], /upgrade/i);
        p.ok("upgrade", "--dry-run", "--allow-dirty");
        p.reject(["docs"], /upgrade/i);
        p.ok("upgrade", "--allow-dirty");
      }
      const hook = "src/modules/product/index.js";
      const authored = p.read(hook) + "\n// Authored integration remains under developer control.\n";
      p.write(hook, authored);
      const routes = JSON.parse(p.ok("routes"));
      install(p);
      const preview = p.ok("docs", "--dry-run");
      assert.ok(preview.includes(api) && !fs.existsSync(p.file(api)));
      assert.ok(p.ok("docs").includes(api));
      const contract = JSON.parse(p.read(api));
      const markdown = p.read(guide);
      const operations = Object.entries(contract.paths).flatMap(([route, methods]) =>
        Object.keys(methods)
          .filter((m) => /^(post|get|patch|delete|put)$/.test(m))
          .map((m) => m.toUpperCase() + " " + route),
      );
      const expected = routes.map(({ method, path }) => method + " " + path.replace(/^\/api\/v1/, prefix));
      assert.deepEqual(operations.sort(), expected.sort());
      assert.ok(expected.includes("GET " + prefix + "/stock-items/lines"));
      assert.ok(!expected.some((r) => r.startsWith("DELETE ") && !r.includes("/lines")));
      for (const { method, path: route, permission } of routes) {
        const url = route.replace(/^\/api\/v1/, prefix);
        const op = contract.paths[url][method.toLowerCase()];
        assert.deepEqual(op.security, [{ bearerAuth: [] }]);
        assert.ok(
          markdown
            .split("\n")
            .some((line) => [method, url, permission, op.operationId].every((value) => line.includes(value))),
        );
      }
      const server = await running(t, p);
      for (const path of ["/docs.json", "/openapi.json"]) {
        const response = await server(path);
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), contract);
      }
      const list = prefix + "/stock-items";
      assert.equal((await server(list)).status, 401);
      assert.equal((await server(list, ["other:read"])).status, 403);
      assert.equal((await server(list, ["inventory:read"])).status, 200);
      assert.match(p.ok("docs"), /current|unchanged/i);
      assert.equal(p.read(hook), authored);
      assert.equal(p.read(guide), markdown);
      assert.equal(fs.statSync(p.file(api)).mode & 0o777, 0o600);
      p.write(guide, markdown + "\nAuthored note\n");
      p.reject(["docs"], /edited|authored|ownership/i);
      assert.equal(p.read(guide), markdown + "\nAuthored note\n");
      assert.deepEqual(JSON.parse(p.read(api)), contract);
      t.diagnostic(
        "Verified " + operations.length + " routes, both service documents and HTTP 401, 403 and 200",
      );
    },
  );
}

test(
  "Node docs keeps IAM public operations distinct, refreshes the owned pair and rejects unsafe outputs",
  live,
  async (t) => {
    const p = project(t);
    p.ok("add-iam");
    p.env.KIMEPOP_ACCOUNT_POLICY = JSON.stringify({ sessionLimit: 5 });
    install(p);
    p.ok("docs");
    const original = p.read(api);
    const before = p.read(guide);
    const doc = JSON.parse(original);
    assert.deepEqual(doc.paths["/api/v1/auth/login"].post.security, []);
    assert.deepEqual(doc.paths["/api/v1/auth/me"].get.security, [{ bearerAuth: [] }]);
    assert.equal(doc.components.schemas.User.properties.password, undefined);
    assert.match(before, /POST \/api\/v1\/auth\/login/);
    p.write(".env", "API_PREFIX=/local/v3\n");
    assert.match(p.ok("docs"), /Exported/);
    const changed = p.read(guide);
    assert.notEqual(before, changed);
    assert.match(changed, /GET \/local\/v3\/auth\/me/);
    const server = await running(t, p);
    assert.deepEqual(await (await server("/docs.json")).json(), JSON.parse(p.read(api)));
    assert.equal((await server("/local/v3/auth/me")).status, 401);
    const owned = p.read(api);
    p.write(api, "{}");
    p.reject(["docs"], /edited|authored|ownership/i);
    assert.equal(p.read(api), "{}");
    assert.equal(p.read(guide), changed);
    p.write(api, owned);
    fs.renameSync(p.file(api), p.file("authored.json"));
    fs.symlinkSync(p.file("authored.json"), p.file(api));
    p.reject(["docs"], /symbolic link|source/i);
    assert.equal(p.read("authored.json"), owned);
  },
);

test(
  "Node docs shows both grants on a custom record query and preserves private field restrictions",
  live,
  async (t) => {
    const p = project(t);
    const file = "src/modules/product/product.spec.js";
    const spec = JSON.parse(require("../gui/source-inspector").staticNodeSpec(p.read(file)).json);
    spec.fields.restrictedCode = {
      type: "string",
      classification: "restricted",
      readPermission: "product:privateRead",
      writePermission: "product:privateWrite",
      mask: "redact",
    };
    spec.customActions = {
      bySku: {
        builtin: "records",
        target: "query",
        method: "GET",
        path: "by-sku",
        permission: "stock:query",
        projection: { filters: { needle: "sku" }, columns: { title: "sku" }, limit: 4 },
      },
    };
    p.write(file, "module.exports = " + JSON.stringify(spec));
    p.ok("generate", "product");
    const hook = "src/modules/product/actions/bySku/bySku.hook.js";
    const authored = p.read(hook) + "\n// Local query hook\n";
    p.write(hook, authored);
    install(p);
    const matrix = p.ok("permissions", "matrix");
    const grants = "stock:query + inventory:read";
    assert.ok(matrix.includes("\tproduct\tbySku\t" + grants + "\t"));
    const routes = p.ok("routes");
    p.ok("docs");
    assert.equal(p.read(hook), authored);
    const line = p
      .read(guide)
      .split("\n")
      .find((row) => row.includes("/stock-items/by-sku"));
    assert.ok(
      line?.includes(grants),
      "Query documentation must include both the action and module read grants",
    );
    assert.equal(p.ok("permissions", "matrix"), matrix);
    assert.equal(p.ok("routes"), routes);
    const contract = JSON.parse(p.read(api));
    assert.equal(contract.components.schemas.Product.properties.restrictedCode, undefined);
    const server = await running(t, p);
    assert.deepEqual(await (await server("/openapi.json")).json(), contract);
    const url = "/api/v1/stock-items/by-sku?needle=code";
    assert.equal((await server(url, ["inventory:read"])).status, 403);
    assert.equal((await server(url, ["stock:query"])).status, 403);
    assert.equal((await server(url, ["stock:query", "inventory:read"])).status, 200);
  },
);
