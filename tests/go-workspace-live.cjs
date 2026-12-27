const assert = require("node:assert/strict");
const fs = require("node:fs");
const net = require("node:net");
const https = require("node:https");
const path = require("node:path");
const { setTimeout: wait } = require("node:timers/promises");
const test = require("node:test");
const fixture = require("./fixtures/go-workspace.cjs"),
  open = require("./fixtures/go-workspace-console.cjs");
const setup = {
  skip: !process.env.KIMEPOP_GUI_TEST_GO || process.env.KP_OPERATIONS_LIVE !== "1",
  timeout: 440000,
};

test(
  "A reviewed manifest builds and launches only the selected local Go worker with mutual TLS",
  setup,
  async (t) => {
    const f = fixture(t);
    f.save(f.manifest, { services: [f.definition.services[0], f.definition.services[2]] });
    f.run([f.manifest, f.output]);
    const server = net.createServer();
    await new Promise((resolve, reject) => server.on("error", reject).listen(0, "127.0.0.1", resolve));
    const port = server.address().port;
    await new Promise((resolve) => server.close(resolve));
    const settings = {
      ...require("./fixtures/go-workspace-identity.cjs")(f.owner),
      PORT: String(port),
      JWT_AUDIENCE: "stock",
      DATABASE_URL: path.join(f.owner, "stock.db"),
    };
    const { TLS_KEY_FILE: key, TLS_CERT_FILE: cert } = settings;
    f.save(path.join(f.envDir, "stock.json"), settings);
    const check = (authorized = true) =>
      new Promise((resolve) => {
        const req = https.get(
          "https://127.0.0.1:" + port + "/ready",
          {
            agent: false,
            ca: fs.readFileSync(cert),
            rejectUnauthorized: true,
            minVersion: "TLSv1.3",
            ...(authorized ? { key: fs.readFileSync(key), cert: fs.readFileSync(cert) } : {}),
          },
          (res) => {
            res.resume();
            resolve(res.statusCode);
          },
        );
        req.setTimeout(1400, () => req.destroy());
        req.on("error", () => resolve(0));
      });
    const app = await open(t, f, f.output);
    const before = await app.project();
    const build = await app.review("build");
    assert.deepEqual(build.targets, ["stock"]);
    await app.apply(build.id);
    await app.until(build.id, "complete");
    assert.equal((await app.project()).revision, before.revision);
    const review = await app.review("up", { services: ["stock"] });
    const initial = await app.apply(review.id);
    assert.equal(initial.state, "running");
    await app.apply(review.id, 422);
    await app.until(review.id, "launched");
    await app.review("sync", {}, 422);
    await app.call({ action: "stop", id: review.id }, 422);
    const deadline = Date.now() + 9000;
    while (Date.now() < deadline && (await check()) !== 200) await wait(150);
    assert.equal(await check(), 200, "Selected worker must accept its authorized local client");
    assert.equal(await check(false), 0, "Mutual TLS remains mandatory");
    const request = { action: "stop", id: review.id, confirmed: true };
    await app.call(request);
    await app.until(review.id, "stopped");
    await app.call(request, 422);
    assert.equal(await check(), 0);
    assert.equal((await app.project()).revision, before.revision);
  },
);

test(
  "Full Go workspace verification runs the approved race-enabled checks and keeps failed diagnostics private",
  { skip: setup.skip || process.env.KP_WORKSPACE_TOOLS_LIVE !== "1", timeout: 600000 },
  async (t) => {
    const f = fixture(t);
    f.save(f.manifest, { services: [f.definition.services[0], f.definition.services[2]] });
    f.run([f.manifest, f.output]);
    const app = await open(t, f, f.output);
    const before = await app.project();
    const verification = await app.review("verify");
    assert.deepEqual(verification.targets, ["stock"]);
    assert.deepEqual(verification.steps, ["go build", "go vet", "go test -race -count=1"]);
    await app.apply(verification.id);
    await app.until(verification.id, "complete", 330000);
    assert.equal((await app.project()).revision, before.revision);
    // Legitimate broken local edits belong to their owner. The operator must see
    // a useful failure without copying private compiler output into the browser.
    const ownerFile = path.join(f.output, "services", "stock", "owner.go");
    const broken = "package main\nvar Owned = missing_" + f.hidden + "\n";
    fs.writeFileSync(ownerFile, broken, { mode: 0o600 });
    const changed = await app.project();
    assert.notEqual(changed.revision, before.revision);
    const compile = await app.review("build");
    await app.apply(compile.id);
    const failed = await app.until(compile.id, "failed", 195000);
    assert.match(failed.message, /workspace build/);
    assert.equal(fs.readFileSync(ownerFile, "utf8"), broken);
    assert.equal((await app.project()).revision, changed.revision);
  },
);
