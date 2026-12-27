const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const { once } = require("node:events");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

// Use real loopback sockets. Host and forwarded headers must not select the
// WebKit development policy on a public, proxied or production request.
for (const mode of ["test", "production"]) {
  test(`generated Node docs serve local assets and keep the ${mode} CSP`, async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-docs-http-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    execFileSync(process.execPath, [require.resolve("../bin/cli.js"), "new", "catalog", "--db", "sqlite"],
      { cwd: dir, stdio: "pipe" });
    const settings = {
      NODE_ENV: mode,
      LOG_LEVEL: "silent",
      AUTH_MODE: "jwt",
      JWT_SECRET: randomBytes(36).toString("hex"),
      DATABASE_URL: path.join(dir, "catalog.db"),
    };
    for (const [key, value] of Object.entries(settings)) {
      const before = process.env[key];
      process.env[key] = value;
      t.after(() => { if (before === undefined) delete process.env[key]; else process.env[key] = before; });
    }
    const { createApp } = require(path.join(dir, "catalog/src/app.js"));
    const server = createApp().listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server.close());
    const origin = "http://127.0.0.1:" + server.address().port;
    function get(route, headers = {}) {
      return new Promise((resolve, reject) => {
        http.get(origin + route, { headers }, (res) => {
          let body = "";
          res.setEncoding("utf8");
          res.on("data", (chunk) => { body += chunk; });
          res.on("error", reject);
          res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
        }).on("error", reject);
      });
    }
    const demo = await get("/docs/index.html");
    assert.equal(demo.status, 307);
    assert.equal(demo.headers.location, "/docs/");
    const page = await get("/docs/");
    assert.equal(page.status, 200);
    assert.match(page.body, /name="viewport"/);
    assert.match(page.body, /<script src="\.\/swagger-ui-bundle\.js"/);
    const policy = page.headers["content-security-policy"];
    assert.match(policy, /script-src 'self'(?:;|$)/);
    assert.equal(policy.includes("upgrade-insecure-requests"), mode === "production");
    for (const headers of [
      { host: "service.example.test" }, { forwarded: "for=192.0.2.1" },
      { "x-forwarded-for": "192.0.2.1" }, { "x-forwarded-host": "proxy.example.test" },
      { "x-forwarded-proto": "http" },
    ]) {
      const forwarded = await get("/docs/", headers);
      assert.equal(forwarded.status, 200);
      assert.match(forwarded.headers["content-security-policy"], /upgrade-insecure-requests/);
    }
    const spec = await get("/docs.json");
    assert.equal(spec.status, 200);
    assert.match(spec.headers["content-security-policy"], /upgrade-insecure-requests/);
    const alias = await get("/openapi.json");
    assert.equal(alias.status, 200);
    assert.equal(alias.body, spec.body);
    const source = (file) => fs.readFileSync(path.join(__dirname, "../templates/project/src/docs", file), "utf8");
    assert.ok(page.body.includes(source("swagger.css")));
    assert.ok(page.body.indexOf("kimepop-explorer.css") > page.body.indexOf(source("swagger.css")));
    assert.ok(page.body.indexOf("kimepop-interactions.js") < page.body.indexOf("kimepop-explorer.js"));
    for (const [url, file] of [
      ["/docs/kimepop-explorer.css", "explorer.css"],
      ["/docs/kimepop-interactions.js", "swagger-interactions.js"],
      ["/docs/kimepop-explorer.js", "explorer.js"],
    ]) {
      assert.ok(page.body.includes(url), url);
      const asset = await get(url);
      assert.equal(asset.status, 200);
      assert.match(asset.headers["content-type"], file.endsWith(".css") ? /^text\/css/ : /javascript/);
      assert.ok(asset.body === source(file), url + " must serve the generated asset unchanged");
    }
    assert.equal((await get("/docs/swagger.config.js")).status, 404);
  });
}
