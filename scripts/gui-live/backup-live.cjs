const { db, cfg, sql } = require("./env.cjs"),
  fs = require("fs"),
  path = require("path"),
  assert = require("node:assert/strict");
const { R } = process.env;
const runtime = process.argv[3] || "node";
assert.ok(["node", "go"].includes(runtime));
const history = process.env.KP_BACKUP_PROFILES === "history";
const paired = process.env.KP_BACKUP_PROFILES === "both" || history;
const isolated = process.env.KP_LIVE_FIXTURE === "1" && process.cwd() === __dirname &&
  /^kpguide[0-9a-f]{8}$/.test(cfg.tag);
if (paired && !isolated) throw Error("Use the isolated verification runner");
const currentCLI = runtime === "go" ? [process.env.KIMEPOP_GO] : [process.execPath, path.join(R, "bin/cli.js")];
let command = require("./backup-compilers.cjs")(runtime, currentCLI, process.env, isolated);
const driver = process.argv[2],
  suffix = Date.now().toString(36),
  name = "kpback" + suffix,
  target = "kprest" + suffix;
const dir = path.resolve(name);
fs.mkdirSync(dir, { mode: 0o700 });
const root = paired ? path.join(dir, "demo") : dir;
let stage = "setup";
let env;
function cli(...args) {
  const run = require("node:child_process").spawnSync(command[0], [...command.slice(1), ...args], {
    cwd: args[0] === "new" ? dir : root,
    env,
    stdio: "pipe",
    timeout: 90000,
  });
  assert.equal(run.status, 0, "Migration fixture CLI failed");
}
let revision = "a".repeat(64);
let service;
const ctx = {
  root,
  stateDir: dir,
  busy: () => false,
  read: () => service?.read() || { revision, design: { name: "demo", runtime, database: driver, nodeDatabase: driver } },
};
async function main() {
  stage = "setup";
  env = db(runtime, driver, name, true);
  Object.assign(process.env, env, { PATH: dir + ":" + process.env.PATH });
  if (paired) {
    stage = "generate";
    cli("new", "demo", "--db", driver);
    cli("m", "ticket", "-f", "title:string!");
    stage = "baseline";
    cli("migrate", "create", "tickets");
    cli("migrate", "apply");
    cli("migrate", "verify");
  }
  const hook = path.join(root, runtime === "go" ?
    "internal/modules/ticket/hooks.go" : "src/modules/ticket/use-cases/createTicket.js");
  let authored;
  if (history) {
    stage = "baseline-source";
    assert.ok(fs.statSync(hook).isFile());
    fs.appendFileSync(hook, "\n// Local policy retained across compiler editions.\n");
    authored = fs.readFileSync(hook);
    service = require(R + "/gui/project")(root, currentCLI);
    revision = service.read().revision;
    assert.match(revision, /^[a-f0-9]{64}$/);
  }
  stage = "profile-setup";
  const settings = require(R + "/gui/settings")(ctx);
  const store = require(R + "/gui/database")({ ...ctx, settings, env: settings.env });
  const send = (action, input = {}) =>
    store.handle({ action, revision: settings.snapshot().revision, confirmed: true, ...input });
  stage = "read";
  const initial = await send("read");
  assert.equal(initial.runtime, runtime, "Check the requested runtime profile");
  assert.equal(initial.driver, driver);
  stage = "native-tools";
  if (driver === "postgres") {
    for (const cmd of ["pg_dump", "pg_restore"])
      fs.writeFileSync(
        dir + "/" + cmd,
        `#!/bin/sh
exec docker exec -i -e PGPASSWORD -e PGUSER -e PGDATABASE ${cfg.tag}pg ${cmd} "$@"
`,
        { mode: 0o700 },
      );
  }
  if (driver === "mysql") {
    // Local native tools live inside the same test containers. Only replace the port mapping.
    for (const cmd of ["mysqldump", "mysql"])
      fs.writeFileSync(
        dir + "/" + cmd,
        `#!/bin/sh
set -eu
shift 4
exec docker exec -i -e MYSQL_PWD ${cfg.tag}my ${cmd} --no-defaults --protocol=TCP --host=127.0.0.1 --port=3306 "$@"
`,
        { mode: 0o700 },
      );
    sql("mysql", name, "GRANT ALL ON " + target + ".* TO 'kp'@'%';");
  }
  stage = "seed";
  if (driver !== "mongodb")
    sql(driver, name, "CREATE TABLE fixture(id integer primary key); INSERT INTO fixture VALUES(7)");
  else {
    const client = await require(R + "/node_modules/mongodb").MongoClient.connect(env.MONGO_URI);
    await client.db().collection("fixture").insertOne({ id: 7 });
    await client.close();
  }
  stage = "test-connection";
  const tested = await send("test");
  assert.equal(tested.database, name);
  console.log("Connection passed");
  stage = "backup";
  const prep = await send("prepare", { operation: "backup" });
  const backup = await send("commit", { id: prep.id });
  console.log("Backup", backup.status, backup.message || backup.bytes);
  assert.equal(backup.status, "complete");
  if (history) {
    // Select the current CLI for every subsequent command. Review and apply
    // the real framework upgrade before advancing the primary schema.
    stage = "review-upgrade";
    command = currentCLI;
    const prior = service.read();
    assert.equal(prior.revision, revision);
    const plan = await service.review(revision, prior.design, "upgrade");
    assert.ok(plan.files.length);
    assert.equal(service.read().revision, revision);
    stage = "apply-upgrade";
    const applied = await service.apply(plan.id);
    assert.notEqual(applied.revision, revision);
    assert.ok(applied.backup && fs.existsSync(path.join(root, applied.backup, "added.json")));
    revision = applied.revision;
    assert.ok(authored.equals(fs.readFileSync(hook)));
    stage = "verify-upgrade";
    cli("migrate", "verify");
    console.log("Prior source upgraded", runtime, driver, plan.files.length, "files · authored hook preserved");
  } else revision = "b".repeat(64);
  // Restore must keep a real post-backup edit on the primary.
  stage = "update-primary";
  if (driver !== "mongodb") sql(driver, name, "UPDATE fixture SET id=9 WHERE id=7");
  else {
    const client = await require(R + "/node_modules/mongodb").MongoClient.connect(env.MONGO_URI);
    try {
      await client
        .db()
        .collection("fixture")
        .updateOne({ id: 7 }, { $set: { id: 9 } });
    } finally {
      await client.close();
    }
  }
  stage = "restore";
  const check = await send("prepare", { operation: "restore", backup: backup.id, target });
  assert.deepEqual(check.versionCheck, { state: "unknown", source: "changed" });
  const copy = await send("commit", { id: check.id });
  console.log("Restore", copy.status, copy.message || "");
  assert.equal(copy.status, "complete");
  assert.deepEqual(copy.versionCheck, check.versionCheck);
  const current = await send("read");
  assert.equal(current.active, initial.active);
  assert.ok(current.profiles.some((p) => p.name === target && p.driver === driver));
  if (paired) {
    const verified = async (state, project) => {
      stage = "ledger-" + state;
      const before = await send("read");
      const result = await store.handle({
        action: "verify-copy",
        id: copy.id,
        source: revision,
        revision: before.revision,
      });
      stage += "-" + result.versionCheck.state;
      assert.deepEqual(result, {
        id: copy.id,
        target,
        bytes: "unavailable",
        versionCheck: { state, source: "changed", ...(project && { snapshot: 1, project }) },
      });
      const after = await send("read");
      assert.equal(after.active, initial.active);
      assert.equal(after.revision, before.revision);
      assert.deepEqual(after.history, before.history);
    };
    await verified("match", 1);
    stage = "advance";
    cli("m", "zone", "-f", "name:string!");
    cli("migrate", "create", "zones");
    cli("migrate", "apply");
    cli("migrate", "verify");
    if (history) {
      const advanced = service.read().revision;
      assert.notEqual(advanced, revision);
      revision = advanced;
      assert.ok(authored.equals(fs.readFileSync(hook)));
    } else revision = "c".repeat(64);
    await verified("behind", 2);
    // Restrict only the new private fixture. No counts or versions may be
    // inferred from a filtered or denied journal, even for a previous match.
    if (driver === "postgres") {
      const table = runtime === "go" ? "kp_migrations" : "kp_documents";
      sql(driver, target, "ALTER TABLE public." + table + " ENABLE ROW LEVEL SECURITY");
      await verified("denied");
    }
    if (driver === "mysql") {
      sql(driver, target, "REVOKE SELECT ON " + target + ".* FROM 'kp'@'%'");
      await verified("denied");
    }
  }
  stage = "values";
  if (driver !== "mongodb") {
    assert.equal(sql(driver, target, "SELECT id FROM fixture"), "7");
    assert.equal(sql(driver, name, "SELECT id FROM fixture"), "9");
  } else {
    const client = await require(R + "/node_modules/mongodb").MongoClient.connect(env.MONGO_URI);
    try {
      assert.equal((await client.db(target).collection("fixture").findOne({})).id, 7);
      assert.equal((await client.db(name).collection("fixture").findOne({})).id, 9);
    } finally {
      await client.close();
    }
  }
  console.log(
    "PASS restored exact fixture",
    runtime,
    driver,
    paired ? "copy matched 1 then behind 2" + (driver === "mongodb" ? "" : " and denied") : "",
  );
}
main().catch((e) => {
  console.error("Backup or restore failed", runtime, driver, e.name, stage);
  process.exitCode = 1;
});
