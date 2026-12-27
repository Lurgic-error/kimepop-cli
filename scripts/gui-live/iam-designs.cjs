// Exercise the downloadable examples against a disposable local console and both CLI entry points.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { unzipSync, strFromU8 } = require("fflate");
const { chromium } = require("playwright");
const gui = require("../../gui/server");
const documentIssuer = process.env.KP_TEST_GO_DOCUMENT;
if (documentIssuer) {
  assert.equal(process.env.KP_LIVE_FIXTURE, "1");
  assert.ok(["mysql", "mongodb"].includes(documentIssuer));
  assert.equal(process.env.DB_DRIVER, documentIssuer);
}

function inspect(bytes, runtime, embedded, issuer, vendor) {
  const zip = unzipSync(bytes);
  const root = "stock-api/";
  const read = (file) => JSON.parse(strFromU8(zip[root + file]));
  const prefix = embedded ? "" : "services/identity/";
  const userSpec =
    issuer === "node" ? "src/modules/users/user.spec.js" : "internal/modules/users/user.spec.json";
  assert.ok(zip[root + prefix + userSpec]);
  const spec = (name, language = runtime) =>
    language === "go"
      ? "internal/modules/" + name + "/" + name + ".spec.json"
      : "src/modules/" + name + "/" + name + ".spec.js";
  assert.ok(zip[root + (embedded ? "" : "services/stock-api/") + spec("product")]);
  assert.ok(zip[root + (embedded ? "" : "services/vendors/") + spec("supplier", vendor)]);
  if (embedded) {
    assert.ok(!zip[root + "services.json"]);
    return;
  }
  const manifest = read("services.json").services;
  assert.deepEqual(
    manifest.map(({ name, runtime, database, owns, identity }) => [name, runtime, database, owns, identity]),
    [
      ["stock-api", runtime, "sqlite", ["product", "category"], false],
      ["vendors", vendor, "sqlite", ["supplier"], false],
      ["identity", issuer, documentIssuer || "sqlite", [], true],
    ],
  );
  const grants = read(prefix + ".kimepop/consumer-permissions.json");
  for (const name of ["product", "supplier", "category"]) {
    assert.ok(
      grants.some((grant) => grant.startsWith(name + ":")),
      name,
    );
  }
  assert.ok(!grants.some((grant) => grant.includes("*")));
}
for (const [example, runtime, embedded, issuer = "go", vendor = runtime] of [
  ["go-embedded", "go", true],
  ["go-standalone", "go", false],
  ["node-with-go-iam", "node", false],
  ["node-embedded", "node", true, "node"],
  ["node-standalone", "node", false, "node"],
  ["go-with-node-iam", "go", false, "node"],
  ["mixed-services", "go", false, "go", "node"],
]) {
  if (documentIssuer && (issuer !== "go" || vendor !== runtime)) continue;
  test(example + " opens, persists and builds with the GUI and both CLIs", async (t) => {
    let input = path.resolve(__dirname, "../../docs/designs", example + ".kimepop.json");
    fs.accessSync(input);
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "kp-design-"));
    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
    if (documentIssuer) {
      const design = JSON.parse(fs.readFileSync(input));
      if (embedded) design.database = documentIssuer;
      else design.iamDatabase = documentIssuer;
      input = path.join(cwd, "example.kimepop.json");
      fs.writeFileSync(input, JSON.stringify(design));
    }
    const cli = require.resolve("../../bin/cli");
    const env = { ...process.env, KIMEPOP_NODE_CLI: cli };
    assert.ok(env.KIMEPOP_GO, "Set KIMEPOP_GO to the rebuilt binary");
    for (const [command, args, out] of [
      [env.KIMEPOP_GO, [], "go.zip"],
      [process.execPath, [cli], "node.zip"],
    ]) {
      execFileSync(command, [...args, "build-design", input, "-o", out], { cwd, env, timeout: 90000 });
      inspect(fs.readFileSync(path.join(cwd, out)), runtime, embedded, issuer, vendor);
    }
    const host = await gui({ port: "0", chooseFolder: null });
    t.after(() => host.close());
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
    const url = "http://127.0.0.1:" + host.address().port + "/?view=services";
    await page.goto(url);
    const button = (name) => page.getByRole("button", { name, exact: true });
    const chooser = page.waitForEvent("filechooser");
    await button("Open design").click();
    await (await chooser).setFiles(input);
    await page.getByRole("dialog").getByRole("button", { name: "Open design", exact: true }).click();
    await page.waitForFunction(
      () => JSON.parse(localStorage.getItem("kimepop.design.1"))?.name === "stock-api",
    );
    await page.goto(url);
    await page.locator(".service-list strong").first().waitFor();
    assert.equal(await button(embedded ? "Embedded" : "Standalone").getAttribute("aria-pressed"), "true");
    assert.equal(await page.locator(".service-list strong").count(), embedded ? 1 : 3);
    if (process.env.KP_EVIDENCE) {
      await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, example + ".png"), fullPage: true });
    }
    const ready = page.waitForEvent("download", { timeout: 90000 });
    await button("Generate project").click();
    const bytes = fs.readFileSync(await (await ready).path());
    inspect(bytes, runtime, embedded, issuer, vendor);
    await exercise(cwd, bytes, embedded);
  });
}

