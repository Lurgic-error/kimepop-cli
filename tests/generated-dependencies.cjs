// Keep the docs generator's pinned transitive dependency separate from the
// developer's own glob packages. Use a generated application to exercise it.
const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync, spawn } = require("node:child_process");
const { once } = require("node:events");
const { randomBytes } = require("node:crypto");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");

test("a generated Node server reports the actual Swagger address for an ephemeral port", async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "kp-api-listen-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  execFileSync(process.execPath, [require.resolve("../bin/cli.js"), "new", "catalog", "--db", "sqlite"],
    { cwd: base, stdio: "pipe" });
  const options = {
    cwd: path.join(base, "catalog"),
    env: {
      PATH: process.env.PATH, NODE_PATH: process.env.NODE_PATH, PORT: "0", HOST: "127.0.0.1",
      DATABASE_URL: path.join(base, "data.db"), DB_DRIVER: "sqlite", NODE_ENV: "test",
      AUTH_MODE: "jwt", JWT_SECRET: randomBytes(36).toString("hex"),
    },
  };
  execFileSync(process.execPath, ["src/db.js", "migrate"], { ...options, stdio: "pipe" });
  const child = spawn(process.execPath, ["src/index.js"], { ...options, stdio: ["ignore", "pipe", "ignore"] });
  const exit = once(child, "close");
  t.after(async () => { child.kill(); await exit; });
  const startup = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error("No startup address reported")), 30000);
    const lines = require("node:readline").createInterface({ input: child.stdout });
    lines.on("line", (line) => {
      if (!line.startsWith("{")) return;
      const message = JSON.parse(line);
      if (message.docs) { clearTimeout(timer); resolve(message); }
    });
    child.on("error", reject);
    child.on("close", () => { clearTimeout(timer); reject(Error("Server stopped before startup")); });
  });
  assert.ok(startup.port > 0, "a port of 0 cannot be opened");
  const address = new URL(startup.docs);
  assert.equal(address.pathname, "/docs");
  assert.equal(Number(address.port), startup.port);
  assert.ok(["localhost", "127.0.0.1"].includes(address.hostname));
  const html = await fetch(address);
  assert.equal(html.status, 200);
  assert.match(await html.text(), /swagger-ui-bundle/);
});

test("Swagger remaps only generated paths, keeps authored examples and rejects conflicting routes", () => {
  const { configureOpenAPI } = require("../templates/core/utils/openapi");
  const custom = { get: { description: "Example /api/v1/orders" } };
  const spec = { paths: { "/api/v1/orders": custom, "/api/v10": custom, "/ready": custom } };
  assert.deepEqual(configureOpenAPI(spec, "/store/v2").paths,
    { "/store/v2/orders": custom, "/api/v10": custom, "/ready": custom });
  assert.equal(custom.get.description, "Example /api/v1/orders");
  assert.ok(spec.paths["/api/v1/orders"]);
  assert.throws(() => configureOpenAPI({ paths: { "/api/v1": {}, "/v2": {} } }, "/v2"), /Duplicate/);
  for (const bad of ["https://example.invalid", "//remote", "/../x", "/docs", "/Docs/v1"])
    assert.throws(() => configureOpenAPI(spec, bad), /API_PREFIX/);
});

for (const runtime of ["go", "node"]) {
  test(runtime + " console rejects API prefixes that would collide with Swagger before saving", (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "kp-prefix-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const design = { name: "catalog", runtime, database: "sqlite", nodeDatabase: "sqlite" };
    const settings = require("../gui/settings")({
      root, stateDir: root, busy: () => false, read: () => ({ design, revision: "a" }),
    });
    const set = (prefix) => settings.handle({
      action: "update", confirmed: true, values: { API_PREFIX: prefix }, revision: settings.snapshot().revision,
    });
    set("/docs-api/v2");
    const ok = settings.snapshot();
    for (const bad of ["/docs", "/docs/internal", "/Docs/test", "//remote"]) {
      assert.throws(() => set(bad), /API_PREFIX/);
      assert.equal(settings.snapshot().revision, ok.revision);
    }
  });
}

