// Run only beside env.cjs in an isolated disposable directory.
const fs = require("node:fs"),
  path = require("node:path"),
  { randomUUID, randomBytes } = require("node:crypto");
const { test } = require("node:test"),
  assert = require("node:assert/strict"),
  { execFileSync } = require("node:child_process");
const { cfg, db, sql } = require("./env.cjs");
const { R } = process.env;
if (
  process.env.KP_LIVE_FIXTURE !== "1" ||
  process.cwd() !== __dirname ||
  !/^kpguide[0-9a-f]{8}$/.test(cfg.tag) ||
  cfg.mongoSecret
)
  throw Error("Use the disposable local runner.");
const dest = () => "kp" + randomBytes(8).toString("hex");
const bin = fs.mkdtempSync(path.join(__dirname, "commands-"));
for (const name of ["pg_dump", "pg_restore", "mysqldump", "mysql"]) {
  const cmd = name.startsWith("pg")
    ? "exec docker exec -i -e PGPASSWORD -e PGUSER -e PGDATABASE " + cfg.tag + "pg " + name + ' "$@"'
    : "shift 4\nexec docker exec -i -e MYSQL_PWD " +
      cfg.tag +
      "my " +
      name +
      ' --no-defaults --protocol=TCP --host=127.0.0.1 --port=3306 "$@"';
  fs.writeFileSync(path.join(bin, name), "#!/bin/sh\nset -eu\n" + cmd + "\n", { mode: 0o700 });
}
process.env.PATH = bin + path.delimiter + process.env.PATH;
process.env.MYSQL_SERVER_PUBLIC_KEY_FILE = path.join(__dirname, "mysql.pem");
const database = require(R + "/gui/database");
for (const runtime of ["go", "node"])
  for (const driver of ["postgres", "mysql", "mongodb"])
    test(
      runtime + " " + driver + " scheduled backup restores the expected record into a separate database",
      async (t) => {
        const root = fs.mkdtempSync(path.join(__dirname, "app-")),
          stateDir = fs.mkdtempSync(path.join(__dirname, "private-"));
        const cli = runtime === "go" ? [process.env.KIMEPOP_GO] : [process.execPath, R + "/bin/cli.js"];
        const run = (cwd, ...args) =>
          execFileSync(cli[0], [...cli.slice(1), ...args], { cwd, stdio: "pipe" });
        run(root, "new", "orders", "--db", driver);
        const cwd = path.join(root, "orders");
        run(cwd, "m", "ticket", "-f", "name:string!");
        const { read } = require(R + "/gui/project")(cwd, cli);
        const ctx = { root: cwd, stateDir, cli, read, busy: () => false };
        ctx.settings = require(R + "/gui/settings")(ctx);
        ctx.env = ctx.settings.env;
        const host = require(R + "/gui/operations")(ctx);
        t.after(() => host.close());
        const store = database({ ...ctx, busy: host.busy });
        const dbCall = (action, data = {}) =>
          store.handle({ action, revision: ctx.settings.snapshot().revision, confirmed: true, ...data });
        const act = (action, input = {}) =>
          host.handle({ action, revision: read().revision, id: randomUUID(), confirmed: true, ...input });
        const name = dest(),
          target = dest(),
          fixture = db(runtime, driver, name, true);
        if (driver === "mysql") sql("mysql", "kpgo", "GRANT ALL ON " + target + ".* TO 'kp'@'%';");
        const source = fixture.DATABASE_URL;
        const withDB = (uri, fn) =>
          database.connect(driver, database.details(driver, uri, cwd, runtime), fixture, fn);
        await withDB(source, async (conn) => {
          if (driver === "mongodb") await conn.collection("demo").insertOne({ name: "before" });
          else {
            await conn.query("create table demo(name varchar(20))");
            await conn.query("insert into demo values ('before')");
          }
        });
        await dbCall("connect", { uri: source, name: "Fixture" });
        const { binding } = await act("backupTarget");
        const { schedules } = await act("schedule", {
          task: "backup",
          destination: "Daily",
          keep: 3,
          minutes: 10,
          binding,
        });
        const id = randomUUID();
        await act("run", { task: "backup", schedule: schedules[0].id, id });
        let result;
        for (let i = 0; i < 300; i++) {
          const run = (await act("lookup", { id })).run;
          if (run?.finished) {
            result = run;
            break;
          }
          await new Promise((ok) => setTimeout(ok, 100));
        }
        assert.equal(result?.status, "Passed", result?.message);
        const backup = (await dbCall("read")).history.find((b) => b.id === result.backup);
        assert.ok(backup?.bytes > 0 && backup.sha256.length === 64);
        assert.equal((await act("status")).schedules[0].backup.database, name);
        const registry = ["scheduled-backups.json", "operations.json"]
          .map((file) => fs.readFileSync(path.join(stateDir, file), "utf8"))
          .join("");
        assert.ok(![source, cfg.my, cfg.pg].some((secret) => registry.includes(secret)));
        await withDB(source, (conn) =>
          driver === "mongodb"
            ? conn.collection("demo").updateOne({ name: "before" }, { $set: { name: "after" } })
            : conn.query("UPDATE demo SET name='after'"),
        );
        const review = await dbCall("prepare", { operation: "restore", target, backup: backup.id });
        const copy = await dbCall("commit", { id: review.id });
        assert.equal(copy.status, "complete");
        const restored = ctx.settings.config().profiles.find((p) => p.id === review.id).uri;
        const value = (uri) =>
          withDB(uri, async (conn) =>
            driver === "mongodb"
              ? (await conn.collection("demo").findOne()).name
              : driver === "mysql"
                ? (await conn.query("SELECT * FROM demo"))[0][0].name
                : (await conn.query("SELECT * FROM demo")).rows[0].name,
          );
        assert.equal(await value(source), "after");
        assert.equal(await value(restored), "before");
      },
    );
