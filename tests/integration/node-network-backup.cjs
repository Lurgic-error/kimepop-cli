// Run one private provider at a time. The fixture accepts no existing URL,
// database, application path or account from the operator.
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { service } = require("../fixtures/workflow-service.cjs");
const { backupPreview, state, preview } = require("../fixtures/node-backup.cjs");
const privateDatabase = require("../fixtures/workflow-database.cjs");
const privatePostgres = require("../fixtures/private-postgres.cjs");

async function fixture(t, driver) {
  if (driver !== "postgres") return privateDatabase(t, driver, "node", { restore: true });
  const pg = await privatePostgres(t);
  t.diagnostic(pg.version);
  await pg.sql("CREATE DATABASE kp_workflow OWNER kp_reader");
  await pg.sql("ALTER ROLE kp_denied CREATEDB");
  const recovery = "kp_workflow_copy";
  return {
    driver,
    recovery,
    tools: process.env.KP_PRIVATE_PG_BIN,
    uri: (db) => pg.uri(db, "kp_reader"),
    restoreURI: pg.uri("kp_workflow", "kp_denied"),
    copyURI: pg.uri(recovery, "kp_denied"),
    prepare: () => pg.sql("GRANT SELECT ON ALL TABLES IN SCHEMA public TO kp_denied", [], "kp_workflow"),
    exists: async (name) => (await pg.sql("SELECT 1 FROM pg_database WHERE datname=$1", [name])).length > 0,
  };
}

