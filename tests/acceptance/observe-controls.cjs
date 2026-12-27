// A genuine local browser journey. Do not run this observer against personal projects.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync, execFileSync } = require("node:child_process");
const { X509Certificate, createHash } = require("node:crypto");
const test = require("node:test");

async function exercise() {
  const { chromium } = require("playwright");
  const secure = process.argv.includes("--https");
  const args = [];
  if (secure) {
    const dir = path.dirname(process.env.KP_CONTROL_EVIDENCE);
    const cert = path.join(dir, "local.pem"), key = path.join(dir, "fixture.key");
    execFileSync("openssl", [
      "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert,
      "-days", "1", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost",
    ], { stdio: "pipe" });
    fs.chmodSync(key, 0o600);
    process.env.KIMEPOP_GUI_TLS_CERT_FILE = cert;
    process.env.KIMEPOP_GUI_TLS_KEY_FILE = key;
    const spki = new X509Certificate(fs.readFileSync(cert)).publicKey.export({ type: "spki", format: "der" });
    args.push("--ignore-certificate-errors-spki-list=" + createHash("sha256").update(spki).digest("base64"));
  }
  const host = await require("../../gui/server")({ port: "0", chooseFolder: async () => null });
  const browser = await chromium.launch({args});
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
    const origin = (secure ? "https://localhost:" : "http://127.0.0.1:") + host.address().port;
    await page.goto(origin + "/?test=synthetic-query-private");
    const open = page.getByRole("button", { name: "Open project", exact: true }).first();
    await open.click();
    const choose = page.getByRole("button", { name: "Choose folder…", exact: true }).first();
    const [result] = await Promise.all([page.waitForResponse(r => r.url().endsWith("/choose")), choose.press("Enter")]);
    assert.equal(result.status(), 200);
    assert.deepEqual(await result.json(), { session: null });
    await page.keyboard.press("Escape");
    await page.locator("dialog[open]").waitFor({ state: "hidden" });
    const status = await page.evaluate(async () => {
      const response = await fetch("/project", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "synthetic-action-private", field: "synthetic-input-private" }),
      });
      return response.status;
    });
    assert.ok(status >= 400);
    await page.close();
  } finally {
    await browser.close();
    await new Promise(resolve => host.close(resolve));
  }
}

if (process.argv.includes("--exercise")) {
  exercise().catch(error => { console.error(error.message); process.exitCode = 1; });
} else {
  test("identities for an earlier source copy depend only on its web and host bytes", t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "kp-observer-index-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    fs.mkdirSync(path.join(root, "gui/web"), { recursive: true });
    const { surface, unchanged } = require("../../scripts/acceptance/observe-controls.cjs");
    fs.writeFileSync(path.join(root, "gui/web/index.html"), "<main></main>");
    fs.writeFileSync(path.join(root, "gui/server.js"), 'const route = "/choose"');
    const before = surface(root);
    assert.deepEqual([...before.routes], ["/choose"]);
    assert.ok(unchanged(before.signature, root));
    fs.writeFileSync(path.join(root, "gui/server.js"), 'const route = "/generate"');
    assert.equal(unchanged(before.signature, root), false);
    const after = surface(root);
    assert.notEqual(before.signature, after.signature);
    assert.equal(before.webSignature, after.webSignature);
    fs.unlinkSync(path.join(root,"gui/server.js"));
    assert.equal(unchanged(after.signature, root), false);
  });
  test("the operation catalogue accounts for host-side dispatch and excludes arbitrary values", () => {
    const { actions, routes } = require("../../scripts/acceptance/observe-controls.cjs").surface();
    for (const name of ["connect", "rename", "addBundle", "retryMirror", "test"]) assert.ok(actions.has(name), name);
    assert.ok(routes.has("/choose"));
    assert.ok(!actions.has("synthetic-action-private"));
  });
  test("attribute only declared operation names to their exact host route", () => {
    const { identify } = require("../../scripts/acceptance/observe-controls.cjs");
    const operation = (route, data) => identify(route, JSON.stringify(data));
    assert.equal(operation("/service", { name: "synthetic", revision: "masked" }), "open");
    assert.equal(operation("/service", { name: "synthetic", revision: "masked", extra: "x" }), "*");
    assert.equal(operation("/service", { action: "operations", verb:"read" }), "operations.read");
    assert.equal(operation("/service", { action: "operations", verb:"synthetic-private" }), "*");
    assert.equal(operation("/admin", { action: "sessions" }), "sessions");
    assert.equal(operation("/database", { action: "sessions" }), "*");
    assert.equal(operation("/database", { action: "constructor" }), "*");
    assert.equal(operation("/database", { action: "remove", body: "x".repeat(9000) }), "*");
    assert.equal(identify("/admin", "invalid"), "*");
  });
  for (const protocol of ["http","https"]) test(protocol + " Chromium observation identifies the UI action, host outcome and handler without retaining payloads", t => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-observer-"));
    t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
    const dir = path.join(temp, "receipts");
    fs.mkdirSync(dir, { mode: 0o700 });
    const child = spawnSync(process.execPath, [
      "--require", path.resolve(__dirname, "../../scripts/acceptance/observe-controls.cjs"),
      __filename, "--exercise", "--" + protocol,
    ], {
      env: { ...process.env, KIMEPOP_GUI_HOME: path.join(temp, "private"), KP_CONTROL_EVIDENCE: dir },
      timeout: 65000, encoding: "utf8",
    });
    assert.equal(child.status, 0, child.stderr);
    const files = fs.readdirSync(dir);
    assert.equal(files.length, 1);
    const body = fs.readFileSync(path.join(dir, files[0]), "utf8");
    assert.doesNotMatch(body, /synthetic-|127\.0\.0\.1|localhost|authorization|X-Kimepop-Session|\/Users\/|\/private\/tmp\//i);
    const log = JSON.parse(body);
    assert.equal(log.test, "tests/acceptance/observe-controls.cjs");
    assert.ok(log.events.some(e => e.kind === "click" && e.stack.some(location => location.startsWith("app.js:"))));
    assert.ok(log.network.some(r => r.route === "/choose" && r.status === 200 && r.stack.length));
    assert.ok(log.network.some(r => r.route === "/project" && r.status >= 400 && r.action === "*"));
    assert.ok(log.executed["app.js"].length);
    assert.deepEqual(log.errors, []);
    assert.equal(log.version, 2);
    assert.ok(log.bindings.some(b => b.state === "hidden" && b.stack.includes("index.html:upload")));
    const locations = log.bindings.filter(b => b.state === "enabled").map(b => b.stack.join(","));
    assert.ok(locations.length > 5);
    assert.ok(locations.some(where => log.events.some(e => e.trusted && where === e.stack.join(","))));
  });
}
