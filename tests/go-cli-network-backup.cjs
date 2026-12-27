// These failures must precede any database command. Real disposable providers
// are exercised separately in integration/go-network-backup.cjs.
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const go = process.env.KIMEPOP_GUI_TEST_GO || process.env.KIMEPOP_GO;
const opts = { skip: !go, timeout: 115000 };

function fixture(t, driver) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp go copy ")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, "store");
  const backup = path.join(dir, "archive");
  const env = {
    HOME: dir,
    TMPDIR: dir,
    PATH: process.env.PATH,
    DB_DRIVER: driver,
    KIMEPOP_NODE_CLI: require.resolve("../bin/cli"),
    KIMEPOP_BACKUP_PATH: backup,
    DATABASE_URL: driver === "sqlite" ? path.join(dir, "source.db") : "private-fixture",
    KIMEPOP_DEBUG: "1",
  };
  const call = (args, extra) =>
    spawnSync(go, args, {
      cwd: args[0] === "new" ? dir : root,
      env: { ...env, ...extra },
      stdio: "pipe",
      encoding: "utf8",
      timeout: 30000,
    });
  function ok(...args) {
    const res = call(args);
    assert.equal(res.status, 0, "expected " + args[0] + " to succeed");
    return res.stdout;
  }
  function reject(args, pattern, extra) {
    const res = call(args, extra);
    assert.equal(res.status, 1, "expected " + args[0] + " refusal");
    assert.ok(
      res.stdout === "" &&
        ![dir, "private-fixture", "node:internal", "://"].some((s) => res.stderr.includes(s)),
    );
    assert.ok(pattern.test(res.stderr), "Expected safe refusal matching " + pattern);
    assert.equal(fs.existsSync(backup), false);
    assert.equal(fs.existsSync(path.join(root, "unexpected")), false);
  }
  ok("new", "store", "--db", driver);
  ok("m", "item", "-f", "title:string!");
  return { dir, root, env, ok, reject };
}

for (const driver of ["mysql", "mongodb"]) {
  test("Go " + driver + " backup requires versioned source and a trusted operator companion", opts, (t) => {
    const f = fixture(t, driver);
    f.reject(["backup"], /revision/i);
    f.ok("migrate", "create", "initial");
    const shim = path.join(f.root, "bin/cli.js");
    fs.mkdirSync(path.dirname(shim), { recursive: true });
    fs.writeFileSync(shim, 'require("fs").writeFileSync("unexpected","x");');
    f.reject(["backup"], /companion|matching/i, { KIMEPOP_NODE_CLI: shim });
    f.reject(["migrate", "backup"], /companion|matching/i, { KIMEPOP_NODE_CLI: "bin/cli.js" });
    f.reject(["--offline", "backup"], /unavailable offline/i);
    f.reject(["backup"], /driver|profile/i, { DB_DRIVER: "postgres" });
    for (const extra of [
      { TENANT_ID: "private-fixture" },
      { SERVICE_PURPOSE: "private-fixture" },
      { KIMEPOP_TENANT_MODE: "isolated" },
      { OIDC_DISCOVERY: "true" },
      { KIMEPOP_OIDC_MODE: "private-fixture" },
    ]) {
      f.reject(["backup"], /tenant|scoped|enterprise/i, extra);
    }
    f.reject(["backup"], /encrypted|encryption/i, { KIMEPOP_BACKUP_KEY: "private-fixture" });
    f.reject(["restore", "unused", "unchecked"], /checksum|SHA-256/i);
    f.reject(["restore", "unused", "1".repeat(64), "--dry-run", "--dry-run=false"], /dry-run/i);
    f.reject(["backup"], /connection|database/i);
    f.reject(["backup", "--dry-run"], /connection|database/i);
    f.reject(["migrate", "backup", "extra"], /backup|argument/i);
    f.ok("m", "shelf", "-f", "name:string!");
    f.reject(["backup"], /revision|untracked|source/i);
  });
}

