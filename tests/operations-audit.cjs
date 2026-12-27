// Generated APIs, real GUI and a disposable HTTPS Object Lock protocol fixture.
const managedService = require("./fixtures/managed-service.cjs");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { test } = require("node:test"),
  assert = require("node:assert/strict");
const { randomBytes, createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { chromium } = require("playwright");
const jwt = require("jsonwebtoken");
const fingerprint = (bytes) => createHash("sha256").update(bytes);
async function vault(t, dir) {
  const cert = path.join(dir, "tls.pem"),
    key = path.join(dir, "tls.key");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-nodes",
      "-newkey",
      "rsa:2048",
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
      "-days",
      "1",
      "-keyout",
      key,
      "-out",
      cert,
    ],
    { stdio: "pipe" },
  );
  const archive = path.join(dir, "archive");
  execFileSync("go", ["build", "-p", "1", "-o", archive, "./tests/fixtures/archive"], {
    stdio: "pipe",
    cwd: path.resolve(__dirname, ".."),
  });
  const until = new Date(Date.now() + 86400000).toISOString().replace(/\.\d+Z$/, "Z");
  const writes = [],
    methods = [];
  let down = true,
    hold;
  const storage = require("node:https").createServer(
    { cert: fs.readFileSync(cert), key: fs.readFileSync(key) },
    async (req, res) => {
      methods.push(req.method);
      if (req.method === "PUT") {
        const data = [];
        for await (const c of req) data.push(c);
        writes.push(Buffer.concat(data));
        assert.equal(req.headers["if-none-match"], "*");
        assert.equal(req.headers["x-amz-object-lock-mode"], "COMPLIANCE");
      } else if (down) {
        res.writeHead(503);
        return res.end();
      }
      if (req.method === "HEAD" && hold) {
        const check = hold;
        hold = null;
        check.arrived();
        await check.released;
      }
      res.writeHead(200, {
        "x-amz-version-id": "locked-1",
        "content-length": req.method === "HEAD" ? writes[0].length : 0,
        "x-amz-object-lock-mode": "COMPLIANCE",
        "x-amz-object-lock-retain-until-date": until,
        "x-amz-checksum-sha256": fingerprint(writes[0]).digest("base64"),
        "x-amz-server-side-encryption": "aws:kms",
        "x-amz-server-side-encryption-aws-kms-key-id": "fixture",
      });
      res.end();
    },
  );
  await new Promise((resolve) => storage.listen(0, "127.0.0.1", resolve));
  t.after(() => storage.close());
  const origin = "https://127.0.0.1:" + storage.address().port;
  return {
    writes,
    methods,
    suspend() {
      let arrived, release;
      const started = new Promise((resolve) => (arrived = resolve));
      const released = new Promise((resolve) => (release = resolve));
      hold = { arrived, released };
      return { started, release };
    },
    recover() {
      down = false;
    },
    archive,
    config: {
      origin,
      until,
      kms: "fixture",
      put: origin + "/object?put=private",
      head: origin + "/object?head=private",
    },
  };
}
function archiveFixture(runtime, engine = "sqlite", database = {}, { direct = false } = {}) {
  test(
    runtime +
      " " +
      engine +
      (direct
        ? " archive confirms the browser submission once and verifies retention after reload"
        : " archive requires fresh service authorization, locks reviewed events and verifies after reload"),
    { timeout: 360000 },
    async (t) => {
      const old = { ...process.env };
      const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-service-audit-")));
      t.after(() => {
        process.env = old;
        fs.rmSync(dir, { recursive: true, force: true });
      });
      const root = path.join(dir, "demo"),
        go = runtime === "go";
      const signing = randomBytes(32).toString("hex");
      const { config, writes, methods, suspend, recover, archive } = await vault(t, dir);
      for (const key of [
        "TENANT_ID",
        "JWT_AUDIENCE",
        "JWT_ISSUER",
        "KIMEPOP_IAM_ORIGIN",
        "KIMEPOP_ACCOUNT_POLICY",
      ])
        delete process.env[key];
      Object.assign(process.env, {
        KIMEPOP_GUI_HOME: path.join(dir, "state"),
        AUTH_MODE: "jwt",
        JWT_SECRET: signing,
        NODE_ENV: "test",
        LOG_LEVEL: "silent",
        DB_DRIVER: engine,
        DATABASE_URL: database.DATABASE_URL || path.join(dir, "fixture.db"),
        ...(engine === "mongodb" ? { MONGO_URI: database.MONGO_URI } : {}),
        ...(database.MYSQL_SERVER_PUBLIC_KEY_FILE
          ? { MYSQL_SERVER_PUBLIC_KEY_FILE: database.MYSQL_SERVER_PUBLIC_KEY_FILE }
          : {}),
        GOMAXPROCS: "1",
      });
      const cli = go ? [process.env.KIMEPOP_GO] : [process.execPath, require.resolve("../bin/cli")];
      const run = (cwd, ...args) => execFileSync(cli[0], [...cli.slice(1), ...args], { cwd, stdio: "pipe" });
      run(dir, "new", "demo", "--db", engine);
      run(
        root,
        "m",
        "product",
        "-f",
        "name:string!",
        ...(engine === "mysql" ? ["--field-options", '{"name":{"unique":true}}'] : []),
        ...(go ? ["--module-options", '{"auditTrail":true}'] : []),
      );
      if (go) {
        if (["sqlite", "postgres"].includes(engine)) run(root, "migrate", "create", "base");
        run(root, "migrate", "apply");
      } else execFileSync(process.execPath, ["src/db.js", "migrate"], { cwd: root, stdio: "pipe" });
      if (go) {
        const { validateBehavior } = await import("../gui/web/domain.mjs");
        const entity = {
          name: "product",
          fields: [{ name: "name", type: "string" }],
          statuses: [],
          behavior: { auditTrail: true },
        };
        validateBehavior(entity, "go:" + engine);
        assert.throws(() => validateBehavior(entity, "go:oracle"));
        assert.throws(() => validateBehavior(entity, "go:sqlserver"));
      }
      const gui = await require("../gui/server")({ port: "0", chooseFolder: async () => root });
      const browser = await chromium.launch();
      t.after(async () => {
        await browser.close();
        gui.close();
      });
      const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
      page.setDefaultTimeout(6500);
      const base = "http://127.0.0.1:" + gui.address().port;
      const capture = async (name) => {
        if (process.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(
              process.env.KP_EVIDENCE,
              "ops-audit-" + runtime + "-" + (engine === "sqlite" ? "" : engine + "-") + name + ".png",
            ),
          });
      };
      const btn = (name) => page.getByRole("button", { name, exact: true }).last();
      const click = (name) => btn(name).click();
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.name));
      await page.goto(base + "/");
      await page.locator("#startup").waitFor({ state: "detached", timeout: 30000 });
      await btn("Open project").click({ timeout: 30000 });
      await btn("Choose folder…").click({ timeout: 30000 });
      await btn("Review changes").waitFor({ timeout: 30000 });
      const link = base + "/?view=audit" + new URL(page.url()).hash;
      const post = (endpoint, action, payload = {}) =>
        page.evaluate(
          async ({ endpoint, action, payload }) => {
            const headers = {
              "Content-Type": "application/json",
              "X-Kimepop-Session": new URLSearchParams(location.hash.slice(1)).get("project"),
            };
            const send = (url, d) => fetch("/" + url, { method: "POST", headers, body: JSON.stringify(d) });
            const { revision } = await (await send("project", {})).json();
            const response = await send(endpoint, {
              revision,
              id: crypto.randomUUID(),
              confirmed: true,
              action,
              ...payload,
            });
            return response.ok ? response.json() : { error: response.status };
          },
          { endpoint, action, payload },
        );
      const subscription = await post("operations", "notify", {
        events: ["domain"],
        modules: ["product"],
        match: "suffix",
        filter: "CREATED",
      });
      assert.deepEqual(subscription.eventModules, ["product"]);
      const origin = await managedService(post, "start");
      const issue = (permissions, userId = "audit-fixture") =>
        jwt.sign({ userId, permissions }, signing, { expiresIn: "5m" });
      const write = async (id, concurrent = false) => {
        const res = await fetch(origin + "/api/v1/products" + (id ? "/" + id : ""), {
          method: id ? "PATCH" : "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer " + issue(["product:create", "product:update"]),
          },
          body: JSON.stringify(id ? { name: "after-secret", version: 1 } : { name: "private-contents" }),
        });
        if (concurrent) return { status: res.status, id: (await res.json()).data?.productId };
        assert.equal(res.status, id ? 200 : 201);
        return (await res.json()).data.productId;
      };
      const pair = engine === "mysql" ? await Promise.all([write(null, true), write(null, true)]) : null;
      if (pair) assert.deepEqual(pair.map((p) => p.status).sort(), [201, 409]);
      const recordId = pair ? pair.find((p) => p.status === 201).id : await write();
      assert.ok(recordId);
      for (let i = 0; i < 80; i++) {
        if ((await post("operations", "status")).inbox?.length) break;
        await page.waitForTimeout(60);
      }
      const checkInbox = async () => {
        const { inbox } = await post("operations", "status");
        assert.equal(inbox.length, 1);
        assert.equal(inbox[0].module, "product");
        assert.equal(inbox[0].message, "PRODUCT_CREATED");
        assert.doesNotMatch(JSON.stringify(inbox), /private|audit-fixture|secret/);
      };
      await checkInbox();
      const file = path.join(
        process.env.KIMEPOP_GUI_HOME,
        fingerprint(root).digest("hex"),
        "service-archive.json",
      );
      require("../gui/settings").writeJSON(file, { ...config, module: "product", recordId });
      const admin = (action, payload) => post("admin", action, payload);
      const grants = ["product:read", go ? "product:audit" : "console:audit"];
      const login = async (permissions, userId) => {
        assert.equal((await admin("bearer", { token: issue(permissions, userId) })).status, 200);
        return { module: "product", recordId, archiveScope: (await admin("describe")).archiveScope };
      };
      let scope = await login(grants);
      assert.equal((await admin("archive-service-review", scope)).error, 422);
      const all = [...grants, go ? "product:auditExport" : "console:auditExport"];
      const stale = scope;
      scope = await login(all);
      assert.equal((await admin("archive-service-review", stale)).error, 422);
      if (engine === "sqlite") {
        const changed = path.join(path.dirname(file), "settings.json");
        assert.equal(fs.existsSync(changed), false);
        require("../gui/settings").writeJSON(changed, {
          active: "changed",
          profiles: [{ id: "changed", driver: "sqlite", name: "Other", uri: process.env.DATABASE_URL }],
          values: {},
        });
        const staleSource = await admin("archive-service-review", scope);
        fs.unlinkSync(changed);
        assert.equal(staleSource.error, 422, "Do not bind service history to a profile edited after launch");
      }
      const snapshot = await admin("archive-service-review", scope);
      assert.equal(snapshot.archive?.count, 1);
      const parallelUser = await login(all, "other-reader");
      const parallelReview = await admin("archive-service-review", parallelUser);
      assert.equal(parallelReview.archive.count, 1);
      assert.notEqual(
        parallelReview.archive.approval,
        snapshot.archive.approval,
        "Different operators need independent approvals",
      );
      assert.equal(
        parallelReview.archive.sha256,
        snapshot.archive.sha256,
        "Actor information must stay outside the exported record window",
      );
      scope = await login(all);
      assert.doesNotMatch(JSON.stringify(snapshot), /private|audit-fixture|after-secret/);
      assert.equal(
        (await admin("archive-service", { ...scope, approval: snapshot.archive.approval, confirmed: false }))
          .error,
        422,
      );
      await write(recordId);
      assert.equal(
        (await admin("archive-service", { ...scope, approval: snapshot.archive.approval })).error,
        422,
      );
      assert.equal(writes.length, 0);
      async function open() {
        await page.goto(link);
        await page.getByLabel("Record ID", { exact: true }).fill(recordId);
        await click("Read history");
      }
      await open();
      await click("Review event archive");
      await btn("Lock 2 events").waitFor();
      await capture(direct ? "confirmed-review" : "review");
      await page.keyboard.press("Escape");
      assert.equal(writes.length, 0);
      await click("Review event archive");
      process.env.KIMEPOP_GO = archive;
      let submitted = 0;
      const matches = (request, action) =>
        request.url() === base + "/admin" &&
        request.method() === "POST" &&
        request.postDataJSON()?.action === action;
      const countSubmission = (request) => {
        if (matches(request, "archive-service")) submitted++;
      };
      const verified = page
        .getByRole("status")
        .filter({ hasText: "Verified retention for 2 events · Version locked-1" });
      async function confirmInBrowser(name, action) {
        const [response] = await Promise.all([
          page.waitForResponse((r) => matches(r.request(), action), { timeout: 60000 }),
          btn(name).click({ timeout: 30000 }),
        ]);
        assert.equal(response.status(), 200);
        const request = response.request().postDataJSON();
        assert.equal(request.confirmed, action === "archive-service");
        assert.ok(request.module === "product" && request.recordId === recordId);
        const receipt = await response.json();
        assert.equal(receipt.state, "verified");
        assert.equal(receipt.count, 2);
        assert.equal(receipt.version, "locked-1");
        assert.ok(receipt.approval && receipt.approval === request.approval);
        assert.equal(writes.length, 1);
        assert.equal(receipt.bytes, writes[0].length);
        assert.equal(receipt.sha256, fingerprint(writes[0]).digest("hex"));
        await verified.waitFor({ timeout: 30000 });
        return receipt;
      }
      let receipt;
      if (direct) {
        // A successful response must reach the editor without interception or a status lookup.
        recover();
        page.on("request", countSubmission);
        receipt = await confirmInBrowser("Lock 2 events", "archive-service");
        assert.deepEqual(methods, ["PUT", "HEAD"]);
      } else {
        await page.route("**/admin", async (route) => {
          if (route.request().postDataJSON()?.action !== "archive-service") return route.continue();
          submitted++;
          await route.fetch();
          await route.abort();
        });
        await click("Lock 2 events");
        await btn("Check status").waitFor();
      }
      assert.equal(writes.length, 1);
      assert.equal(submitted, 1);
      const content = writes[0].toString();
      assert.doesNotMatch(
        content,
        /private|audit-fixture|after-secret|before|actor|email|changes|correlationId/,
      );
      assert.deepEqual(
        content
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line).action)
          .sort(),
        ["PRODUCT_CREATED", "PRODUCT_UPDATED"],
      );
      await capture(direct ? "confirmed" : "unknown");
      await click("Done");
      recover();
      await page.reload();
      await open();
      if (direct) {
        await verified.waitFor({ timeout: 30000 });
        const checked = await confirmInBrowser("Verify retention", "archive-service-verify");
        assert.ok(checked.approval === receipt.approval && checked.sha256 === receipt.sha256);
        assert.deepEqual(methods, ["PUT", "HEAD", "HEAD"]);
        page.off("request", countSubmission);
      } else {
        await click("Check status");
      }
      await btn("Verify retention").waitFor();
      assert.equal(writes.length, 1);
      await capture(direct ? "confirmed-locked" : "locked");
      for (const width of [768, 320]) {
        await page.setViewportSize({ width, height: 850 });
        await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
        if (width === 320) await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
        await btn("Verify retention").scrollIntoViewIfNeeded();
        assert.ok(
          await page.evaluate(
            () =>
              document.documentElement.scrollWidth <= innerWidth &&
              [...document.querySelectorAll("dialog[open]")].every((d) => d.scrollWidth <= d.clientWidth + 1),
          ),
        );
        await capture((direct ? "confirmed-" : "") + width);
      }
      await click("Done");
      await checkInbox();
      if (!direct) await page.unroute("**/admin");
      const configPath = path.join(path.dirname(file), "service-archive.json");
      const revise = (over) =>
        require("../gui/settings").writeJSON(configPath, { ...config, module: "product", recordId, ...over });
      revise({ kms: "other" });
      assert.equal((await admin("archive-service-review", scope)).error, 422);
      revise({ put: config.put + "-new", head: config.head + "-new" });
      const locked = await admin("archive-service-review", scope);
      assert.equal(locked.archive.state, "verified");
      assert.equal(locked.archive.version, "locked-1");
      const lockedInput = { ...scope, approval: locked.archive.approval };
      assert.equal((await admin("archive-service", lockedInput)).error, 422);
      const gate = suspend();
      const checking = admin("archive-service-verify", lockedInput);
      const changed = path.join(path.dirname(file), "settings.json");
      assert.equal(fs.existsSync(changed), false);
      try {
        await Promise.race([
          gate.started,
          checking.then(() => {
            throw Error("Verification did not reach HEAD");
          }),
        ]);
        const swap = await admin("bearer", { token: issue(grants) });
        assert.equal(swap.error, 409, "The host must block account switches during an authorized request");
        require("../gui/settings").writeJSON(changed, {
          active: "second",
          profiles: [{ id: "second", driver: engine, name: "Other", uri: process.env.DATABASE_URL }],
          values: {},
        });
      } finally {
        gate.release();
      }
      const late = await checking;
      fs.unlinkSync(changed);
      assert.equal(late.error, 422, "A late reply must stay private to the original source");
      const denied = await login(grants);
      assert.equal((await admin("archive-service-review", denied)).error, 422);
      const stranger = await login(all, "other-reader");
      assert.equal(
        (await admin("archive-service-review", stranger)).error,
        422,
        "A new reader cannot inspect another operator’s locked window",
      );
      const fresh = await login(all);
      assert.equal(
        (await admin("archive-service-verify", { ...fresh, approval: lockedInput.approval })).state,
        "verified",
      );
      assert.equal(submitted, 1);
      assert.equal(writes.length, 1);
      assert.deepEqual(errors, []);
      process.env.KIMEPOP_GO = old.KIMEPOP_GO;
      await managedService(post, "stop");
    },
  );
}
module.exports = archiveFixture;
if (require.main === module) {
  for (const runtime of ["node", "go"]) archiveFixture(runtime);
  for (const runtime of ["node", "go"]) archiveFixture(runtime, "sqlite", {}, { direct: true });
  test("Node standalone MongoDB warns during startup and leaves all business data untouched", async (t) => {
    const old = { ...process.env };
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-readonly-")));
    t.after(() => {
      process.env = old;
      fs.rmSync(dir, { recursive: true, force: true });
    });
    delete process.env.KIMEPOP_TEST_MONGO_URI;
    const { connect } = require("./integration/mongo");
    // The generated service closes Mongoose's default client during its
    // startup check. Keep the independent observer alive for database readback.
    const connection = await connect(t, { isolatedClient: true });
    const root = path.join(dir, "demo");
    Object.assign(process.env, {
      KIMEPOP_GUI_HOME: path.join(dir, "state"),
      AUTH_MODE: "dev",
      NODE_ENV: "test",
      LOG_LEVEL: "silent",
      MONGO_URI: "mongodb://127.0.0.1:" + connection.port + "/" + connection.name,
    });
    const run = (cwd, ...args) =>
      execFileSync(process.execPath, [require.resolve("../bin/cli"), ...args], { cwd, stdio: "pipe" });
    run(dir, "new", "demo", "--db", "mongodb");
    run(root, "m", "product", "-f", "name:string!");
    const db = require(path.join(root, "src/db"));
    const logs = [];
    require(path.join(root, "src/core/logging/logger")).logger.warn = (message) => logs.push(message);
    await db.connectDatabase();
    try {
      assert.match(logs.join("\n"), /replica set/);
    } finally {
      await db.disconnectDatabase();
    }
    const gui = await require("../gui/server")({ port: "0", chooseFolder: async () => root });
    const browser = await chromium.launch();
    t.after(async () => {
      await browser.close();
      gui.close();
    });
    const page = await browser.newPage({ viewport: { width: 1440, height: 920 } });
    page.setDefaultTimeout(9000);
    const base = "http://127.0.0.1:" + gui.address().port;
    const click = (name) => page.getByRole("button", { name, exact: true }).last().click();
    await page.goto(base + "/");
    await click("Open project");
    await click("Choose folder…");
    await page.getByRole("button", { name: "Review changes" }).waitFor();
    await page.goto(base + "/?view=server" + new URL(page.url()).hash);
    await page.setViewportSize({ width: 768, height: 920 });
    await click("Start server");
    await click("Start server");
    await page.getByText(/Audited writes require a MongoDB replica set/).waitFor();
    const health = page.getByRole("button", { name: "Check health", exact: true });
    const dialog = page.getByRole("dialog");
    for (const width of [768, 320, 1440]) {
      await page.setViewportSize({ width, height: width === 320 ? 700 : 920 });
      await page.emulateMedia({ colorScheme: width === 320 ? "dark" : "light", reducedMotion: "reduce" });
      await page.evaluate((width) => {
        document.documentElement.style.fontSize = width === 320 ? "200%" : "";
      }, width);
      // An auto-waiting click alone can pass after the overlay has faded.
      await health.scrollIntoViewIfNeeded();
      const reachable = await health.evaluate((button) => {
        const { left, top, width, height } = button.getBoundingClientRect();
        return button.contains(document.elementFromPoint(left + width / 2, top + height / 2));
      });
      if (process.env.KP_EVIDENCE) {
        const suffix = width === 768 ? "" : "-" + width;
        await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "ops-audit-standalone" + suffix + ".png") });
      }
      assert.ok(reachable, "Startup feedback must leave the health action clickable at " + width);
      await page.getByRole("status").filter({ hasText: "Start server · Passed" }).waitFor();
      if (width === 320) await health.press("Enter");
      else await health.click();
      await dialog.getByRole("button", { name: "Run check", exact: true }).waitFor();
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      assert.ok(await health.evaluate((button) => document.activeElement === button));
    }
    const address = await page
      .getByText(/^http:\/\/127\.0\.0\.1:\d+$/)
      .first()
      .innerText();
    const response = await fetch(address + "/api/v1/products", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "reject" }),
    });
    assert.equal(response.status, 500);
    assert.equal(await connection.collection("products").countDocuments({}), 0);
    assert.equal(await connection.collection("auditlogs").countDocuments({}), 0);
    await click("Stop server");
    await click("Stop server");
  });
}
