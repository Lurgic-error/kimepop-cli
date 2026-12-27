const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");

// Only invalid profiles and non-routable input. All three native tool paths
// have opt-in service checks in tests/integration/node-network-backup.cjs.
function local(t, driver) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-archive-check-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cwd = path.join(dir, "service");
  for (const folder of ["modules", "core"]) fs.mkdirSync(path.join(cwd, "src", folder), { recursive: true });
  const pkg = { name: "delivery", ...(driver === "mongodb" ? {} : { kimepop: { database: driver } }) };
  fs.writeFileSync(path.join(cwd, "package.json"), JSON.stringify(pkg));
  const backup = path.join(dir, "private.kpbackup");
  const uri = driver + "://marker:never-print-this@localhost:0/delivery";
  const env = {
    PATH: process.env.PATH,
    HOME: dir,
    TMPDIR: dir,
    KIMEPOP_DEBUG: "1",
    DB_DRIVER: driver,
    KIMEPOP_BACKUP_PATH: backup,
    [driver === "mongodb" ? "MONGO_URI" : "DATABASE_URL"]: uri,
  };
  const reject = (pattern, args, settings = {}) => {
    const result = spawnSync(process.execPath, [require.resolve("../bin/cli"), ...args], {
      env: { ...env, ...settings },
      cwd,
      stdio: "pipe",
      timeout: 12000,
      encoding: "utf8",
    });
    assert.equal(result.status, 1, "the preflight must fail before a database command");
    assert.equal(result.stdout, "");
    for (const value of [dir, "never-print-this", "localhost", "marker", "://", " at "])
      assert.equal(result.stderr.includes(value), false, "diagnostics must omit private input");
    assert.match(result.stderr, pattern);
    assert.equal(fs.existsSync(backup), false);
    assert.deepEqual(fs.readdirSync(dir), ["service"]);
  };
  return { reject, cwd };
}

test("Node backup declines unsupported profiles and malformed settings without disclosing input", (t) => {
  const { reject, cwd } = local(t, "postgres");
  for (const restricted of [
    { SERVICE_PURPOSE: "billing" },
    { OIDC_DISCOVERY: "true" },
    { TENANT_ID: "tenant" },
  ])
    reject(/tenant|scoped/i, ["backup"], restricted);
  reject(/encrypted/i, ["backup"], { KIMEPOP_BACKUP_KEY: "never-print-this" });
  reject(/driver|database/i, ["backup"], { DB_DRIVER: "mysql" });
  reject(/connection/i, ["backup"], { DATABASE_URL: "postgres://marker:never-print-this@" });
  fs.writeFileSync(path.join(cwd, ".env"), "KIMEPOP_TENANT_MODE=isolated\n");
  reject(/tenant|scoped/i, ["backup"]);
});

test("Node restore rejects active and system targets, unsafe names and malformed approval before connecting", (t) => {
  const { reject } = local(t, "mongodb");
  for (const name of ["Delivery", "admin", "sys", "../other", "ledger.finance", "kp_".padEnd(47, "a")])
    reject(/new.*database|unused/i, ["restore", name, "0".repeat(64)]);
  reject(/checksum/i, ["restore", "separate", "unchecked"]);
  reject(/checksum/i, ["restore", "separate", "unchecked", "--dry-run"]);
});

test("network backup never runs without the generated service revision chain", (t) => {
  const { reject } = local(t, "mysql");
  reject(/revision/i, ["backup"]);
});

for (const driver of ["postgres", "mysql", "mongodb"]) {
  test("Node backup preview requires a bound " + driver + " source and a separate unused destination", (t) => {
    const { reject, cwd } = local(t, driver);
    const args = ["backup", "--dry-run"];
    reject(/revision/i, args);
    reject(/connection/i, args, { [driver === "mongodb" ? "MONGO_URI" : "DATABASE_URL"]: "" });
    reject(/KIMEPOP_BACKUP_PATH/i, args, { KIMEPOP_BACKUP_PATH: "" });
    reject(/outside|storage/i, args, { KIMEPOP_BACKUP_PATH: path.join(cwd, "copy.kpbackup") });
    reject(/directory|storage/i, args, { KIMEPOP_BACKUP_PATH: path.join(cwd, "..", "absent", "copy") });
    reject(/tenant|scoped/i, args, { TENANT_ID: "private" });
    reject(/encrypted/i, args, { KIMEPOP_BACKUP_KEY: "never-print-this" });
    reject(/once/i, [...args, "--dry-run"]);
  });
}
