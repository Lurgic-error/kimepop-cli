// The network providers use a scope-bound archive. SQLite retains its
// original file format. Neither restore path replaces the active database.
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { resolveProject, UserError } = require("../utils/project");
const { snapshot, checksum, connect, details } = require("../gui/database");
const ledger = require("../templates/core/db/revisions");

function fail(message) {
  throw new UserError(message);
}
const exists = (file) => fs.lstatSync(file, { throwIfNoEntry: false });
function unused(file) {
  if (["", "-wal", "-shm", "-journal"].some((suffix) => exists(file + suffix)))
    fail("Choose a new, unused filename without SQLite sidecars.");
}

function previewDestination(root, output) {
  const parent = path.dirname(output);
  if (!path.isAbsolute(process.env.KIMEPOP_BACKUP_PATH) || !exists(parent)?.isDirectory())
    fail("Use an absolute backup path in an existing private storage directory.");
  const relative = path.relative(fs.realpathSync(root), fs.realpathSync(parent));
  if (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep))
    fail("Choose protected backup storage outside the service directory.");
  fs.accessSync(parent, fs.constants.W_OK | fs.constants.X_OK);
  if (exists(output)) fail("Choose a new, unused backup path.");
}

// A normal read-only SQLite connection can still create WAL and SHM files.
// Only inspect a closed, checkpointed source. Immutable mode must never skip
// pending changes or report a match if the file changed during the check.
function previewSQLite(file, inspect) {
  function identity() {
    const info = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
    if (!info?.isFile()) fail("Choose an existing regular SQLite database.");
    if (["-wal", "-shm", "-journal"].some((suffix) => exists(file + suffix)))
      fail("Close SQLite writers and finish the checkpoint before previewing a database with sidecars.");
    return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join("/");
  }
  const before = identity();
  const uri = pathToFileURL(file).href + "?mode=ro&immutable=1";
  const db = new (require("node:sqlite").DatabaseSync)(uri, { readOnly: true });
  let revision;
  try {
    db.exec("PRAGMA temp_store=MEMORY; PRAGMA query_only=ON");
    revision = inspect(db);
  } finally {
    db.close();
  }
  if (identity() !== before) fail("The SQLite source changed. Pause writers and preview again.");
  return revision;
}

async function verify(project, pkg, file, preview = false) {
  function inspect(db) {
    db.exec("PRAGMA trusted_schema = OFF");
    if (
      db.prepare("PRAGMA integrity_check").get().integrity_check !== "ok" ||
      db.prepare("PRAGMA foreign_key_check").get() ||
      db.prepare("SELECT payload FROM kp_documents WHERE collection='_control' AND record='write'").get()
        ?.payload !== "1"
    )
      fail("Check database integrity before continuing.");
    const events = db
      .prepare("SELECT record,payload FROM kp_documents WHERE collection=? ORDER BY record")
      .all(ledger.sqlBucket)
      .map(({ record, payload }) => {
        const value = JSON.parse(payload);
        if (value._id !== record) fail("Invalid SQLite revision key.");
        return value;
      });
    const versions = require("./migrate").revisions(project.root);
    const applied = ledger.read(events, pkg.name, "sqlite");
    if (
      !applied.length ||
      !pkg.name ||
      applied.length !== versions.length ||
      applied.some((v, i) => v.contract !== versions[i].contract || v.checksum !== versions[i].hash) ||
      applied.at(-1).contract !== ledger.signature(project.modulesDir)
    )
      fail("Use the matching project with its complete applied migration revisions.");
    return applied.length;
  }
  return preview ? previewSQLite(file, inspect) : connect("sqlite", { file }, {}, inspect);
}

module.exports = async function copy(target, approved, { dryRun = false } = {}) {
  const restore = target !== undefined;
  const project = resolveProject();
  const root = project.root;
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    const config = path.join(root, ".env");
    const env = {
      ...(exists(config) && require("node:util").parseEnv(fs.readFileSync(config, "utf8"))),
      ...process.env,
    };
    if (env.KIMEPOP_TENANT_MODE !== undefined || env.TENANT_ID || env.SERVICE_PURPOSE || pkg.enterprise ||
        env.OIDC_DISCOVERY === "true" || Object.keys(env).some((key) => key.startsWith("KIMEPOP_OIDC_")))
      fail("Use the scoped tenant or enterprise recovery workflow.");
    if (env.KIMEPOP_BACKUP_KEY !== undefined)
      fail("This command cannot read or write encrypted backups. Use an approved encrypted backup tool.");
    // The original MongoDB scaffold has no kimepop.database property.
    const driver = pkg.kimepop?.database ?? "mongodb";
    if (!["sqlite", "postgres", "mysql", "mongodb"].includes(driver) || (env.DB_DRIVER && env.DB_DRIVER !== driver))
      fail("Check the service database driver against the selected profile.");
    if (!process.env.KIMEPOP_BACKUP_PATH) fail("Set KIMEPOP_BACKUP_PATH to a file in protected storage.");
    if (restore && !/^[a-f0-9]{64}$/.test(approved)) fail("Supply a trusted SHA-256 checksum.");
    const backup = path.resolve(process.env.KIMEPOP_BACKUP_PATH);
    if (dryRun && !restore) previewDestination(root, backup);
    if (driver !== "sqlite") {
      const receipt = await require("./backupNetwork")({ project, pkg, env, driver, backup, target, approved, dryRun });
      if (dryRun && !restore) previewDestination(root, backup);
      console.log(JSON.stringify(receipt));
      return;
    }
    if (!process.getBuiltinModule?.("node:sqlite")?.backup)
      fail("Use Node.js with node:sqlite backup support for this command.");
    const output = restore ? path.resolve(target) : backup;
    if (!/\.(sqlite|db)$/i.test(output)) fail("Choose a new .db or .sqlite file.");
    const source = details("sqlite", env.DATABASE_URL || "app.db", root);
    if (output === source.file) fail("Use a new target separate from the active database.");
    unused(output);
    if (dryRun && !restore) {
      const revision = await verify(project, pkg, source.file, true);
      previewDestination(root, output);
      unused(output);
      console.log(JSON.stringify({
        operation: "backup-preview", driver, revision, dryRun: true,
        pending: ["sqlite-backup", "verify-copy", "publish-copy"],
      }));
      return;
    }
    const dir = fs.mkdtempSync(path.join(path.dirname(output), ".kp-copy-"));
    try {
      const file = path.join(dir, "copy.db");
      if (restore) {
        if (!exists(backup)?.isFile()) fail("Select a regular backup file.");
        fs.copyFileSync(backup, file, fs.constants.COPYFILE_EXCL);
      } else await snapshot("sqlite", source, file, null, dir);
      fs.chmodSync(file, 0o600);
      const sha256 = await checksum(file);
      if (restore && sha256 !== approved) fail("Backup checksum differs from the trusted value.");
      const revision = await verify(project, pkg, file);
      if (dryRun) {
        unused(output);
        console.log(JSON.stringify({
          operation: "restore-preview", driver: "sqlite", revision, sha256, dryRun: true, pending: ["publish-copy"],
        }));
        return;
      }
      const fd = fs.openSync(file, "r");
      try {
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      unused(output);
      // Creating a link on the same filesystem is atomic and fails if another
      // operator won the race. Renaming could clobber an unrelated file.
      fs.linkSync(file, output);
      console.log(
        JSON.stringify({ operation: restore ? "restore" : "backup", driver: "sqlite", revision, sha256 }),
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  } catch (err) {
    if (err instanceof UserError) throw err;
    fail("Cannot verify the database copy. Check the project, revision history and storage permissions.");
  }
};
