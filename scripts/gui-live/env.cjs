const fs = require("fs"),
  cp = require("child_process"),
  net = require("net");
const run = (cmd, ...args) =>
  cp
    .execFileSync(cmd, args, { stdio: ["ignore", "pipe", "pipe"] })
    .toString()
    .trim();
const port = () =>
  new Promise((ok) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => ok(p));
    });
  });
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
const cfg = fs.existsSync("setup.json") ? require("./setup.json") : {};
const sql = (engine, name, text) =>
  engine === "postgres"
    ? run("docker", "exec", cfg.tag + "pg", "psql", "-U", "kp", "-d", name, "-Atc", text)
    : run(
        "docker",
        "exec",
        cfg.tag + "my",
        "sh",
        "-c",
        'export MYSQL_PWD=$MYSQL_ROOT_PASSWORD; mysql -u root -r -N "$1" -e "$2"',
        "run",
        name,
        text,
      );
function db(runtime, engine, name, create = false) {
  if (!/^kp[a-z0-9]+$/.test(name)) throw Error("invalid name");
  if (create && engine === "postgres") sql(engine, "kpgo", "CREATE DATABASE " + name);
  if (create && engine === "mysql")
    sql(engine, "kpgo", "CREATE DATABASE " + name + "; GRANT ALL ON " + name + ".* TO 'kp'@'%';");
  const mongo = "mongodb://127.0.0.1:" + cfg.mongo + "/" + name + "?replicaSet=kpTest";
  const uri =
    engine === "mongodb"
      ? mongo
      : engine === "postgres"
        ? "postgres://kp:" + cfg.pg + "@127.0.0.1:" + cfg.pgPort + "/" + name + "?sslmode=disable"
        : runtime === "go"
          ? "kp:" + cfg.my + "@tcp(127.0.0.1:" + cfg.myPort + ")/" + name + "?parseTime=true"
          : "mysql://kp:" + cfg.my + "@127.0.0.1:" + cfg.myPort + "/" + name;
  return {
    ...process.env,
    AUTH_MODE: "dev",
    APP_ENV: "development",
    LOG_LEVEL: "silent",
    NODE_ENV: "test",
    DB_DRIVER: engine,
    DATABASE_URL: uri,
    MONGO_URI: mongo,
    MYSQL_SERVER_PUBLIC_KEY_FILE: __dirname + "/mysql.pem",
    KIMEPOP_MIGRATION_ACTOR: "fixture-operator",
  };
}
module.exports = { cfg, sql, db, run, port, wait };
if (require.main === module)
  (async () => {
    if (!process.env.KP_LIVE_FIXTURE || process.cwd() !== __dirname || fs.existsSync("setup.json"))
      throw Error("Use the test runner");
    const pwd = () => require("crypto").randomBytes(18).toString("hex");
    Object.assign(cfg, { tag: "kpguide" + pwd().slice(0, 8), pg: pwd(), my: pwd(), mongo: await port() });
    fs.writeFileSync("setup.json", JSON.stringify(cfg), { mode: 0o600 });
    for (const [name, p, image, env] of [
      [
        "pg",
        5432,
        "postgres:16-alpine",
        { POSTGRES_PASSWORD: cfg.pg, POSTGRES_USER: "kp", POSTGRES_DB: "kpgo" },
      ],
      [
        "my",
        3306,
        "mysql:8.4",
        { MYSQL_ROOT_PASSWORD: pwd(), MYSQL_USER: "kp", MYSQL_PASSWORD: cfg.my, MYSQL_DATABASE: "kpgo" },
      ],
    ]) {
      fs.writeFileSync(
        name + ".env",
        Object.entries(env)
          .map(([k, v]) => k + "=" + v)
          .join("\n") + "\n",
      );
      run(
        "docker",
        "run",
        "--rm",
        "--name",
        cfg.tag + name,
        "-d",
        "--env-file",
        name + ".env",
        "-p",
        "127.0.0.1::" + p,
        image,
      );
      cfg[name + "Port"] = Number(
        run("docker", "port", cfg.tag + name, String(p))
          .split(":")
          .pop(),
      );
      fs.writeFileSync("setup.json", JSON.stringify(cfg), { mode: 0o600 });
    }
    const auth = process.env.KP_TENANT_FIXTURE === "1";
    if (auth) {
      cfg.mongoSecret = pwd();
      fs.writeFileSync("setup.json", JSON.stringify(cfg), { mode: 0o600 });
      fs.writeFileSync("replica.key", pwd() + pwd(), { mode: 0o600 });
    }
    run(
      "mongod",
      ...(auth ? ["--auth", "--keyFile", __dirname + "/replica.key"] : []),
      "--dbpath",
      __dirname + "/mongodata",
      "--port",
      String(cfg.mongo),
      "--bind_ip",
      "127.0.0.1",
      "--replSet",
      "kpTest",
      "--logpath",
      __dirname + "/mongo.log",
      "--pidfilepath",
      __dirname + "/mongo.pid",
      "--fork",
    );
    const c = await require(process.env.R + "/node_modules/mongoose")
      .createConnection("mongodb://127.0.0.1:" + cfg.mongo + "/admin", { directConnection: true })
      .asPromise();
    const admin = c.db.admin();
    await admin.command({
      replSetInitiate: { _id: "kpTest", members: [{ _id: 0, host: "127.0.0.1:" + cfg.mongo }] },
    });
    for (let n = 0; !(await admin.command({ hello: 1 })).isWritablePrimary; n++) {
      if (n > 100) throw Error("No primary");
      await wait(200);
    }
    console.log("MongoDB", (await admin.command({ buildInfo: 1 })).version);
    if (auth) await admin.command({ createUser: "fixture", pwd: cfg.mongoSecret, roles: ["root"] });
    await c.close();
    // The image runs a temporary socket-only server while creating users.
    // Require a real TCP login before creating the first test database.
    let publicKey;
    for (let n = 0; n < 100; n++) {
      try {
        const version = run(
          "docker",
          "exec",
          cfg.tag + "my",
          "sh",
          "-c",
          'export MYSQL_PWD=$MYSQL_PASSWORD; mysql --protocol=TCP -h 127.0.0.1 -u kp -N kpgo -e "select version()"',
        );

        const key = run("docker", "exec", cfg.tag + "my", "cat", "/var/lib/mysql/public_key.pem");
        if (version && key) {
          publicKey = key;
          console.log(version);
          break;
        }
      } catch {}
      await wait(600);
    }
    if (!publicKey) throw Error("MySQL TCP readiness failed");
    console.log(sql("postgres", "kpgo", "show server_version"));
    fs.writeFileSync("mysql.pem", publicKey + "\n");
  })().catch((e) => {
    console.error("Service setup failed", e.name, e.code);
    process.exit(1);
  });
