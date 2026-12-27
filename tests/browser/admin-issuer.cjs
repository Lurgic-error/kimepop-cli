const test = require("node:test"),
  assert = require("node:assert/strict");
const path = require("node:path"),
  fs = require("node:fs"),
  os = require("node:os");
const { randomBytes, randomUUID } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { runtime } = require("../../gui/operation-runtime");
const project = require("../../gui/project");
const admin = require("../../gui/admin");

test(
  "standalone IAM authorizes a separate consumer and refuses ungranted writes",
  { timeout: 180000 },
  async (t) => {
    const node = !!process.env.KP_IAM_TEST_MONGO;
    if (node) {
      if (process.env.KIMEPOP_TEST_MONGO_URI) throw Error("Use private IAM fixtures only.");
      const db = await require("../integration/mongo").connect(t, { replicaSet: true });
      process.env.MONGO_URI = "mongodb://127.0.0.1:" + db.port + "/" + db.name + "?replicaSet=rs0";
    }
    const runDir = fs.mkdtempSync(path.join(os.tmpdir(), "console-issuer-"));
    t.after(() => fs.rmSync(runDir, { recursive: true, force: true }));
    const cli = node
      ? [process.execPath, require.resolve("../../bin/cli")]
      : [process.env.KIMEPOP_GO || "kimepop-go"];
    const secret = randomBytes(48).toString("hex"),
      password = randomBytes(20).toString("hex");
    const email = "member@example.test",
      owner = "fixture@example.test";
    const stops = [];
    const services = {};
    delete process.env.KIMEPOP_IAM_ORIGIN;
    try {
      for (const name of ["issuer", "consumer"]) {
        const iam = name === "issuer";
        const driver = node && iam ? "mongodb" : "sqlite";
        const root = path.join(runDir, name);
        const stateDir = path.join(runDir, "state-" + name);
        fs.mkdirSync(stateDir);
        const settings = {
          ...process.env,
          AUTH_MODE: "jwt",
          JWT_SECRET: secret,
          DB_DRIVER: driver,
          NODE_ENV: "test",
          LOG_LEVEL: "silent",
        };
        if (driver === "sqlite") {
          delete settings.MONGO_URI;
          settings.DATABASE_URL = path.join(runDir, name + ".db");
        }
        const run = (cwd, ...args) =>
          execFileSync(cli[0], [...cli.slice(1), ...args], { cwd, env: settings, stdio: "pipe" });
        run(runDir, "new", name, "--db", driver);
        if (iam) {
          run(root, "add-iam");
          fs.writeFileSync(
            path.join(root, ".kimepop/consumer-permissions.json"),
            JSON.stringify(["product:read", "product:create"]),
          );
          run(root, "generate");
        } else run(root, "m", "product", "-f", "name:string!", ...(node ? [] : ["--files"]));
        if (!node) {
          run(root, "migrate", "create", "base");
          run(root, "migrate", "apply");
        } else if (!iam)
          execFileSync(process.execPath, ["src/db.js", "migrate"], {
            cwd: root,
            env: settings,
            stdio: "pipe",
          });
        const { read } = project(root, cli);
        const { design, revision } = read();
        const ctx = { root, read, stateDir, env: () => settings };
        const proc = runtime(
          ctx,
          () => {},
          () => {},
        );
        stops.push(proc.stop);
        const handle = admin({
          ...ctx,
          origin: proc.origin,
          fileBody: () => ({ name: "file.txt", type: "text/plain", bytes: Buffer.from("Uploaded contents") }),
        });
        const action = (action, body) =>
          handle({ action, revision: read().revision, id: randomUUID(), confirmed: true, ...body });
        const call = (route, body, params) => action("call", { route, body, params });
        if (iam) assert.equal((await action("seed", { email: owner, password })).status, 201);
        await proc.start(design, revision, new AbortController().signal, []);

        services[name] = { call, action, settings, handle };
      }
      const { issuer, consumer } = services;
      const initial = await consumer.action("describe");
      assert.equal(initial.external, null);
      assert.equal(initial.issuers.length, 1);
      const [identity] = initial.issuers;
      await assert.rejects(consumer.action("link", { issuer: "http://127.0.0.1:12345" }));
      issuer.settings.JWT_AUDIENCE = "mismatch";
      await assert.rejects(consumer.action("link", { issuer: identity.id }));
      delete issuer.settings.JWT_AUDIENCE;
      issuer.settings.JWT_SECRET = randomBytes(48).toString("hex");
      assert.equal((await consumer.action("describe")).issuers.length, 0);
      issuer.settings.JWT_SECRET = secret;
      const linked = await consumer.action("link", { issuer: identity.id });
      assert.equal(linked.status, 200);
      assert.ok((await consumer.action("describe")).external);
      const list = "GET /api/v1/products",
        create = "POST /api/v1/products";
      assert.equal((await issuer.action("login", { email: owner, password })).status, 200);
      assert.equal(
        (await issuer.call("POST /api/v1/roles", { name: "reader", permissions: ["product:read"] })).status,
        201,
      );
      assert.equal(
        (
          await issuer.call("POST /api/v1/users", {
            email,
            fullName: "Synthetic Reader",
            password,
            roles: ["reader"],
          })
        ).status,
        201,
      );
      assert.equal((await consumer.call(list)).status, 401);
      assert.equal((await consumer.action("login", { email, password })).status, 200);
      assert.equal((await consumer.call(list)).status, 200);
      assert.equal((await consumer.call(create, { name: "Denied" })).status, 403);
      assert.equal((await consumer.action("refresh")).status, 200);
      assert.equal((await consumer.action("logout")).status, 200);
      assert.equal((await consumer.call(list)).status, 401);
      assert.equal((await consumer.action("login", { email: owner, password })).status, 200);
      const created = await consumer.call(create, { name: "Accepted" });
      assert.equal(created.status, 201);
      if (node) {
        const params = { productId: created.body.data.productId },
          history = "GET /api/v1/products/{productId}/audit";
        assert.equal((await consumer.call(history, undefined, params)).status, 200);
        assert.equal((await consumer.action("logout")).status, 200);
        assert.equal((await consumer.action("login", { email, password })).status, 200);
        assert.equal((await consumer.call(history, undefined, params)).status, 403);
      } else {
        assert.equal(
          (await consumer.action("describe")).modules.find((m) => m.name === "product").upload,
          true,
        );
        const recordId = created.body.data.productId;
        const upload = await consumer.action("upload", { recordId, module: "product", fileId: randomUUID() });
        assert.equal(upload.status, 201);
        const listed = await consumer.call("GET /api/v1/products/{productId}/files", undefined, {
          productId: recordId,
        });
        assert.equal(listed.body.data.length, 1);
      }
      issuer.handle.close();
      assert.equal((await consumer.action("describe")).authenticated, false);
    } finally {
      for (const stop of stops) await stop();
    }
  },
);
