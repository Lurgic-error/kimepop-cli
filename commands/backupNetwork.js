// One private, managed archive. Its independently retained checksum covers
// both the source binding and every byte handed to the native restore tool.
const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { pipeline } = require("node:stream/promises");
const { UserError } = require("../utils/project");
const { revisions } = require("./migrate");
const ledger = require("../templates/core/db/revisions");
const { checkCopy, documentHead } = require("../gui/restore-versions");
const {
  details,
  connect,
  snapshot,
  checksum,
  recoveryScope,
  newDatabaseName,
  checkDestination,
  recoveryURI,
} = require("../gui/database");

function fail(message) {
  throw new UserError(message);
}

function profile(driver, env, root, runtime) {
  try {
    const endpoint = env[runtime === "node" && driver === "mongodb" ? "MONGO_URI" : "DATABASE_URL"];
    const c = details(driver, endpoint, root, runtime);
    if (["postgres", "sys"].includes(c.database.toLowerCase())) throw Error();
    // The Go DSN parser accepts only TCP and the optional parseTime=true.
    if (runtime === "go" && driver === "mysql") {
      if (!c.port || c.port > 65535) throw Error();
      return c;
    }
    // Do not let a connection option select different databases or transports
    // for the driver and its command-line tools.
    const keys = [...c.params.keys()].map((k) => k.toLowerCase());
    if (new Set(keys).size !== keys.length) throw Error();
    if (
      driver === "postgres" &&
      (keys.some((k) => k !== "sslmode") ||
        !["disable", "require", "verify-ca", "verify-full", null].includes(c.params.get("sslmode")))
    )
      throw Error();
    if (
      driver === "mysql" &&
      (keys.some((k) => !["ssl", "parsetime"].includes(k)) ||
        !["true", "false", null].includes(c.params.get("ssl")))
    )
      throw Error();
    if (driver === "mongodb") {
      const url = new URL(endpoint);
      // Preserve the original account's authentication database when reading
      // the new destination. A restore never accepts a second arbitrary URL.
      if (url.username && !keys.includes("authsource")) url.searchParams.set("authSource", c.database);
      c.uri = url.href;
      c.singleDatabase = true;
    }
    return c;
  } catch {
    fail("Check the service database connection and native tool options.");
  }
}

function nodeHead(project, pkg, driver) {
  const chain = revisions(project.root);
  const last = chain.at(-1);
  if (
    !last ||
    !pkg.name ||
    last.project !== pkg.name ||
    last.driver !== driver ||
    last.contract !== ledger.signature(project.modulesDir)
  )
    fail("Use the matching generated service with its complete migration revisions.");
  return { revision: chain.length, hash: last.hash };
}

function binding({ project, pkg, driver, runtime = "node", revision }, source) {
  const head = runtime === "go"
    ? documentHead(project.root, pkg.name, driver, revision)
    : nodeHead(project, pkg, driver);
  if (!head) fail("Check the saved Go service and matching migration revisions.");
  const scope = recoveryScope({
    root: fs.realpathSync(project.root),
    runtime,
    driver,
    profile: "cli",
    config: source,
  });
  // No connection string, filesystem location, credentials or service names
  // appear in the header. The chain's final hash includes its predecessors.
  const id = ledger.digest(JSON.stringify([scope, head.hash]));
  return { revision: head.revision, header: Buffer.from("KIMEPOP-DB-1 " + id + "\n") };
}

async function verify(root, design, driver, env, target, revision, client) {
  const result = await checkCopy({
    root,
    design,
    driver,
    target,
    open: (fn) => (client ? fn(client) : connect(driver, target, env, fn)),
  });
  const history = result.versionCheck;
  if (history.state !== "match" || history.snapshot !== revision)
    fail("Check read permissions and the complete applied database revisions against this service.");
}