for (const driver of ["mongodb", "sqlite"]) {
  test(
    "generated " + driver + " applications include all OpenAPI annotations with the pinned docs dependency",
    (t) => {
      const base = fs.mkdtempSync(path.join(os.tmpdir(), "kp-api-docs-"));
      t.after(() => fs.rmSync(base, { recursive: true, force: true }));
      const cli = (cwd, ...args) =>
        execFileSync(process.execPath, [require.resolve("../bin/cli.js"), ...args], { cwd, stdio: "pipe" });
      cli(base, "new", "catalog", "--db", driver);
      const root = path.join(base, "catalog");
      cli(root, "add-module", "product", "-f", "name:string!");
      cli(root, "add-iam");
      const manifest = JSON.parse(fs.readFileSync(path.join(root, "package.json")));
      assert.equal(manifest.overrides?.["swagger-jsdoc"]?.glob, "15.0.10");
      const { swaggerSpec } = require(path.join(root, "src/docs"));
      assert.equal(swaggerSpec.servers[0].url, "/", "Try it out must stay on the service that served /docs");
      const names = Object.keys(swaggerSpec.paths);
      assert.ok(
        names.some((s) => s.endsWith("/products")),
        "missing module routes",
      );
      assert.ok(
        names.some((s) => s.endsWith("/users")),
        "missing user routes",
      );
      assert.ok(
        names.some((s) => s.endsWith("/roles")),
        "missing role routes",
      );
      assert.ok(swaggerSpec.components?.schemas?.Product);
    },
  );
}

test("Node Swagger upgrades the original localhost template and leaves custom documentation intact", (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "kp-api-upgrade-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const cli = (cwd, ...args) =>
    execFileSync(process.execPath, [require.resolve("../bin/cli.js"), ...args], { cwd, stdio: "pipe" }).toString();
  cli(base, "new", "catalog", "--db", "sqlite");
  const root = path.join(base, "catalog");
  cli(root, "m", "product", "-f", "sku:string!");
  const docs = path.join(root, "src/docs");
  const config = path.join(docs, "swagger.config.js");
  const entry = path.join(docs, "index.js");
  const legacy = path.join(__dirname, "fixtures/project-3.1.0/src/docs");
  const before = fs.readFileSync(path.join(legacy, "swagger.config.js"), "utf8").replace("project-3.1.0 API", "catalog API");
  const oldEntry = fs.readFileSync(path.join(legacy, "index.js"), "utf8");
  fs.writeFileSync(config, before);
  fs.writeFileSync(entry, oldEntry);
  cli(root, "upgrade", "--dry-run", "--allow-dirty");
  assert.equal(fs.readFileSync(config, "utf8"), before);
  assert.equal(fs.readFileSync(entry, "utf8"), oldEntry);
  cli(root, "upgrade", "--allow-dirty");
  const code = "const { swaggerSpec: s } = require('./src/docs'); console.log(JSON.stringify([s.servers[0].url,Object.keys(s.paths)]));";
  const [server, routes] = JSON.parse(execFileSync(process.execPath, ["-e", code], {
    cwd: root, env: { ...process.env, API_PREFIX: "/my/v2" },
  }).toString().trim().split("\n").at(-1));
  assert.equal(server, "/");
  assert.ok(routes.includes("/my/v2/products"));
  const changed = fs.readFileSync(entry, "utf8");
  cli(root, "upgrade", "--allow-dirty");
  assert.equal(fs.readFileSync(entry, "utf8"), changed);
  const customized = before.replace("http://localhost:3000", "https://example.invalid");
  const customEntry = oldEntry.replace("module.exports", "swaggerSpec.info.title = 'Authored';\nmodule.exports");
  fs.writeFileSync(config, customized);
  fs.writeFileSync(entry, customEntry);
  cli(root, "upgrade", "--allow-dirty");
  assert.equal(fs.readFileSync(config, "utf8"), customized);
  assert.equal(fs.readFileSync(entry, "utf8"), customEntry);
});