for (const driver of ["postgres", "mysql", "mongodb"]) {
  test(
    "Node CLI recovers a verified " + driver + " service without replacing the source",
    {
      skip: process.env.KP_PRIVATE_NODE_BACKUP !== "1" || process.env.KP_OPERATIONS_LIVE !== "1",
      timeout: 240000,
    },
    async (t) => {
      const cleanup = [];
      t.after(async () => {
        while (cleanup.length) await cleanup.pop()();
      });
      const owned = { after: (fn) => cleanup.push(fn), diagnostic: (m) => t.diagnostic(m) };
      let stage = "private provider";
      try {
        const db = await fixture(owned, driver);
        stage = "generate and start";
        const { env, workspace, request, server, root, design, run } = await service(
          owned,
          "node",
          undefined,
          db,
        );
        cleanup.push(() => workspace.console.close());
        if (db.tools) env.PATH = db.tools + path.delimiter + env.PATH;
        const key = driver === "mongodb" ? "MONGO_URI" : "DATABASE_URL";
        const source = env[key];
        const backup = path.join(path.dirname(root), "snapshot.kpbackup");
        env.KIMEPOP_BACKUP_PATH = backup;
        const settings = path.join(root, ".env");
        const settingsDigest = () =>
          fs.existsSync(settings)
            ? createHash("sha256").update(fs.readFileSync(settings)).digest("hex")
            : null;
        const unchanged = settingsDigest();
        const digest = () => createHash("sha256").update(fs.readFileSync(backup)).digest("hex");
        const start = () => server.start(design, "test", new AbortController().signal, []);
        const actor = "000000000000000000000001";
        const create = async (quantity) => {
          const result = await request(actor, "POST", "", { quantity, cost: "12.00" });
          assert.equal(result.code, 201, "synthetic record creation");
          assert.ok(result.data.claimId);
          return result.data.claimId;
        };
        const safe = (output) => {
          for (const secret of [source, new URL(env[key]).password, path.dirname(root), "127.0.0.1", "://"])
            assert.equal(output.includes(secret), false, "diagnostics disclose private values");
        };
        const reject = (pattern, ...args) => {
          let status, error;
          try {
            run(...args);
          } catch (e) {
            status = e.status;
            error = String(e.stderr);
          }
          assert.equal(status, 1, "the CLI must reject " + stage);
          safe(error);
          assert.ok(pattern.test(error), "expected " + stage + " explanation");
        };
        const receipt = (operation, ...args) => {
          const output = run(operation, ...args).toString();
          safe(output);
          const value = JSON.parse(output);
          assert.deepEqual(Object.keys(value).sort(), ["driver", "operation", "revision", "sha256"]);
          assert.equal(value.driver, driver);
          assert.equal(value.operation, operation);
          assert.equal(value.revision, 1);
          assert.equal(value.sha256, digest());
          return value.sha256;
        };
        stage = "initial data";
        const first = await create(1);
        await server.stop();
        stage = "missing revision";
        reject(/revision/i, "backup");
        reject(/revision/i, "backup", "--dry-run");
        assert.equal(fs.existsSync(backup), false);
        stage = "baseline";
        run("migrate", "create", "initial");
        run("migrate", "apply");
        run("migrate", "verify");
        stage = "read-only backup preview";
        const initial = await state(driver, source, db, env);
        backupPreview(run, root, env, driver);
        assert.equal(fs.existsSync(backup), false);
        assert.equal(await state(driver, source, db, env), initial);
        t.diagnostic(driver + " · backup preview preserved source data and storage without native tools");
        stage = "backup";
        const hash = receipt("backup");
        assert.equal(fs.statSync(backup).mode & 0o077, 0);
        stage = "occupied output";
        reject(/unused|new/i, "backup");
        reject(/unused|new/i, "backup", "--dry-run");
        stage = "post-snapshot data";
        await start();
        const later = await create(2);
        await server.stop();
        stage = "wrong checksum";
        reject(/checksum/i, "restore", db.recovery, "0".repeat(64));
        reject(/checksum/i, "restore", db.recovery, "0".repeat(64), "--dry-run");
        stage = "altered native bytes";
        const original = fs.readFileSync(backup);
        const tampered = Buffer.from(original);
        tampered[tampered.length - 1] ^= 1;
        fs.writeFileSync(backup, tampered);
        reject(/checksum/i, "restore", db.recovery, hash);
        fs.writeFileSync(backup, original);
        stage = "changed generated schema";
        const rules = path.join(root, "src", "modules", "claim", "_generated", "fieldRules.js");
        const before = fs.readFileSync(rules);
        fs.appendFileSync(rules, "\n// local draft change\n");
        reject(/revision/i, "restore", db.recovery, hash);
        fs.writeFileSync(rules, before);
        stage = "current target";
        reject(/new|unused/i, "restore", "kp_workflow", hash);
        stage = "malformed target";
        reject(/new|unused/i, "restore", "../other", hash);
        stage = "insufficient destination grant";
        reject(/permission|privilege|target/i, "restore", db.recovery, hash);
        if (driver === "postgres") reject(/permission|privilege/i, "restore", db.recovery, hash, "--dry-run");
        env[key] = db.copyURI;
        stage = "other source profile";
        reject(/source|match/i, "restore", "kp_other", hash);
        env[key] = db.restoreURI;
        if (driver === "postgres") {
          stage = "create privilege without source read grant";
          reject(/permission|read/i, "restore", db.recovery, hash);
          reject(/permission|read/i, "restore", db.recovery, hash, "--dry-run");
          assert.equal(await db.exists(db.recovery), false);
          t.diagnostic("PostgreSQL · creation rights alone left the named target absent");
          await db.prepare();
          stage = "a successful native command with no restored revisions";
          // Keep all work in the owned fixture. A zero tool exit alone must
          // never certify a copy or allow its partially prepared name to retry.
          const tools = fs.mkdtempSync(path.join(path.dirname(root), "test-tool-"));
          fs.writeFileSync(path.join(tools, "pg_restore"), "#!/bin/sh\nexec cat >/dev/null\n", {
            mode: 0o700,
          });
          const oldPath = env.PATH;
          try {
            env.PATH = tools + path.delimiter + oldPath;
            reject(/unconfirmed|inspect/i, "restore", "kp_incomplete", hash);
          } finally {
            env.PATH = oldPath;
          }
          assert.equal(
            await db.exists("kp_incomplete"),
            true,
            "keep the isolated destination for inspection",
          );
          reject(/already|unused/i, "restore", "kp_incomplete", hash);
          t.diagnostic(
            "PostgreSQL · simulated zero-exit tool left the empty destination unconfirmed and protected",
          );
        }
        stage = "read-only preview";
        const current = await state(driver, source, db, env);
        preview(run, root, driver, db.recovery, hash);
        assert.equal(await state(driver, source, db, env), current);
        t.diagnostic(
          driver + " · preview kept source, receipts, files and configuration intact and destination absent",
        );
        stage = "restore and read back revisions";
        assert.equal(receipt("restore", db.recovery, hash), hash);
        stage = "occupied destination";
        reject(/already|unused/i, "restore", db.recovery, hash);
        reject(/already|unused/i, "restore", db.recovery, hash, "--dry-run");
        assert.equal(digest(), hash);
        assert.equal(settingsDigest(), unchanged, "restore must not edit environment settings");
        assert.ok(!fs.readdirSync(path.dirname(root)).some((f) => f.startsWith(".kp-copy-")));
        stage = "recovered service";
        env[key] = db.copyURI;
        run("migrate", "verify");
        await start();
        assert.equal((await request(actor, "GET", "/" + first)).data.quantity, 1);
        assert.equal((await request(actor, "GET", "/" + later)).code, 404);
        assert.equal((await request(actor, "GET", "/" + first, undefined, [])).code, 403);
        await server.stop();
        stage = "preserved original";
        env[key] = source;
        await start();
        assert.equal((await request(actor, "GET", "/" + first)).data.quantity, 1);
        assert.equal((await request(actor, "GET", "/" + later)).data.quantity, 2);
        await server.stop();
        t.diagnostic(driver + " · original 2 rows, copy 1 row, missing grant 403, later record absent 404");
      } catch (e) {
        if (e instanceof assert.AssertionError) throw e;
        throw Error("Private " + driver + " operation failed at " + stage + ".");
      }
    },
  );
}
