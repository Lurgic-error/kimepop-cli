const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { generate, service } = require("./fixtures/workflow-service.cjs");
const { backupPreview } = require("./fixtures/node-backup.cjs");
const digest = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");

test(
  "Node backup preview verifies a closed SQLite service without writing a copy, staging files or WAL sidecars",
  { skip: process.env.KP_OPERATIONS_LIVE !== "1", timeout: 90000 },
  async (t) => {
    const { run, root, env, workspace } = await generate(t, "node");
    t.after(() => workspace.console.close());
    const base = path.dirname(root);
    const file = path.join(base, "source & special%.sqlite");
    const output = path.join(base, "preview.sqlite");
    env.DATABASE_URL = file;
    env.KIMEPOP_BACKUP_PATH = output;
    const reject = (pattern) => assert.throws(
      () => run("backup", "--dry-run"),
      (err) => err.status === 1 && !String(err.stdout) && pattern.test(String(err.stderr)) &&
        !String(err.stderr).includes(base),
    );
    require("node:child_process").execFileSync(process.execPath, ["src/db.js", "migrate"], {
      cwd: root, env, stdio: "pipe",
    });
    run("migrate", "create", "initial");
    run("migrate", "apply");
    backupPreview(run, root, env, "sqlite");
    const db = new (require("node:sqlite").DatabaseSync)(file);
    try {
      assert.equal(db.prepare("PRAGMA journal_mode=WAL").get().journal_mode, "wal");
    } finally {
      db.close();
    }
    backupPreview(run, root, env, "sqlite");
    const original = digest(file);
    for (const suffix of ["-wal", "-shm", "-journal"]) {
      fs.writeFileSync(file + suffix, "reserved");
      reject(/sidecar|journal|checkpoint/i);
      assert.equal(fs.readFileSync(file + suffix, "utf8"), "reserved");
      fs.unlinkSync(file + suffix);
      fs.writeFileSync(output + suffix, "reserved");
      reject(/unused|sidecar/i);
      fs.unlinkSync(output + suffix);
    }
    fs.symlinkSync(file, output);
    reject(/unused/i);
    fs.unlinkSync(output);
    for (const [destination, pattern] of [
      [file, /active database|unused/i],
      [path.join(base, "new.txt"), /\.db|\.sqlite/i],
      [path.join(base, "absent", "new.db"), /directory|storage/i],
      [path.join(root, "copy.sqlite"), /outside|storage/i],
    ]) {
      env.KIMEPOP_BACKUP_PATH = destination;
      reject(pattern);
    }
    env.KIMEPOP_BACKUP_PATH = output;
    env.DATABASE_URL = path.join(base, "missing.db");
    reject(/database|source/i);
    assert.equal(fs.existsSync(env.DATABASE_URL), false);
    env.DATABASE_URL = file;
    const pkg = path.join(root, "package.json");
    fs.writeFileSync(pkg, JSON.stringify({ ...JSON.parse(fs.readFileSync(pkg)), name: "other-service" }));
    reject(/revision|project/i);
    assert.equal(digest(file), original);
    assert.ok(!fs.existsSync(output));
    assert.ok(!fs.readdirSync(base).some(name => name.startsWith(".kp-copy-")));
  },
);

test(
  "Node CLI protects the original database and starts the generated app on a verified SQLite copy",
  { skip: process.env.KP_OPERATIONS_LIVE !== "1", timeout: 180000 },
  async (t) => {
    const { request, run, env, root, server, workspace, design } = await service(t, "node");
    t.after(() => workspace.console.close());
    const base = path.dirname(root);
    const backup = path.join(base, "snapshot.sqlite");
    const target = path.join(base, "recovered.sqlite");
    const original = env.DATABASE_URL;
    env.KIMEPOP_BACKUP_PATH = backup;
    const check = (fn, pattern) =>
      assert.throws(fn, (err) => pattern.test(String(err.stderr)) && !String(err.stderr).includes(base));
    const create = async (quantity) => {
      const result = await request("owner", "POST", "", { quantity, cost: "12.00" });
      assert.equal(result.code, 201);
      return result.data.claimId;
    };
    const id = await create(1);
    await server.stop();
    check(() => run("backup", "--dry-run"), /revision/i);
    check(() => run("backup"), /revision/i);
    assert.ok(!fs.existsSync(backup));
    run("migrate", "create", "baseline");
    run("migrate", "apply");
    env.KIMEPOP_BACKUP_KEY = "synthetic";
    check(() => run("backup"), /encrypt/i);
    delete env.KIMEPOP_BACKUP_KEY;
    env.KIMEPOP_TENANT_MODE = "dedicated";
    check(() => run("backup"), /tenant/i);
    delete env.KIMEPOP_TENANT_MODE;
    backupPreview(run, root, env, "sqlite");
    const receipt = JSON.parse(run("backup"));
    const hash = digest(backup);
    assert.equal(receipt.sha256, hash);
    assert.equal(receipt.revision, 1);
    assert.equal(fs.statSync(backup).mode & 0o077, 0);
    check(() => run("backup"), /new|unused/i);
    check(() => run("backup", "--dry-run"), /new|unused/i);
    await server.start(design, "test", new AbortController().signal, []);
    const later = await create(2);
    await server.stop();
    const prior = digest(original);
    require("./fixtures/node-backup.cjs").preview(run, root, "sqlite", target, hash);
    assert.equal(fs.existsSync(target), false);
    assert.equal(digest(original), prior);
    check(() => run("restore", target, "0".repeat(64), "--dry-run"), /checksum/i);
    const recover = (to = target, key = hash) => run("restore", to, key);
    check(() => recover(original), /new|unused/i);
    check(() => recover(target, "0".repeat(64)), /checksum/i);
    assert.ok(!fs.existsSync(target));
    fs.symlinkSync(original, target);
    check(() => recover(), /new|unused/i);
    fs.unlinkSync(target);
    fs.writeFileSync(target + "-wal", "reserved");
    check(() => recover(), /new|unused/i);
    fs.unlinkSync(target + "-wal");
    const pkg = path.join(root, "package.json");
    const text = fs.readFileSync(pkg, "utf8");
    fs.writeFileSync(pkg, JSON.stringify({ ...JSON.parse(text), name: "other-service" }));
    check(() => recover(), /revision|project/i);
    fs.writeFileSync(pkg, text);
    assert.ok(!fs.existsSync(target));
    const exec = require("node:util").promisify(require("node:child_process").execFile);
    const start = () => exec(process.execPath, [require.resolve("../bin/cli"), "restore", target, hash], {
      cwd: root, env, timeout: 60000,
    });
    const attempts = await Promise.allSettled([start(), start()]);
    const published = attempts.filter(a => a.status === "fulfilled");
    assert.equal(published.length, 1);
    assert.equal(JSON.parse(published[0].value.stdout).sha256, hash);
    assert.equal(attempts.find(a => a.status === "rejected").reason.code, 1);
    assert.equal(digest(target), hash);
    assert.equal(digest(backup), hash);
    assert.equal(digest(original), prior);
    assert.equal(fs.statSync(target).mode & 0o077, 0);
    assert.ok(!fs.readdirSync(base).some((f) => f.startsWith(".kp-copy-")));
    env.DATABASE_URL = target;
    run("migrate", "verify");
    await server.start(design, "test", new AbortController().signal, []);
    assert.equal((await request("owner", "GET", "/" + id)).data.quantity, 1);
    assert.equal((await request("owner", "GET", "/" + later)).code, 404);
    assert.equal((await request("owner", "GET", "/" + id, undefined, [])).code, 403);
    assert.equal(digest(original), prior);
  },
);