test("Go native SQLite backup and copy verification work with no Node companion", opts, (t) => {
  const f = fixture(t, "sqlite");
  f.env.KIMEPOP_NODE_CLI = "missing/cli.js";
  f.ok("migrate", "create", "initial");
  f.ok("migrate", "apply");
  const target = path.join(f.dir, "recovered.db");
  assert.match(f.ok("backup"), /snapshot bytes/);
  const digest = createHash("sha256").update(fs.readFileSync(f.env.KIMEPOP_BACKUP_PATH)).digest("hex");
  f.ok("restore", target, digest, "--dry-run");
  assert.ok(!fs.existsSync(target));
  f.ok("restore", target, digest);
  f.env.DATABASE_URL = target;
  f.ok("migrate", "verify");
});

test(
  "Go rejects a missing or service-local native utility before allocating a new destination",
  { ...opts, skip: opts.skip || process.platform === "win32" },
  (t) => {
    const f = fixture(t, "mysql");
    f.ok("migrate", "create", "initial");
    const tools = path.join(f.dir, "utilities");
    fs.mkdirSync(tools);
    fs.symlinkSync(process.execPath, path.join(tools, "node"));
    const options = { PATH: tools };
    const args = ["restore", "unused", "1".repeat(64)];
    f.reject(args, /install.*mysql.*tool/i, options);
    const local = path.join(f.root, "mysql");
    fs.writeFileSync(local, "#!/bin/sh\nexit 1\n", { mode: 0o700 });
    fs.symlinkSync(local, path.join(tools, "mysql"));
    f.reject(args, /install.*mysql.*tool/i, options);
    f.reject(["backup", "--dry-run"], /connection|profile/i, options);
  },
);

test(
  "Go accepts only a matching operator helper and a receipt for the requested operation",
  { ...opts, skip: opts.skip || process.platform === "win32" },
  (t) => {
    const f = fixture(t, "mongodb");
    f.ok("migrate", "create", "initial");
    const install = path.join(f.dir, "operator");
    for (const name of ["bin", "gui/web"]) fs.mkdirSync(path.join(install, name), { recursive: true });
    fs.writeFileSync(path.join(install, "bin", "cli.js"), "");
    fs.writeFileSync(path.join(install, "gui", "server.js"), "");
    fs.writeFileSync(
      path.join(install, "package.json"),
      JSON.stringify({ name: "kimepop", bin: { kimepop: "bin/cli.js" } }),
    );
    for (const file of ["data.js", "design.mjs"])
      fs.copyFileSync(path.join(__dirname, "../gui/web", file), path.join(install, "gui/web", file));
    const options = { KIMEPOP_NODE_CLI: path.join(install, "bin/cli.js") };
    const commands = path.join(install, "commands");
    fs.symlinkSync(f.root, commands);
    fs.writeFileSync(path.join(f.root, "goBackup.js"), 'require("node:fs").writeFileSync("unexpected","x")');
    f.reject(["backup", "--dry-run"], /companion/i, options);
    fs.unlinkSync(commands);
    fs.mkdirSync(commands);
    // A different operation and an unexpected property are not proof.
    fs.writeFileSync(
      path.join(commands, "goBackup.js"),
      'process.stdin.resume();process.stdout.write(JSON.stringify({receipt:{operation:"restore",driver:"mysql",note:"private-fixture"}}))',
    );
    f.reject(["backup", "--dry-run"], /unconfirmed/i, options);
    // A valid reply may end with whitespace, but never a second JSON value.
    const receipt = {
      operation: "backup-preview",
      driver: "mongodb",
      revision: 1,
      dryRun: true,
      pending: ["native-backup", "publish-copy"],
    };
    const reply = (suffix) => {
      const data = JSON.stringify({ receipt }) + suffix;
      fs.writeFileSync(
        path.join(commands, "goBackup.js"),
        `process.stdin.resume();process.stdout.write(${JSON.stringify(data)});`,
      );
    };
    f.env.KIMEPOP_NODE_CLI = options.KIMEPOP_NODE_CLI;
    reply("\n");
    assert.deepEqual(JSON.parse(f.ok("backup", "--dry-run")), receipt);
    for (const suffix of ["\nnull", "\n" + JSON.stringify({ receipt }), "\n{"]) {
      reply(suffix);
      f.reject(["backup", "--dry-run"], /unconfirmed/i);
    }
  },
);