// Use the browser's archive as-is. No manual permission registry or shared tables.
async function exercise(cwd, bytes, embedded) {
  const { randomBytes, randomUUID } = require("node:crypto");
  const { runtime } = require("../../gui/operation-runtime");
  const admin = require("../../gui/admin");
  const project = require("../../gui/project");
  for (const [entry, data] of Object.entries(unzipSync(bytes))) {
    const file = path.resolve(cwd, entry);
    assert.ok(file.startsWith(cwd + path.sep));
    if (entry.endsWith("/")) continue;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data, { flag: "wx", mode: 0o600 });
  }
  const jwt = randomBytes(48).toString("hex");
  const owner = { email: "owner@example.test", password: randomBytes(24).toString("hex") };
  const member = { email: "staff@example.test", password: randomBytes(24).toString("hex") };
  const close = [];
  async function open(name) {
    const root = embedded ? path.join(cwd, "stock-api") : path.join(cwd, "stock-api", "services", name);
    const stateDir = path.join(cwd, "state-" + name);
    fs.mkdirSync(stateDir);
    const document = name === "identity" && documentIssuer;
    const fixture = document && require(path.resolve("env.cjs"));
    if (document) assert.match(fixture.cfg.tag, /^kpguide[0-9a-f]{8}$/);
    const target = document && fixture.db("go", document, "kpi" + randomBytes(5).toString("hex"), true);
    const env = {
      ...process.env,
      AUTH_MODE: "jwt",
      JWT_SECRET: jwt,
      JWT_ISSUER: "urn:example:issuer",
      JWT_AUDIENCE: "urn:example:stock",
      SERVICE_PURPOSE: "inventory",
      TENANT_ID: "sample",
      DATABASE_URL: path.join(cwd, name + ".sqlite"),
      DB_DRIVER: "sqlite",
      ...(document
        ? {
            DATABASE_URL: target.DATABASE_URL,
            DB_DRIVER: document,
          }
        : {}),
      NODE_ENV: "test",
      LOG_LEVEL: "silent",
    };
    for (const key of ["KIMEPOP_ACCOUNT_POLICY", "KIMEPOP_IAM_ORIGIN", "MONGO_URI"]) delete env[key];
    const run = (exe, ...args) => execFileSync(exe, args, { cwd: root, env, timeout: 90000, stdio: "pipe" });
    const go = fs.existsSync(path.join(root, "go.mod"));
    if (name === "identity") env.KIMEPOP_ACCOUNT_POLICY = JSON.stringify({ sessionLimit: 10 });
    const cli = go ? [process.env.KIMEPOP_GO] : [process.execPath, require.resolve("../../bin/cli")];
    if (go) {
      if (!document) run(...cli, "migrate", "create", "initial");
      run(...cli, "migrate", "apply");
      if (document) run(...cli, "migrate", "verify");
    } else run(process.execPath, "src/db.js", "migrate");
    const { read } = project(root, cli);
    const { design, revision } = read();
    const ctx = { root, stateDir, read, env: () => env };
    const service = runtime(
      ctx,
      () => {},
      () => {},
    );
    const handle = admin({ ...ctx, origin: service.origin, bindIssuer: service.bindIssuer });
    close.push(async () => {
      handle.close();
      await service.stop();
    });
    const act = (action, fields) =>
      handle({ revision: read().revision, action, id: randomUUID(), confirmed: true, ...fields });
    if (name === "identity") assert.equal((await act("seed", owner)).status, 201);
    await service.start(design, revision, new AbortController().signal, []);
    if (name !== "identity") {
      const { issuers } = await act("describe");
      assert.equal(issuers.length, 1);
      assert.equal((await act("link", { issuer: issuers[0].id })).status, 200);
    }
    return { act, call: (route, body) => act("call", { route, body }) };
  }
  try {
    const issuer = await open("identity");
    assert.equal((await issuer.act("login", owner)).status, 200);
    assert.equal(
      (
        await issuer.call("POST /api/v1/roles", {
          name: "catalog",
          permissions: ["product:read", "supplier:create"],
        })
      ).status,
      201,
    );
    assert.equal(
      (await issuer.call("POST /api/v1/users", { ...member, fullName: "Example Staff", roles: ["catalog"] }))
        .status,
      201,
    );
    assert.equal((await issuer.act("logout")).status, 200);
    const stock = embedded ? issuer : await open("stock-api");
    const vendors = embedded ? issuer : await open("vendors");
    for (const api of new Set([stock, vendors])) assert.equal((await api.act("login", member)).status, 200);
    assert.equal((await stock.call("GET /api/v1/products")).status, 200);
    assert.equal((await stock.call("GET /api/v1/categories")).status, 403);
    assert.equal((await vendors.call("GET /api/v1/suppliers")).status, 403);
    assert.equal((await vendors.call("POST /api/v1/suppliers", { name: "Example vendor" })).status, 201);
    assert.equal((await vendors.act("logout")).status, 200);
    assert.equal((await vendors.call("GET /api/v1/suppliers")).status, 401);
    assert.equal((await vendors.act("login", owner)).status, 200);
    const list = await vendors.call("GET /api/v1/suppliers");
    assert.equal(list.status, 200);
    assert.ok(JSON.stringify(list.body).includes("Example vendor"));
  } finally {
    for (const stop of close.reverse()) await stop();
  }
}
