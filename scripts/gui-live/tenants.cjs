// Disposable, authenticated network databases. All credentials are random
// and live only inside this runner's private scratch directory.
const { cfg, db } = require("./env.cjs");
const { randomBytes } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { R } = process.env;
if (
  process.env.KP_TENANT_FIXTURE !== "1" ||
  process.cwd() !== __dirname ||
  !/^kpguide[0-9a-f]{8}$/.test(cfg.tag)
)
  throw Error("Use the disposable tenant runner.");
const id = () => "kp" + randomBytes(9).toString("hex");
const pwd = () => randomBytes(32).toString("hex");
async function connect(uri, fn) {
  const c = new (require("mongodb").MongoClient)(uri, { serverSelectionTimeoutMS: 6000 });
  try {
    await c.connect();
    return await fn(c);
  } finally {
    await c.close();
  }
}
function query(driver, name, sql) {
  const args =
    driver === "postgres"
      ? [cfg.tag + "pg", "psql", "-U", "kp", "-d", name, "-v", "ON_ERROR_STOP=1"]
      : [cfg.tag + "my", "sh", "-c", "export MYSQL_PWD=$MYSQL_ROOT_PASSWORD; mysql -u root"];
  execFileSync("docker", ["exec", "-i", ...args], { input: sql, stdio: "pipe", timeout: 10000 });
}
module.exports = async function profiles(runtime, driver) {
  const shared = id(),
    owner = db(runtime, driver, shared, driver === "postgres");
  const mongoURI = (user, pass, database, source) =>
    "mongodb://" +
    user +
    ":" +
    pass +
    "@127.0.0.1:" +
    cfg.mongo +
    "/" +
    database +
    "?replicaSet=kpTest&authSource=" +
    source;
  // Native tools are inside the same disposable containers, use only their loopback transports.
  const bin = path.join(__dirname, id());
  fs.mkdirSync(bin, { mode: 0o700 });
  for (const tool of driver === "postgres"
    ? ["pg_dump", "pg_restore"]
    : driver === "mysql"
      ? ["mysqldump", "mysql"]
      : []) {
    const cmd =
      driver === "postgres"
        ? "exec docker exec -i -e PGPASSWORD -e PGUSER -e PGDATABASE " + cfg.tag + "pg " + tool + ' "$@"'
        : "shift 4\nexec docker exec -i -e MYSQL_PWD " +
          cfg.tag +
          "my " +
          tool +
          ' --no-defaults --protocol=TCP --host=127.0.0.1 --port=3306 "$@"';
    fs.writeFileSync(path.join(bin, tool), "#!/bin/sh\nset -eu\n" + cmd + "\n", { mode: 0o700 });
  }
  process.env.PATH = bin + path.delimiter + process.env.PATH;
  const accounts = {};
  for (const key of ["east", "west", "recovery"]) {
    const name = driver === "postgres" && key !== "recovery" ? shared : id();
    const user = id(),
      pass = pwd();
    const entry = (accounts[key] = { name, user, pass });
    if (driver === "postgres") {
      if (key === "recovery") db(runtime, driver, name, true);
      query(driver, name, "CREATE ROLE " + user + " LOGIN PASSWORD '" + pass + "';");
      entry.owner = owner.DATABASE_URL;
      const login = new URL(entry.owner);
      if (key === "recovery") {
        login.pathname = "/" + name;
        query(driver, name, "GRANT CREATE ON DATABASE " + name + " TO " + user + ";");
      }
      login.username = user;
      login.password = pass;
      entry.connection = login.href;
      entry.wrong = entry.owner;
    } else if (driver === "mysql") {
      process.env.MYSQL_SERVER_PUBLIC_KEY_FILE = owner.MYSQL_SERVER_PUBLIC_KEY_FILE;
      const credentials = db(runtime, driver, name, true).DATABASE_URL;
      query(
        driver,
        name,
        "CREATE USER '" +
          user +
          "'@'%' IDENTIFIED BY '" +
          pass +
          "'; GRANT ALL PRIVILEGES ON " +
          name +
          ".* TO '" +
          user +
          "'@'%';",
      );
      entry.connection = credentials.replace("kp:" + cfg.my, user + ":" + pass);
      entry.wrong = credentials;
    } else {
      entry.wrong = mongoURI("fixture", cfg.mongoSecret, name, "admin");
      await connect(entry.wrong, (c) =>
        c.db(name).command({ createUser: user, pwd: pass, roles: [{ role: "readWrite", db: name }] }),
      );
      entry.connection = mongoURI(user, pass, name, name);
    }
  }
  return {
    accounts,
    async verifyRecovery() {
      const { connection } = accounts.recovery;
      const { details, connect } = require(R + "/gui/database");
      const c = details(driver, connection, ".", runtime);
      await connect(driver, c, owner, async (db) => {
        let rows = [];
        if (driver === "postgres") {
          const tables = (
            await db.query("SELECT schemaname,tablename FROM pg_tables WHERE schemaname LIKE 'kt_%'")
          ).rows;
          assert.equal(new Set(tables.map((t) => t.schemaname)).size, 1);
          for (const t of tables)
            rows.push(
              (await db.query('SELECT * FROM "' + t.schemaname + '"."' + t.tablename + '" LIMIT 8')).rows,
            );
        } else if (driver === "mysql") {
          for (const name of (await db.query("SHOW TABLES"))[0])
            rows.push((await db.query("SELECT * FROM ?? LIMIT 8", [Object.values(name)[0]]))[0]);
        } else {
          for (const t of await db.listCollections().toArray())
            rows.push(await db.collection(t.name).find({}).limit(8).toArray());
        }
        const values = JSON.stringify(rows, (_k, v) =>
          v?.type === "Buffer" ? Buffer.from(v.data).toString() : v,
        );
        assert.ok(values.includes("isolated-east"), "Restored tenant data");
        assert.ok(!values.includes("isolated-west"), "Excluded peer tenant data");
      });
    },
    async verify(records) {
      assert.equal(records.length, 2);
      const { east, west } = accounts;
      const peer = records.find((row) => row.tenant === "west");
      if (driver === "postgres") {
        const { Client } = require("pg");
        assert.ok(/^kt_[a-f0-9]+$/.test(peer.schema));
        const c = new Client({ connectionString: east.connection });
        try {
          await c.connect();
          assert.equal(
            (await c.query("SELECT current_schema() AS name")).rows[0].name,
            records.find((row) => row.tenant === "east").schema,
          );
          await assert.rejects(
            c.query('CREATE TABLE "' + peer.schema + '".denied(x integer)'),
            (e) => e.code === "42501",
          );
        } finally {
          await c.end();
        }
        // Existing deployments must fail closed if a role gains peer access.
        query(driver, shared, "GRANT USAGE ON SCHEMA " + peer.schema + " TO " + east.user + ";");
        return () =>
          query(driver, shared, "REVOKE USAGE ON SCHEMA " + peer.schema + " FROM " + east.user + ";");
      } else if (driver === "mysql") {
        const c = await require("mysql2/promise").createConnection({
          host: "127.0.0.1",
          port: cfg.myPort,
          user: east.user,
          password: east.pass,
          database: east.name,
          serverPublicKey: fs.readFileSync(owner.MYSQL_SERVER_PUBLIC_KEY_FILE, "utf8"),
        });
        try {
          await assert.rejects(c.query("USE " + west.name), (e) => e.errno === 1044);
        } finally {
          await c.end();
        }
        query(driver, east.name, "GRANT SELECT ON " + west.name + ".* TO '" + east.user + "'@'%';");
        return () =>
          query(driver, east.name, "REVOKE SELECT ON " + west.name + ".* FROM '" + east.user + "'@'%';");
      }
      await connect(east.connection, (c) =>
        assert.rejects(c.db(west.name).collection("products").findOne(), (e) => e.code === 13),
      );
      const update = (roles) =>
        connect(east.wrong, (c) => c.db(east.name).command({ updateUser: east.user, roles }));
      const current = { role: "readWrite", db: east.name };
      await update([current, { role: "read", db: west.name }]);
      return () => update([current]);
    },
  };
};
require(path.join(R, "tests/browser", process.env.KP_TENANT_INDEXES === "1" ? "tenant-indexes.cjs" : "tenant-deployments.cjs"));