async function unpack(backup, header, approved, raw) {
  if (!fs.lstatSync(backup, { throwIfNoEntry: false })?.isFile())
    fail("Choose a regular managed snapshot file.");
  const source = await fs.promises.open(
    backup,
    fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0),
  );
  try {
    const prefix = Buffer.alloc(header.length);
    const stat = await source.stat();
    if (
      !stat.isFile() ||
      stat.size <= prefix.length ||
      (await source.read(prefix, 0, prefix.length, 0)).bytesRead !== prefix.length ||
      !prefix.equals(header)
    )
      fail("The archive does not match this source, database and service revision.");
    const hash = createHash("sha256").update(prefix);
    const input = source.createReadStream({ start: prefix.length, autoClose: false });
    if (raw) {
      input.on("data", (chunk) => hash.update(chunk));
      await pipeline(input, fs.createWriteStream(raw, { flags: "wx", mode: 0o600 }));
    } else {
      for await (const chunk of input) hash.update(chunk);
    }
    if (hash.digest("hex") !== approved) fail("Backup checksum differs from the trusted value.");
  } finally {
    await source.close();
  }
}

async function recover({ driver, env, target, project, dryRun, runtime = "node" }, source, raw, dir, verifyCopy) {
  let started = false;
  try {
    await connect(driver, source, env, async (db) => {
      // Creating a database is separate from permission to read service data.
      // Recheck this account's source history before allocating a destination.
      await verifyCopy(source, db);
      await checkDestination(driver, db, target);
      if (dryRun) return;
      started = true;
      let reservation;
      if (driver === "postgres") await db.query('CREATE DATABASE "' + target + '"');
      else if (driver === "mysql") await db.query("CREATE DATABASE `" + target + "`");
      else {
        // MongoDB creates databases implicitly. Reserve this one with a
        // private marker, then require that only our marker is present.
        const destination = db.client.db(target);
        const marker = "_kp_recovery_" + randomUUID().replaceAll("-", "");
        reservation = await destination.createCollection(marker);
        const names = await destination.listCollections({}, { nameOnly: true, maxTimeMS: 2500 }).toArray();
        if (names.length !== 1 || names[0].name !== marker) throw Error();
      }
      await snapshot(driver, source, raw, target, dir);
      const uri = recoveryURI(driver, runtime, source, target);
      await verifyCopy(details(driver, uri, project.root, runtime));
      if (reservation) await reservation.drop();
    });
  } catch (error) {
    if (!started && error instanceof UserError) throw error;
    if (started)
      fail(
        "Restore unconfirmed. Inspect the target, privileges and migration revisions before trying a fresh destination. The active connection was not switched.",
      );
    fail("Check the source connection and permission to create a new database.");
  }
}

module.exports = async function network(options) {
  const { project, pkg, env, driver, backup, target, approved, dryRun, runtime = "node" } = options;
  const restore = target !== undefined;
  const source = profile(driver, env, project.root, runtime);
  if (restore && (!newDatabaseName(source.database, target) || target.toLowerCase() === "postgres"))
    fail("Choose a new, unused database name on the selected server.");
  if (!restore && fs.lstatSync(backup, { throwIfNoEntry: false })) fail("Choose a new, unused backup path.");
  const { revision, header } = binding(options, source);
  if (!source.port) fail("Check the database connection port.");
  const design = { runtime, name: pkg.name };
  const verifyCopy = async (destination, client) => {
    await verify(project.root, design, driver, env, destination, revision, client);
    if (!binding(options, source).header.equals(header)) fail("The service revisions changed.");
  };
  const dir = dryRun ? null : fs.mkdtempSync(path.join(path.dirname(backup), ".kp-copy-"));
  const raw = dir && path.join(dir, "native");
  try {
    if (restore) {
      await unpack(backup, header, approved, raw);
      await recover(options, source, raw, dir, verifyCopy);
      if (dryRun)
        return {
          operation: "restore-preview",
          driver,
          revision,
          sha256: approved,
          dryRun: true,
          pending: ["create-database", "native-restore", "verify-copy"],
        };
      return { operation: "restore", driver, revision, sha256: approved };
    }
    await verifyCopy(source);
    if (dryRun)
      return { operation: "backup-preview", driver, revision, dryRun: true, pending: ["native-backup", "publish-copy"] };
    await snapshot(driver, source, raw, null, dir);
    if (!fs.statSync(raw).size) fail("The database tool returned an empty snapshot.");
    await verifyCopy(source);
    const packed = path.join(dir, "archive");
    fs.writeFileSync(packed, header, { mode: 0o600, flag: "wx" });
    await pipeline(fs.createReadStream(raw), fs.createWriteStream(packed, { flags: "a" }));
    const sha256 = await checksum(packed);
    const fd = fs.openSync(packed, "r");
    try {
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.linkSync(packed, backup);
    return { operation: "backup", driver, revision, sha256 };
  } finally {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
};
