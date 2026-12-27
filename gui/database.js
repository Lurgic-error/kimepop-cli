const fs = require("node:fs"),
  path = require("node:path");
const { randomUUID, createHash } = require("node:crypto");
const { spawn } = require("node:child_process");
const { pipeline } = require("node:stream/promises");
const { UserError } = require("../utils/project");
const { writeJSON, readJSON, digest } = require("./settings");
const fail = (message) => {
  throw new UserError(message);
};
const safeName = /^[a-zA-Z][a-zA-Z0-9_]{0,45}$/;
const idPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const timeout = 8000;
function details(driver, uri, root, runtime) {
  if (typeof uri !== "string" || !uri || uri.length > 4096 || /[\x00-\x1f]/.test(uri))
    fail("Enter a valid connection for this project.");
  if (driver === "sqlite") {
    if (!path.isAbsolute(uri) && !/^[-A-Za-z0-9_]+\.(db|sqlite)$/.test(uri))
      fail("Use a database filename in the project.");
    return { database: path.basename(uri), file: path.resolve(root, uri), uri };
  }
  if (driver === "mysql" && runtime === "go") {
    const parts = uri.match(/^([^:@]+):([^@]*)@tcp\(([\w.-]+):(\d+)\)\/([\w-]+)(?:\?parseTime=true)?$/);
    if (!parts || parts[5].startsWith("-")) fail("Use the Go MySQL TCP connection format.");
    const [, user, password, host, port, database] = parts;
    if (["mysql", "information_schema", "performance_schema", "sys"].includes(database.toLowerCase()))
      fail("Use a dedicated project database.");
    return { user, password, host, port: Number(port), database, uri };
  }
  const u = new URL(uri);
  const protocol = {
    mysql: ["mysql:"],
    postgres: ["postgres:", "postgresql:"],
    mongodb: ["mongodb:", "mongodb+srv:"],
  };
  if (
    !protocol[driver]?.includes(u.protocol) ||
    !u.hostname ||
    !/^\/[a-zA-Z0-9_][a-zA-Z0-9_-]*$/.test(u.pathname) ||
    u.hash
  )
    fail("Check the database type, host and database name.");
  const database = u.pathname.slice(1);
  if (
    [
      "admin",
      "config",
      "local",
      "mysql",
      "template0",
      "template1",
      "information_schema",
      "performance_schema",
    ].includes(database.toLowerCase())
  )
    fail("Use a dedicated project database.");
  if (driver !== "mongodb")
    for (const k of u.searchParams.keys())
      if (!["sslmode", "ssl", "parseTime"].includes(k))
        fail("Use a simple connection URL without file or driver overrides.");
  if (driver === "mongodb")
    for (const k of u.searchParams.keys())
      if (
        !["replicaset", "authsource", "retrywrites", "w", "appname", "tls", "directconnection"].includes(
          k.toLowerCase(),
        )
      )
        fail("Use a standard MongoDB connection without local file overrides.");
  return {
    uri,
    database,
    host: u.hostname,
    port: Number(u.port || (driver === "postgres" ? 5432 : driver === "mongodb" ? 27017 : 3306)),
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    params: u.searchParams,
  };
}
async function connect(driver, config, env, fn) {
  if (driver === "sqlite") {
    if (!fs.lstatSync(config.file).isFile()) fail("Choose an existing SQLite database.");
    const db = new (require("node:sqlite").DatabaseSync)(config.file, { readOnly: true });
    try {
      db.prepare("select count(*) from sqlite_master").get();
      return await fn(db);
    } finally {
      db.close();
    }
  }
  if (driver === "postgres") {
    const client = new (require("pg").Client)({
      connectionString: config.uri,
      connectionTimeoutMillis: timeout,
      statement_timeout: timeout,
    });
    try {
      await client.connect();
      await client.query("SELECT 1");
      return await fn(client);
    } finally {
      await client.end();
    }
  }
  if (driver === "mysql") {
    const { host, port, user, password, database } = config;
    const client = await require("mysql2/promise").createConnection({
      host,
      port,
      user,
      password,
      database,
      connectTimeout: timeout,
      ...(config.params?.get("ssl") === "true" ? { ssl: { rejectUnauthorized: true } } : {}),
      ...(env.MYSQL_SERVER_PUBLIC_KEY_FILE
        ? { serverPublicKey: fs.readFileSync(env.MYSQL_SERVER_PUBLIC_KEY_FILE, "utf8") }
        : {}),
    });
    try {
      await client.ping();
      return await fn(client);
    } finally {
      await client.end();
    }
  }
  if (driver !== "mongodb") fail("This driver needs its native database tools.");
  const client = new (require("mongodb").MongoClient)(config.uri, { serverSelectionTimeoutMS: timeout });
  try {
    await client.connect();
    await client.db().command({ ping: 1 });
    return await fn(client.db());
  } finally {
    await client.close();
  }
}
async function checksum(file) {
  if (!fs.lstatSync(file).isFile()) fail("Invalid snapshot.");
  const hash = createHash("sha256");
  for await (const block of fs.createReadStream(file)) hash.update(block);
  return hash.digest("hex");
}
async function tool(cmd, args, { env, cwd, output, input }) {
  const child = spawn(cmd, args, {
    cwd,
    env,
    timeout: 300000,
    stdio: [input ? "pipe" : "ignore", output ? "pipe" : "ignore", "ignore"],
  });
  const done = new Promise((resolve, reject) => {
    child.on("error", (err) =>
      reject(
        new UserError(
          err.code === "ENOENT"
            ? "Install " + path.basename(cmd) + " on the local builder PATH."
            : "Could not start the database tool.",
        ),
      ),
    );
    child.on("close", (code) =>
      code === 0
        ? resolve()
        : reject(
            new UserError(
              "The database tool failed. Check its version, privileges and the target before continuing.",
            ),
          ),
    );
  });
  try {
    await Promise.all([
      done,
      output && pipeline(child.stdout, fs.createWriteStream(output, { mode: 0o600, flags: "wx" })),
      input && pipeline(fs.createReadStream(input), child.stdin),
    ]);
  } catch (e) {
    child.kill();
    throw e;
  }
}
async function snapshot(driver, c, file, target, stateDir) {
  const env = { PATH: process.env.PATH, HOME: stateDir };
  const streams = target ? { input: file } : { output: file };
  const run = (cmd, ...args) => tool(cmd, args, { env, cwd: stateDir, ...streams });
  if (driver === "sqlite") {
    if (target) {
      fs.copyFileSync(file, target, fs.constants.COPYFILE_EXCL);
      checkSQLite(target);
    } else await connect(driver, c, env, (db) => require("node:sqlite").backup(db, file));
  } else if (driver === "postgres") {
    Object.assign(env, {
      PGHOST: c.host,
      PGPORT: String(c.port),
      PGUSER: c.user,
      PGPASSWORD: c.password,
      PGDATABASE: target || c.database,
      PGSSLMODE: c.params.get("sslmode") || "prefer",
    });
    if (target)
      await run(
        "pg_restore",
        "--no-password",
        "--single-transaction",
        "--no-owner",
        "--no-privileges",
        "--dbname",
        target,
      );
    else
      await run(
        "pg_dump",
        "--no-password",
        "--format=custom",
        "--no-owner",
        "--no-privileges",
        ...(c.schema ? ["--schema=" + c.schema] : []),
      );
  } else if (driver === "mysql") {
    env.MYSQL_PWD = c.password;
    const args = [
      "--no-defaults",
      "--protocol=TCP",
      "--host=" + c.host,
      "--port=" + c.port,
      "--user=" + c.user,
      ...(c.params?.get("ssl") === "true" ? ["--ssl-mode=VERIFY_IDENTITY"] : []),
    ];
    if (target) await run("mysql", ...args, "--binary-mode", target);
    else
      await run(
        "mysqldump",
        ...args,
        "--single-transaction",
        "--skip-add-drop-table",
        "--no-tablespaces",
        "--set-gtid-purged=OFF",
        "--hex-blob",
        c.database,
      );
  } else {
    const configFile = path.join(stateDir, randomUUID() + ".yaml");
    const url = new URL(c.uri);
    if (target) {
      if (![...url.searchParams.keys()].some((k) => k.toLowerCase() === "authsource") && url.username)
        url.searchParams.set("authSource", url.pathname.slice(1));
      url.pathname = "/";
    }
    fs.writeFileSync(configFile, "uri: " + JSON.stringify(url.href) + "\n", { mode: 0o600, flag: "wx" });
    try {
      if (target)
        await run(
          "mongorestore",
          "--config=" + configFile,
          "--archive",
          "--stopOnError",
          ...(c.singleDatabase ? ["--nsInclude=" + (c.sourceDatabase || c.database) + ".*"] : []),
          "--nsFrom=" + (c.sourceDatabase || c.database) + ".*",
          "--nsTo=" + target + ".*",
        );
      else await run("mongodump", "--config=" + configFile, "--archive");
    } finally {
      fs.unlinkSync(configFile);
    }
  }
}
// A recovery point follows the logical database, not a particular password,
// setting revision or code revision. A missing SQLite source remains recoverable.
function recoveryScope({ root, runtime, driver, profile, deployment, binding, config, environment }) {
  const location =
    driver === "sqlite"
      ? config.file
      : [
          config.host.toLowerCase(),
          config.port,
          config.database,
          driver === "mongodb" && new URL(config.uri).protocol,
          config.params?.get("replicaSet"),
        ];
  return digest([
    "recovery-v1",
    root,
    runtime,
    driver,
    profile,
    location,
    deployment?.id,
    deployment?.service,
    deployment?.schema,
    deployment?.tenant,
    deployment?.purpose,
    binding?.tenant,
    binding?.issuer,
    binding?.audience,
    binding?.profile,
    environment?.TENANT_ID,
  ]);
}
function sourceFile(config) {
  const stat = fs.lstatSync(config.file, { bigint: true });
  if (!stat.isFile()) fail("Choose an existing SQLite database.");
  return digest([fs.realpathSync(config.file), String(stat.dev), String(stat.ino)]);
}
function requireUnusedFile(target) {
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    try {
      fs.lstatSync(target + suffix);
    } catch (e) {
      if (e.code === "ENOENT") continue;
      throw e;
    }
    fail("The recovery destination already exists. Review a new copy.");
  }
}
function newDatabaseName(source, name) {
  return typeof name === "string" && safeName.test(name) &&
    !["admin", "config", "local", "mysql", "template0", "template1", "sys",
      "information_schema", "performance_schema", source.toLowerCase()].includes(name.toLowerCase());
}
async function checkDestination(driver, db, name) {
  // A login that can take a snapshot need not be able to create a copy.
  // Check again at confirmation, before recording a running attempt. An
  // isolated recovery uses its own pre-provisioned destination instead.
  if (driver === "postgres") {
    const { rows: [role] } = await db.query(
      "SELECT (rolcreatedb OR rolsuper) AS allowed, " +
      "pg_catalog.pg_is_in_recovery() OR pg_catalog.current_setting('transaction_read_only') = 'on' AS readonly " +
      "FROM pg_catalog.pg_roles WHERE rolname = current_user",
    );
    if (!role?.allowed || role.readonly)
      fail("This connection lacks permission to create a PostgreSQL database on this server. The original database is unchanged.");
  }
  const occupied =
    driver === "postgres"
      ? (await db.query("SELECT 1 FROM pg_catalog.pg_database WHERE lower(datname) = lower($1)", [name])).rowCount
      : driver === "mysql"
        ? (
            await db.query("SELECT 1 FROM information_schema.schemata WHERE lower(schema_name) = lower(?)", [
              name,
            ])
          )[0].length
        : (await db.admin().listDatabases({ nameOnly: true })).databases.some(
            (d) => d.name.toLowerCase() === name.toLowerCase(),
          );
  if (occupied) fail("The target already exists. Choose a new database name.");
}
function checkSQLite(file) {
  const db = new (require("node:sqlite").DatabaseSync)(file, { readOnly: true });
  try {
    if (db.prepare("PRAGMA integrity_check").get().integrity_check !== "ok")
      fail("SQLite integrity check failed.");
  } finally {
    db.close();
  }
}
// Derive the saved connection exclusively from the approved database and
// destination. Never accept a new connection string for a copy check.
function recoveryURI(driver, runtime, c, target) {
  if (driver === "sqlite") return target;
  if (driver === "mysql" && runtime === "go")
    return c.uri.replace(/\/[\w-]+(?=\?parseTime=true$|$)/, "/" + target);
  const u = new URL(c.uri);
  u.pathname = "/" + target;
  return u.href;
}
module.exports = function database({ root, stateDir, settings, read, env, busy, cli, deployment, comparison }) {
  const journal = path.join(stateDir, "backups.json");
  const scheduled = require("./operation-backups");
  const manual = () => readJSON(journal, []);
  const history = () =>
    [...manual(), ...scheduled.history(stateDir)].sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
  const file = (id) => path.join(stateDir, id + ".snapshot");
  const record = (entry) => writeJSON(journal, [entry, ...manual().filter((r) => r.id !== entry.id)]);
  const active = () => settings.config().active;
  const proof = (id) => path.join(stateDir, id + ".completed");
  // A crash after verification but before replacing the index can leave the
  // original reservation. Only publish a completed receipt for that exact job.
  async function reconcile(original, scope) {
    if (
      !["backup", "restore"].includes(original.operation) ||
      original.scope !== scope ||
      !fs.existsSync(proof(original.id))
    )
      return;
    return scheduled.exclusive(stateDir, async () => {
      const saved = manual().find((r) => r.id === original.id);
      if (saved?.status === "complete") return saved;
      const published = readJSON(proof(original.id), null);
      const job = published?.job;
      if (
        !saved ||
        saved.status !== "running" ||
        digest(saved) !== published?.reservation ||
        job?.id !== saved.id ||
        job.operation !== saved.operation ||
        job.scope !== scope ||
        job.status !== "complete" ||
        !/^[a-f0-9]{64}$/.test(job.sha256)
      )
        fail("The recovery receipt changed. Inspect the original attempt.");
      const expected = { ...saved, status: "complete" };
      if (job.operation === "backup") Object.assign(expected, { bytes: job.bytes, sha256: job.sha256 });
      if (job.operation === "restore" && job.isolated && job.driver === "sqlite")
        expected.localFile = job.id + ".db";
      if (digest(expected) !== digest(job))
        fail("The recovery receipt changed. Inspect the original attempt.");
      if (job.operation === "backup") {
        if (job.bytes !== fs.lstatSync(file(job.id)).size || job.sha256 !== (await checksum(file(job.id))))
          fail("The recovered backup checksum changed.");
      } else {
        if (
          !job.isolated &&
          !settings.config().profiles.some((p) => p.id === job.id && digest(p) === published.profile)
        )
          fail("Restore the original recovery connection before checking status.");
        if (job.driver === "sqlite" && job.sha256 !== (await checksum(path.join(stateDir, job.id + ".db"))))
          fail("The restored copy changed. Inspect the original destination.");
      }
      record(job);
      fs.rmSync(proof(job.id), { force: true });
      return job;
    });
  }
  let pending, running, reviewedRecovery;
  const evidence = require("./connection-evidence")({ settings, read });
  async function handle(body) {
    const { action, moduleName, page, revision, confirmed, id, name, uri, operation, backup, target, changeId } = body;
    const inspection = action === "inspect" || action === "catalog";
    const { design, revision: source } = read(inspection ? {recordAccess:true, inspectionAccess:true} : undefined);
    const { runtime } = design;
    const driver = runtime === "go" ? design.database : design.nodeDatabase;
    const current = settings.snapshot();
    const config = settings.config();
    const environment = env();
    const dbURL =
      environment[driver === "mongodb" && runtime === "node" ? "MONGO_URI" : "DATABASE_URL"] ||
      (driver === "sqlite" ? "app.db" : "");
    const catalog = process.env.KIMEPOP_INSPECT_POSTGRES === "1" && !!design.name && driver === "postgres" &&
      !current.binding && !deployment && !design.enterprise;
    const canCheckReferences = catalog && !environment.TENANT_ID && !environment.KIMEPOP_TENANT_MODE &&
      !environment.SERVICE_PURPOSE && !config.oidcAccess;
    function targetContext(profile = config.active, value = dbURL, validateInput = false) {
      const context = { source, active: profile, revision: current.revision };
      try {
        context.config = details(driver, value, root, runtime);
      } catch (error) {
        // Incomplete environment profiles may still prepare offline revisions.
        // A manually entered connection needs its specific, safe correction.
        // Never forward native parser errors that can include credentials.
        if (validateInput && error instanceof UserError) throw error;
      }
      return context;
    }
    const scopeOf = (c) =>
      recoveryScope({
        root,
        runtime,
        driver,
        profile: config.active,
        deployment,
        binding: current.binding,
        config: c,
        environment: env(),
      });
    const matches = (r, scope) =>
      r.operation === "backup" &&
      r.status === "complete" &&
      r.driver === driver &&
      r.profile === config.active &&
      !!scope &&
      (r.scope ? r.scope === scope : r.revision === current.revision);
    const scoped = deployment || current.binding || design.enterprise || environment.TENANT_ID ||
      environment.KIMEPOP_TENANT_MODE || environment.SERVICE_PURPOSE || current.oidcAccess;
    let scope, origin;
    if (action === "read" || action === "status" || action === "verify-copy") {
      try {
        origin = details(driver, dbURL, root, runtime);
        scope = scopeOf(origin);
      } catch {
        /* Unconfigured projects can still inspect history. */
      }
    }
    function restoredProfile(job) {
      if (
        !scope || scoped || !design.name || !job || job.operation !== "restore" ||
        job.status !== "complete" || job.isolated || job.scope !== scope ||
        job.driver !== driver || job.database !== origin.database || job.profile !== config.active ||
        typeof job.id !== "string" || job.id === config.active || !idPattern.test(job.id) ||
        typeof job.target !== "string" || !safeName.test(job.target) ||
        job.target.toLowerCase() === origin.database.toLowerCase()
      ) return;
      const target = driver === "sqlite" ? path.join(stateDir, job.id + ".db") : job.target;
      const profile = config.profiles.find((entry) => entry.id === job.id && entry.driver === driver);
      if (profile?.uri === recoveryURI(driver, runtime, origin, target)) return profile;
    }
    if (action === "migration-history") return { entries: require("./migration-history")(stateDir).list() };
    if (action === "read")
      return {
        ...current,
        driver,
        runtime,
        connection: { ...evidence.snapshot(targetContext()), ...comparison?.(source, current.revision) },
        ...(require("./database-care").supported(design) && !scoped && {canMaintain:true}),
        canReviewReceipts: require("./migrations").supportsReceipts(design) ? !scoped : undefined,
        canCompareVersions: driver === "postgres"
          ? !!design.name && !current.binding && !deployment && !design.enterprise
          : ["sqlite","mysql","mongodb"].includes(driver) && !scoped &&
            require("./storage-comparison").eligible(design, environment),
        canCheckReferences,
        catalog,
        inspectable: catalog,
        interrupted: scheduled.interrupted(stateDir),
        history: history().map((r) => ({
          ...r,
          restorable: matches(r, scope),
          ...(r.operation === "restore" && { verifiable: !!restoredProfile(r) }),
          status: r.status === "running" && r.id !== running ? "unconfirmed" : r.status,
        })),
      };
    if (action === "status") {
      if (typeof id !== "string" || !idPattern.test(id)) fail("Choose one database attempt.");
      const rec = history().find((r) => r.id === id);
      if (!rec) fail("No matching attempt. Check the saved state before retrying.");
      if (rec.status !== "running" || running === id) return rec;
      return (
        (await reconcile(rec, scope)) || {
          ...rec,
          status: "unconfirmed",
          message:
            "No completion receipt. Inspect the database and private files before taking another action.",
        }
      );
    }
    if (current.revision !== revision) fail("The connection or settings changed. Reload before continuing.");
    if (action === "verify-copy") {
      if (body.source !== source || typeof id !== "string" || !idPattern.test(id) ||
          Object.keys(body).some((key) => !["action", "source", "id", "revision"].includes(key)))
        fail("The copy or project changed. Reload and select one restored copy.");
      const job = manual().find((entry) => entry.id === id);
      const profile = restoredProfile(job);
      if (!profile) fail("Copy check unavailable. Select the original connection and a saved restored copy.");
      const c = details(driver, profile.uri, root, runtime);
      const captured = history().find((entry) =>
        entry.id === job.backup && entry.sha256 === job.sha256 && matches(entry, scope));
      const result = await require("./restore-versions").checkCopy({
        root, design, driver, job, saved: captured?.source, current: source, target: c,
        open: (fn) => connect(driver, c, environment, fn),
      });
      if (settings.snapshot().revision !== revision || read().revision !== source ||
          !manual().some((entry) => entry.id === id && digest(entry) === digest(job)))
        fail("The project or connection changed while checking the copy. Reload and check again.");
      return { id, target: job.target, ...result };
    }
    if (
      current.binding &&
      (!["test", "prepare", "commit"].includes(action) ||
        (action === "test" && id !== undefined && id !== current.binding.profile) ||
        (action === "prepare" && operation === "initialize" && deployment?.status === "complete"))
    )
      fail(
        "This deployment is bound to its own database. Restore a separate copy without changing the active connection.",
      );
    const restore =
      (action === "prepare" && operation === "restore") ||
      (action === "commit" && pending?.operation === "restore");
    if (deployment && !restore) await require("./tenant-storage").verify(deployment, env(), stateDir);
    if (inspection) {
      const context = targetContext();
      if (!catalog) {
        if (action === "catalog") evidence.check(context, body.proof);
        fail("Read-only inspection is not enabled for this project.");
      }
      const postgres = require("./postgres-catalog");
      return postgres.audit(stateDir, context, body, async () => {
        evidence.check(context, body.proof);
        if (body.source !== source) fail("Source changed. Reload the project before inspecting.");
        if (action === "catalog" && ["references","reference-check"].includes(body.operation) && !canCheckReferences)
          fail("Reference checks are unavailable for this tenant or service scope.");
        if (action === "catalog") postgres.validate(body, design);
        else if (Object.keys(body).some((key) =>
          !["action", "source", "proof", "moduleName", "page", "revision"].includes(key)))
          fail("Select one module and page from the current project.");
        const result = await connect(driver, context.config, env(), (db) => action === "catalog"
          ? postgres.inspect(db, design, body)
          : postgres.page(db, design, moduleName, page));
        evidence.current(context);
        evidence.check(context, body.proof);
        return result;
      });
    }
    if (action === "test") {
      if (id !== undefined && id !== "" && !config.profiles.some((p) => p.id === id && p.driver === driver))
        fail("Choose a connection saved for this database.");
      const candidate =
        id === undefined
          ? dbURL
          : id
            ? config.profiles.find((p) => p.id === id)?.uri
            : settings.base()[driver === "mongodb" && runtime === "node" ? "MONGO_URI" : "DATABASE_URL"] ||
              (driver === "sqlite" ? "app.db" : "");
      const context = targetContext(id, candidate);
      const connection = await evidence.test(context, context.active === config.active, () =>
        connect(driver, context.config, env(), (db) =>
          driver === "postgres" ? require("./postgres-catalog").privileges(db, runtime) : {}),
      );
      return { database: connection.database, driver, connection };
    }
    if (busy() || running) fail("Stop active services and jobs before making this change.");
    async function requireEmpty(c) {
      if (driver === "sqlite" && !fs.existsSync(c.file)) {
        if (fs.realpathSync(path.dirname(c.file)) !== fs.realpathSync(root))
          fail("Choose the project database file.");
      } else
        await connect(driver, c, env(), async (db) => {
          const occupied =
            driver === "sqlite"
              ? db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='table'").get().n
              : driver === "mongodb"
                ? (await db.listCollections().toArray()).length
                : driver === "mysql"
                  ? (await db.query("SHOW TABLES"))[0].length
                  : (await db.query("SELECT tablename FROM pg_tables WHERE schemaname=current_schema()"))
                      .rowCount;
          if (occupied) fail("Initialize an empty database only. Use Schema migration for existing records.");
        });
      if (design.enterprise) fail("Use the tenant provisioning workflow for enterprise databases.");
    }
    if (action === "prepare") {
      pending = null;
      reviewedRecovery = undefined;
      if (!["backup", "restore", "initialize"].includes(operation)) fail("Choose a database action.");
      const c = details(driver, dbURL, root, runtime);
      const review = {
        operation,
        driver,
        database: c.database,
        id: randomUUID(),
        source,
        revision,
        profile: active(),
      };
      if (operation !== "initialize") review.scope = scopeOf(c);
      if (operation === "backup" && driver === "sqlite") review.fileIdentity = sourceFile(c);
      if (operation === "initialize") {
        await requireEmpty(c);
      } else if (operation === "restore") {
        if (
          !newDatabaseName(c.database, target) ||
          history().some(
            (r) =>
              r.operation === "restore" &&
              r.scope === review.scope &&
              r.target?.toLowerCase() === target.toLowerCase() &&
              (r.status !== "complete" || r.isolated),
          ) ||
          config.profiles.some((p) => p.name.toLowerCase() === target.toLowerCase())
        )
          fail("Give the restored copy a new, unused database name.");
        const saved = history().find(
          (r) =>
            r.id === backup &&
            r.operation === "backup" &&
            r.status === "complete" &&
            r.driver === driver &&
            r.profile === active() &&
            r.database === c.database,
        );
        if (!saved || !matches(saved, review.scope))
          fail("Select the original database source and profile for this backup.");
        if (
          typeof backup !== "string" ||
          !idPattern.test(backup) ||
          saved.sha256 !== (await checksum(file(backup)))
        )
          fail("The backup is unavailable or its checksum changed.");
        if (deployment) {
          if (driver !== "sqlite") {
            await require("./tenant-storage").recovery(deployment, env(), target, uri);
            reviewedRecovery = digest([review.id, uri]);
          }
          review.isolated = true;
        } else if (driver !== "sqlite") {
          await connect(driver, c, env(), (db) => checkDestination(driver, db, target));
        }
        if (driver === "sqlite") requireUnusedFile(path.join(stateDir, review.id + ".db"));
        review.captured = saved.time;
        review.versionCheck = require("./restore-versions")({
          root, file: file(backup), design, driver, saved: saved.source, current: source,
          scoped,
        });
        Object.assign(review, { backup, target, sha256: saved.sha256, bytes: saved.bytes });
      } else await connect(driver, c, env(), () => {});
      pending = review;
      return review;
    }
    if (confirmed !== true) fail("Review and confirm the change.");
    if (action === "connect" || action === "rename") {
      const rename = action === "rename";
      const profile = rename && config.profiles.find((p) => p.id === id && p.driver === driver);
      if (rename && (!profile || uri !== undefined)) fail("Choose a saved profile and change only its name.");
      if (
        typeof name !== "string" ||
        name !== name.trim() ||
        name.toLowerCase() === "project environment" ||
        !/^[a-zA-Z0-9][a-zA-Z0-9 _-]{0,47}$/.test(name) ||
        config.profiles.some((p) => p !== profile && p.name.toLowerCase() === name.toLowerCase())
      )
        fail(
          "Choose a unique connection name of up to 48 letters, digits, spaces, underscores or hyphens. Project environment is reserved.",
        );
      if (rename) {
        if (profile.name === name) fail("Enter a different connection name.");
        profile.name = name;
        return settings.save(revision, config, changeId);
      }
      if (typeof uri !== "string" || !uri) fail("Enter a valid connection for this project.");
      if (driver === "sqlite" && path.isAbsolute(uri))
        fail("Choose a database filename inside this project.");
      const context = targetContext("", uri, true);
      const c = context.config;
      if (!c) fail("Check the connection format, host and database before saving.");
      await evidence.test(context, false, () => connect(driver, c, env(), () => ({})));
      config.active = randomUUID();
      config.profiles.push({ name, id: config.active, driver, uri });
      return { ...settings.save(revision, config, changeId), database: c.database };
    }
    if (action === "activate" || action === "remove") {
      const profile = config.profiles.find((p) => p.id === id && p.driver === driver);
      if (!profile && !(action === "activate" && id === "")) fail("Choose a saved connection.");
      if (action === "activate") config.active = id;
      else {
        if (id === active()) fail("Choose another connection before removing the active profile.");
        config.profiles = config.profiles.filter((p) => p.id !== id);
      }
      return settings.save(revision, config, changeId);
    }
    if (
      action !== "commit" ||
      !id ||
      pending?.id !== id ||
      pending.source !== source ||
      pending.revision !== revision
    )
      fail("Review a fresh database operation.");
    const job = { ...pending, status: "running", time: new Date().toISOString() };
    const approved = reviewedRecovery;
    pending = null;
    reviewedRecovery = undefined;
    const c = details(driver, dbURL, root, runtime);
    if (
      job.operation !== "initialize" &&
      (job.scope !== scopeOf(c) || (job.fileIdentity && job.fileIdentity !== sourceFile(c)))
    )
      fail("The database source changed. Review the selected profile again.");
    if (job.operation === "backup") requireUnusedFile(file(id));
    if (job.operation === "restore") {
      const saved = history().find((r) => r.id === job.backup && matches(r, job.scope));
      if (!saved || saved.sha256 !== job.sha256 || job.sha256 !== (await checksum(file(job.backup))))
        fail("The snapshot checksum changed.");
      if (driver === "sqlite") requireUnusedFile(path.join(stateDir, id + ".db"));
      else if (!job.isolated)
        await connect(driver, c, env(), (db) => checkDestination(driver, db, job.target));
    }
    if (job.operation === "initialize") await requireEmpty(c);
    let copy;
    if (job.isolated && driver !== "sqlite") {
      if (approved !== digest([job.id, uri])) fail("Review the recovery database again.");
      copy = await require("./tenant-storage").recovery(deployment, env(), job.target, uri);
      copy.sourceDatabase = c.database;
    }
    const reservation = digest(job);
    running = id;
    try {
      record(job);
      if (job.operation === "backup") {
        if (deployment?.schema) c.schema = deployment.schema;
        const temp = fs.mkdtempSync(path.join(stateDir, "capture-"));
        const staged = path.join(temp, "snapshot");
        try {
          await snapshot(driver, c, staged, null, temp);
          fs.chmodSync(staged, 0o600);
          job.bytes = fs.lstatSync(staged).size;
          if (!job.bytes) fail("Empty snapshot.");
          if (driver === "sqlite") {
            checkSQLite(staged);
            if (sourceFile(c) !== job.fileIdentity)
              fail("The SQLite source changed during capture. Inspect this attempt.");
          }
          job.sha256 = await checksum(staged);
          if (settings.snapshot().revision !== revision) fail("The connection changed during capture.");
          if (deployment) await require("./tenant-storage").verify(deployment, env(), stateDir);
          fs.linkSync(staged, file(id));
        } finally {
          fs.rmSync(temp, { recursive: true, force: true });
        }
      } else if (job.operation === "restore") {
        const dbName = job.target;
        const destination = driver === "sqlite" ? path.join(stateDir, id + ".db") : dbName;
        if (job.isolated) {
          await snapshot(driver, copy || c, file(job.backup), destination, stateDir);
          if (copy) await require("./tenant-storage").recovery(deployment, env(), job.target, uri, false);
          else job.localFile = path.basename(destination);
        } else {
          if (driver !== "sqlite")
            await connect(driver, c, env(), async (db) => {
              if (driver === "postgres") await db.query('CREATE DATABASE "' + dbName + '"');
              if (driver === "mysql") await db.query("CREATE DATABASE `" + dbName + "`");
              if (
                driver === "mongodb" &&
                (await db.admin().listDatabases({ nameOnly: true })).databases.some(
                  (d) => d.name.toLowerCase() === dbName.toLowerCase(),
                )
              )
                fail("Target already exists.");
            });
          await snapshot(driver, c, file(job.backup), destination, stateDir);
          const next = recoveryURI(driver, runtime, c, destination);
          await connect(driver, details(driver, next, root, runtime), env(), () => {});
          config.profiles.push({ id, name: dbName, driver, uri: next });
          settings.save(revision, config);
        }
      } else {
        const options = { cwd: root, env: env() };
        // Store the first generated contract alongside a new database. Never
        // create a second baseline when initializing from a versioned project.
        const tracked =
          design.modules.length || (runtime === "go" && ["postgres", "sqlite"].includes(driver));
        const migrate = (...args) => tool(cli[0], [...cli.slice(1), "migrate", ...args], options);
        if (tracked) {
          const dir = path.join(root, "migrations", runtime === "go" ? "" : "kimepop");
          if (!fs.existsSync(dir) || !fs.readdirSync(dir).some((file) => file.endsWith(".json")))
            await migrate("create", "baseline");
          for (const task of ["apply", "verify"]) await migrate(task);
        } else if (runtime === "go") {
          await migrate("apply");
        }
        if (runtime === "node" && driver === "mongodb") {
          await tool(
            process.execPath,
            [
              "-e",
              `(async()=>{const db=require('./src/db'); await db.connectDatabase(); require('./src/app').createApp(); await Promise.all(Object.values(db.mongoose.models).map(m=>m.init())); await db.mongoose.disconnect()})().catch(()=>process.exit(1))`,
            ],
            options,
          );
        } else if (runtime === "node" && !tracked)
          await tool(process.execPath, ["src/db.js", "migrate"], options);
      }
      job.status = "complete";
      if (job.operation === "initialize") {
        // A baseline can change the service source. Tie the subsequent
        // refresh to this receipt, even when the commit reply was lost.
        try {
          job.initializedSource = read().revision;
        } catch {
          // The database is ready. The user must reopen an unreadable checkout.
        }
      }
    } catch (e) {
      job.status = "unconfirmed";
      job.message =
        e instanceof UserError
          ? e.message
          : "Check the database and privileges. A partially restored target must be inspected before retrying.";
    } finally {
      running = null;
    }
    if (job.operation !== "initialize" && job.status === "complete") {
      // Keep the independently flushed proof until the main journal commits.
      const profile = config.profiles.find((p) => p.id === id);
      try {
        writeJSON(proof(id), { reservation, job, profile: profile && digest(profile) });
        record(job);
        fs.rmSync(proof(id), { force: true });
      } catch {
        return {
          ...job,
          status: "unconfirmed",
          message: "Could not confirm the local receipt. Check status before continuing.",
        };
      }
    } else {
      try {
        record(job);
      } catch {
        return {
          ...job,
          status: "unconfirmed",
          message: "Could not confirm the local receipt. Inspect the saved files.",
        };
      }
    }
    return job;
  }
  return {
    async handle(data) {
      try {
        if (data.action === "commit") return await scheduled.exclusive(stateDir, () => handle(data));
        return await handle(data);
      } catch (e) {
        if (e instanceof UserError) throw e;
        fail("Database unavailable. Check the connection, driver, credentials and permissions.");
      }
    },
  };
};

// A restore can replace a file without changing the effective settings.
// Keep this identity private. An ordinary write to the same file is still
// covered by the CLI's schema checks and reviewed-data fingerprint.
function localDatabaseKey(root, design, environment) {
  if ((design.runtime === "go" ? design.database : design.nodeDatabase) !== "sqlite") return;
  try {
    const config = details("sqlite", environment().DATABASE_URL || "app.db", root);
    const key = require("./connection-evidence").fileKey(config);
    if (key) return digest(key);
  } catch {
    // Do not disclose a database path or a configuration error.
  }
  fail("Cannot identify this database. Check the SQLite file and review again.");
}
Object.assign(module.exports, {
  details, connect, snapshot, checksum, recoveryScope, localDatabaseKey,
  newDatabaseName, checkDestination, recoveryURI,
});
