// Project-host only. The detached verification worker never opens a database.
// A separate index keeps rotating snapshots out of migration recovery pointers.
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { digest, readJSON, writeJSON } = require("./settings");
const { UserError } = require("../utils/project");
const invalid = (message) => {
  throw new UserError(message);
};
const index = (dir) => path.join(dir, "scheduled-backups.json");
const history = (dir) => readJSON(index(dir), []);
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

// Also taken for ordinary commits, so rotation cannot remove a snapshot
// while a separate console is restoring it. A crash leaves the lock for inspection.
async function exclusive(dir, action) {
  const lock = path.join(dir, "database-operation.lock");
  const id = randomUUID();
  const staged = lock + "." + id;
  try {
    fs.writeFileSync(staged, JSON.stringify({ id, pid: process.pid, started: Date.now() }), {
      flag: "wx",
      mode: 0o600,
      flush: true,
    });
    fs.linkSync(staged, lock);
  } catch {
    invalid(
      "Database operation locked. Check running jobs and the private database-operation.lock before continuing.",
    );
  } finally {
    fs.rmSync(staged, { force: true });
  }
  try {
    return await action();
  } finally {
    if (readJSON(lock, null)?.id === id) fs.unlinkSync(lock);
  }
}

function interrupted(dir) {
  const lock = readJSON(path.join(dir, "database-operation.lock"), null);
  if (!lock || !uuid.test(lock.id) || !Number.isSafeInteger(lock.pid) || lock.pid < 1) return null;
  try {
    process.kill(lock.pid, 0);
  } catch (error) {
    if (error.code === "ESRCH") return { id: lock.id, started: lock.started };
  }
  return null;
}
function recover(dir, id) {
  const lock = path.join(dir, "database-operation.lock");
  if (!uuid.test(id) || interrupted(dir)?.id !== id)
    invalid("The database lock changed. Refresh before continuing.");
  const marker = lock + "-" + id;
  fs.linkSync(lock, marker);
  try {
    if (interrupted(dir)?.id !== id || fs.lstatSync(lock).ino !== fs.lstatSync(marker).ino)
      invalid("The database job changed.");
    fs.unlinkSync(lock);
  } finally {
    fs.unlinkSync(marker);
  }
}
async function reconcile(dir, run) {
  return exclusive(dir, async () => {
    const stored = history(dir).find((b) => b.run === run.id && b.schedule === run.schedule);
    if (!stored)
      return {
        status: "Failed",
        message: "No registered snapshot for this run. Inspect any temporary backup files before resuming.",
      };
    if (
      !uuid.test(stored.id) ||
      stored.sha256 !== (await require("./database").checksum(path.join(dir, stored.id + ".snapshot")))
    )
      invalid("The snapshot changed. Check private storage before resuming.");
    return {
      status: "Passed",
      backup: stored.id,
      message: "Verified the saved snapshot. Review retention before resuming the schedule.",
    };
  });
}
function source(ctx) {
  const { design, revision } = ctx.read(),
    settings = ctx.settings.snapshot(),
    env = ctx.env();
  const driver = design.runtime === "go" ? design.database : design.nodeDatabase;
  const profile = settings.profiles.find((p) => p.id === settings.active && p.driver === driver);
  if (
    !["sqlite", "mongodb", "postgres", "mysql"].includes(driver) ||
    ((driver !== "sqlite" || settings.active) && !profile)
  )
    invalid("Select an active saved connection for this database before scheduling backups.");
  const uri = env[driver === "mongodb" && design.runtime === "node" ? "MONGO_URI" : "DATABASE_URL"];
  const c = require("./database").details(driver, uri, ctx.root, design.runtime);
  let identity;
  if (driver === "sqlite") {
    const expected = ctx.deployment ? ctx.stateDir : ctx.root;
    if (!fs.lstatSync(c.file).isFile() || fs.realpathSync(path.dirname(c.file)) !== fs.realpathSync(expected))
      invalid("Use a SQLite database in this project or its isolated tenant directory.");
    const file = fs.statSync(c.file, { bigint: true });
    identity = [String(file.dev), String(file.ino)];
  }
  if (ctx.deployment?.schema) c.schema = ctx.deployment.schema;
  const binding = digest([
    revision,
    settings.revision,
    driver,
    settings.active,
    c.uri,
    identity,
    ctx.deployment?.id,
    ctx.deployment?.tenant,
    c.schema,
    ctx.deployment?.service,
  ]);
  return {
    config: c,
    revision: settings.revision,
    profile: settings.active,
    public: {
      binding,
      driver,
      database: c.database,
      connection: profile?.name || "Project database",
      ...(ctx.deployment ? { tenant: ctx.deployment.tenant } : {}),
    },
  };
}
function target(ctx) {
  try {
    return source(ctx).public;
  } catch (e) {
    if (e instanceof UserError) throw e;
    invalid("Check the active project database before scheduling a backup.");
  }
}
function plan(ctx, d) {
  const approved = target(ctx);
  if (
    d.confirmed !== true ||
    d.binding !== approved.binding ||
    typeof d.destination !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9 _-]{0,39}$/.test(d.destination) ||
    d.destination.trim() !== d.destination ||
    !Number.isInteger(d.keep) ||
    d.keep < 2 ||
    d.keep > 20
  )
    invalid("Review the active connection and choose a destination name and 2–20 snapshots.");
  return { ...approved, destination: d.destination, keep: d.keep };
}
function check(ctx, schedule) {
  if (schedule.backup?.binding !== target(ctx).binding)
    invalid("The database, settings or project changed. Create a new backup schedule for this source.");
}
async function capture(ctx, schedule, run) {
  const { snapshot, checksum } = require("./database");
  const { stateDir: dir } = ctx,
    approved = schedule.backup;
  return exclusive(dir, async () => {
    check(ctx, schedule);
    const { config, profile, revision } = source(ctx);
    const entries = history(dir),
      existing = entries.filter((b) => b.schedule === schedule.id);
    if (run.occurrence && existing.some((b) => b.occurrence === run.occurrence))
      invalid("This interval already has a snapshot. Check backup history.");
    const expired = existing.length === approved.keep ? existing.at(-1) : null;
    if (existing.length > approved.keep || (entries.length >= 200 && !expired))
      invalid("The scheduled snapshot store is full. Review its retained copies.");
    const manual = readJSON(path.join(dir, "backups.json"), []);
    const filename = (id) => path.join(dir, id + ".snapshot");
    if (expired) {
      if (
        !uuid.test(expired.id) ||
        expired.binding !== approved.binding ||
        expired.destination !== approved.destination ||
        manual.some((m) => m.id === expired.id) ||
        entries.filter((b) => b.id === expired.id).length !== 1 ||
        (await checksum(filename(expired.id))) !== expired.sha256
      )
        invalid("The oldest snapshot changed. Check retained backups before continuing.");
    }
    const id = randomUUID(),
      file = filename(id);
    const temp = fs.mkdtempSync(path.join(dir, "capture-"));
    const staging = path.join(temp, "snapshot");
    try {
      await snapshot(approved.driver, config, staging, null, temp);
      const stat = fs.lstatSync(staging);
      if (!stat.isFile() || !stat.size) invalid("No backup data received. Check the database tools.");
      fs.chmodSync(staging, 0o600);
      if (approved.driver === "sqlite") {
        const db = new (require("node:sqlite").DatabaseSync)(staging, { readOnly: true });
        try {
          if (db.prepare("PRAGMA integrity_check").get().integrity_check !== "ok")
            invalid("SQLite integrity check failed.");
        } finally {
          db.close();
        }
      }
      const sha256 = await checksum(staging);
      check(ctx, schedule);
      if (ctx.deployment) await require("./tenant-storage").verify(ctx.deployment, ctx.env(), dir);
      fs.linkSync(staging, file);
      const entry = {
        id,
        profile,
        scope: require("./database").recoveryScope({
          root: ctx.root,
          runtime: ctx.read().design.runtime,
          driver: approved.driver,
          profile,
          deployment: ctx.deployment,
          binding: ctx.settings.snapshot().binding,
          config,
          environment: ctx.env(),
        }),
        revision,
        source: schedule.revision,
        driver: approved.driver,
        database: approved.database,
        operation: "backup",
        status: "complete",
        time: new Date().toISOString(),
        bytes: stat.size,
        sha256,
        run: run.id,
        schedule: schedule.id,
        occurrence: run.occurrence,
        binding: approved.binding,
        destination: approved.destination,
      };
      try {
        if ((await checksum(file)) !== sha256) invalid("Backup digest changed during storage.");
        if (expired && (await checksum(filename(expired.id))) !== expired.sha256)
          invalid("The oldest snapshot changed during backup. Review private storage before resuming.");
        check(ctx, schedule);
        writeJSON(index(dir), [entry, ...entries.filter((b) => b.id !== expired?.id)]);
      } catch (e) {
        fs.unlinkSync(file);
        throw e;
      }
      run.backup = id;
      run.message =
        approved.destination +
        " · " +
        entry.bytes.toLocaleString() +
        " bytes verified. Open Backups for recovery.";
      if (expired) {
        try {
          fs.unlinkSync(filename(expired.id));
        } catch {
          invalid(
            "New snapshot verified. Inspect private storage for an expired file " + expired.id + ".snapshot.",
          );
        }
      }
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });
}
module.exports = { target, plan, check, capture, history, exclusive, interrupted, recover, reconcile };
