// Never accept an existing application, URI or database from the caller.
// Each case owns one generated service and a disposable private provider.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { service } = require("../fixtures/workflow-service.cjs");
const privateDatabase = require("../fixtures/workflow-database.cjs");
const { preview } = require("../fixtures/node-backup.cjs");

function digest(value) {
  return createHash("sha256").update(value).digest("hex");
}
function goURI(driver, uri) {
  if (driver === "mongodb") return uri;
  const u = new URL(uri);
  return u.username + ":" + u.password + "@tcp(" + u.host + ")" + u.pathname + "?parseTime=true";
}
async function state(driver, db, env) {
  const { checkDestination, connect, details } = require("../../gui/database");
  const inspect = (uri, fn) => connect(driver, details(driver, uri, "", "go"), env, fn);
  const rows = await inspect(db.uri(), async (connection) =>
    driver === "mongodb"
      ? connection.collection("kp_documents").find({}).sort({ _id: 1 }).toArray()
      : (await connection.query("SELECT * FROM kp_documents ORDER BY doc_key"))[0],
  );
  await inspect(goURI(driver, db.restoreURI), (connection) =>
    checkDestination(driver, connection, db.recovery),
  );
  return digest(JSON.stringify(rows));
}

for (const driver of ["mysql", "mongodb"]) {
  test(
    "Go CLI recovers a verified " + driver + " service without replacing the source",
    {
      skip:
        process.env.KP_PRIVATE_GO_BACKUP !== "1" ||
        process.env.KP_OPERATIONS_LIVE !== "1" ||
        !process.env.KIMEPOP_GUI_TEST_GO,
      timeout: 360000,
    },
    async (t) => {
      const cleanup = [];
      t.after(async () => {
        while (cleanup.length) await cleanup.pop()();
      });
      const owned = { after: (fn) => cleanup.push(fn), diagnostic: (m) => t.diagnostic(m) };
      let stage = "private provider";
      try {
        if (driver === "mysql") {
          const endpoint =
            process.env.DOCKER_HOST ||
            execFileSync("docker", ["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"], {
              stdio: "pipe",
              encoding: "utf8",
            }).trim();
          if (!endpoint.startsWith("unix://")) throw Error();
        }
        const db = await privateDatabase(owned, driver, "go", { restore: true });
        Object.assign(db.settings, { GOPROXY: "off", GOFLAGS: "-p=1", GOTOOLCHAIN: "local" });
        delete db.settings.MONGO_URI;
        stage = "generate and start";
        const { env, workspace, request, server, root, design, run } = await service(
          owned,
          "go",
          undefined,
          db,
        );
        cleanup.push(() => workspace.console.close());
        await server.stop();
        if (db.tools) env.PATH = db.tools + path.delimiter + env.PATH;
        const source = env.DATABASE_URL;
        const backup = path.join(path.dirname(root), "snapshot.kpbackup");
        env.KIMEPOP_BACKUP_PATH = backup;
        const settings = path.join(root, ".env");
        const settingsDigest = () => (fs.existsSync(settings) ? digest(fs.readFileSync(settings)) : null);
        const unchanged = settingsDigest();
        const start = () => server.start(design, "test", new AbortController().signal, []);
        const actor = "000000000000000000000001";
        const create = async (quantity) => {
          const result = await request(actor, "POST", "", { quantity, cost: "12.00" });
          assert.equal(result.code, 201, "synthetic record creation");
          assert.ok(result.data.claimId);
          return result.data.claimId;
        };
        const safe = (output) => {
          const hidden = [
            source,
            env.DATABASE_URL,
            new URL(db.restoreURI).password,
            new URL(db.copyURI).password,
            driver === "mysql" ? source.split("@tcp(")[0].split(":")[1] : new URL(source).password,
            path.dirname(root),
            "127.0.0.1",
            "://",
            "@tcp(",
          ];
          assert.ok(
            hidden.every((value) => !output.includes(value)),
            "unexpected private diagnostics",
          );
        };
        function reject(pattern, ...args) {
          let status, message;
          try {
            run(...args);
          } catch (error) {
            status = error.status;
            assert.ok(!error.stdout?.length, "no receipt for a failed operation");
            message = String(error.stderr);
          }
          assert.equal(status, 1, "the CLI must reject " + stage);
          safe(message);
          assert.ok(pattern.test(message), "expected " + stage + " explanation");
        }
        function receipt(operation, ...args) {
          const result = run(operation, ...args).toString();
          safe(result);
          const value = JSON.parse(result);
          assert.deepEqual(Object.keys(value).sort(), ["driver", "operation", "revision", "sha256"]);
          assert.equal(value.operation, operation);
          assert.equal(value.driver, driver);
          assert.equal(value.revision, 1);
          assert.equal(value.sha256, digest(fs.readFileSync(backup)));
          return value.sha256;
        }
        stage = "missing revision";
        reject(/revision/i, "backup");
        stage = "baseline";
        run("migrate", "create", "initial");
        run("migrate", "apply");
        run("migrate", "verify");
        stage = "initial data";
        await start();
        const first = await create(1);
        await server.stop();
        stage = "read-only backup";
        const initial = await state(driver, db, env);
        const planned = run("migrate", "backup", "--dry-run").toString();
        safe(planned);
        assert.deepEqual(JSON.parse(planned), {
          operation: "backup-preview",
          driver,
          revision: 1,
          dryRun: true,
          pending: ["native-backup", "publish-copy"],
        });
        assert.equal(fs.existsSync(backup), false);
        assert.equal(await state(driver, db, env), initial);
        stage = "backup";
        const hash = receipt("backup");
        assert.equal(fs.statSync(backup).mode & 0o077, 0);
        assert.equal(await state(driver, db, env), initial);
        stage = "occupied output";
        reject(/unused|new/i, "migrate", "backup");
        stage = "post-snapshot data";
        await start();
        const later = await create(2);
        await server.stop();
        const current = await state(driver, db, env);
        assert.notEqual(current, initial);
        stage = "wrong checksum";
        reject(/checksum/i, "restore", db.recovery, "0".repeat(64));
        reject(/checksum/i, "restore", db.recovery, "0".repeat(64), "--dry-run");
        stage = "altered native bytes";
        const original = fs.readFileSync(backup);
        const changed = Buffer.from(original);
        changed[changed.length - 1] ^= 1;
        fs.writeFileSync(backup, changed);
        reject(/checksum/i, "restore", db.recovery, hash);
        fs.writeFileSync(backup, original);
        stage = "current target";
        reject(/new|unused/i, "restore", "kp_workflow", hash);
        stage = "malformed target";
        reject(/new|unused/i, "restore", "../other", hash);
        stage = "insufficient destination grant";
        reject(/permission|privilege|target/i, "restore", db.recovery, hash);
        env.DATABASE_URL = goURI(driver, db.copyURI);
        stage = "other source profile";
        reject(/source|match/i, "restore", "kp_other", hash);
        env.DATABASE_URL = goURI(driver, db.restoreURI);
        stage = "read-only preview";
        assert.equal(await state(driver, db, env), current);
        preview(run, root, driver, db.recovery, hash);
        assert.equal(await state(driver, db, env), current);
        t.diagnostic(
          driver +
            " · read-only preview preserved all source data, files, receipts and settings and left the target absent",
        );
        stage = "restore and read back revisions";
        assert.equal(receipt("restore", db.recovery, hash), hash);
        stage = "occupied destination";
        reject(/already|unused/i, "restore", db.recovery, hash);
        reject(/already|unused/i, "restore", db.recovery, hash, "--dry-run");
        assert.equal(digest(fs.readFileSync(backup)), hash);
        assert.equal(settingsDigest(), unchanged);
        assert.ok(!fs.readdirSync(path.dirname(root)).some((f) => f.startsWith(".kp-copy-")));
        stage = "recovered service";
        env.DATABASE_URL = goURI(driver, db.copyURI);
        run("migrate", "verify");
        await start();
        assert.equal((await request(actor, "GET", "/" + first)).data.quantity, 1);
        assert.equal((await request(actor, "GET", "/" + later)).code, 404);
        assert.equal((await request(actor, "GET", "/" + first, undefined, [])).code, 403);
        await server.stop();
        stage = "preserved original";
        env.DATABASE_URL = source;
        run("migrate", "verify");
        await start();
        assert.equal((await request(actor, "GET", "/" + first)).data.quantity, 1);
        assert.equal((await request(actor, "GET", "/" + later)).data.quantity, 2);
        await server.stop();
        t.diagnostic(driver + " · original 2 rows, copy 1 row, missing grant 403, later record absent 404");
      } catch (error) {
        if (error instanceof assert.AssertionError) throw error;
        throw Error("Private " + driver + " operation failed at " + stage + ".");
      }
    },
  );
}
