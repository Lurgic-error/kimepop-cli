const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { runtime } = require("../gui/operation-runtime");

// Use the managed process and its assigned port. A broken or legacy docs
// endpoint must leave the application usable without offering a wrong link.
test("managed Swagger discovery stays on the current service and tolerates missing documentation", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kp-local-docs-"));
  const stateDir = path.join(root, "state");
  let mode;
  const api = runtime(
    { root, stateDir, env: () => ({ DOCS_MODE: mode }) },
    () => {},
    () => {},
  );
  t.after(async () => {
    await api.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });
  fs.mkdirSync(stateDir);
  fs.mkdirSync(path.join(root, "src/core"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "src/db.js"),
    "exports.connectDatabase = exports.disconnectDatabase = async () => {};",
  );
  fs.writeFileSync(path.join(root, "src/core/events.js"), "exports.eventsHandler = {};");
  fs.writeFileSync(
    path.join(root, "src/app.js"),
    `
    const mode = process.env.DOCS_MODE;
    exports.createApp = () => (req, res) => {
      if(req.url === "/health") return res.end(JSON.stringify({database:"connected"}));
      if(req.url === "/ready") return res.writeHead(404).end();
      if(req.url === "/redirected") { require("node:fs").writeFileSync("followed", "yes"); return res.end(); }
      if(mode === "missing") return res.writeHead(404).end();
      if(req.url === "/docs") return res.writeHead(301, {Location:mode === "redirect" ? "/redirected" : "/docs/"}).end();
      if(req.url === "/docs/") return res.writeHead(200,{"Content-Type":"text/html"}).end(
        mode === "unrelated" ? "<main>Welcome</main>" :
        '<div id="swagger-ui"></div><script src="./swagger-ui-bundle.js"></script><script src="./swagger-ui-init.js"></script>');
      if(mode === "timeout") return;
      const routes = {"/api/v1/items": {get:{}}};
      const unsafe = [{url:"http://localhost:3000"}];
      if(mode === "override") routes["/api/v1/items"].get.servers = unsafe;
      res.writeHead(200,{"Content-Type":"application/json"});
      res.end(JSON.stringify({openapi:"3.0.3", paths:routes, servers:mode === "legacy" ? unsafe : [{url:"/"}]}));
    };
  `,
  );
  for (mode of ["supported", "legacy", "override", "redirect", "unrelated", "missing", "timeout"]) {
    await api.start({ runtime: "node", modules: [] }, "test", new AbortController().signal, []);
    const { status, origin, swagger } = api.status();
    assert.equal(status, "Running", mode);
    assert.equal(await api.checkHealth(new AbortController().signal), "legacy");
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.equal(!!swagger, mode === "supported", mode);
    assert.ok(!fs.existsSync(path.join(root, "followed")), "followed an unrelated redirect");
    await api.stop();
    assert.equal(api.status().status, "Stopped");
    assert.ok(!api.status().swagger);
  }
});

test("the console never substitutes a healthy process for an unsuccessful readiness check", async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-local-ready-")));
  const stateDir = path.join(root, "state");
  const api = runtime({ root, stateDir, env: () => ({}) }, () => {}, () => {});
  t.after(async () => {
    await api.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });
  fs.mkdirSync(stateDir);
  fs.mkdirSync(path.join(root, "src/core"), { recursive: true });
  fs.writeFileSync(path.join(root, "src/db.js"), "exports.connectDatabase = exports.disconnectDatabase = async () => {};");
  fs.writeFileSync(path.join(root, "src/core/events.js"), "exports.eventsHandler = {};");
  fs.writeFileSync(path.join(root, "src/app.js"), `
    const fs = require("node:fs");
    exports.createApp = () => (req, res) => {
      if (req.url === "/ready") {
        const mode = fs.readFileSync("probe", "utf8");
        if (mode === "redirect") return res.writeHead(302, { Location: "/health" }).end();
        if (mode === "invalid") return res.end("private fixture");
        if (mode === "oversized") return res.end(" ".repeat(65536) + '{"success":true}');
        if (mode === "failed") return res.end('{"success":false}');
        return res.writeHead(Number(mode)).end('{"success":true}');
      }
      if (req.url === "/health") {
        fs.writeFileSync("fallback", "used");
        return res.end('{"success":true,"database":"connected"}');
      }
      return res.writeHead(404).end();
    };
  `);
  const setMode = (value) => fs.writeFileSync(path.join(root, "probe"), value);
  const signal = new AbortController().signal;
  const start = () => api.start({ runtime: "node", modules: [] }, "test", signal, []);
  setMode("503");
  await assert.rejects(start(), /readiness/i);
  assert.equal(api.status().status, "Stopped");
  setMode("200");
  await start();
  assert.equal(await api.checkHealth(signal), "ready");
  for (const mode of ["404", "503", "redirect", "failed", "oversized", "invalid"]) {
    setMode(mode);
    await assert.rejects(api.checkHealth(signal), /readiness/i);
  }
  assert.equal(fs.existsSync(path.join(root, "fallback")), false);
  setMode("200");
  assert.equal(await api.checkHealth(signal), "ready");
});
