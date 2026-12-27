// Disposable integration fixtures. Never accept a connection URL, database
// name, password or pre-existing container from the caller.
const { randomBytes } = require("node:crypto");
const { execFileSync, spawn } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const os = require("node:os");
const { setTimeout: delay } = require("node:timers/promises");
const host = "127.0.0.1";
const database = "kp_workflow";
const user = "kp_actor";
const fresh = () => randomBytes(24).toString("hex");

function actions(rows, id, inspect) {
  // The Go SQL adapter wraps the serialized event in a document envelope.
  const events = rows
    .map((x) => (typeof x?.Payload === "string" ? JSON.parse(x.Payload) : x))
    .filter((x) => (x?.id === id || x?.entityId === id) && (x?.eventName || x?.action));
  inspect?.(events);
  return events
    .map((x) => x.eventName || x.action)
    .filter(Boolean)
    .sort();
}

async function mysql(t, dir, runtime, restore) {
  const mysql = require("mysql2/promise");
  const password = fresh();
  const container = "kp-workflow-" + randomBytes(10).toString("hex");
  const tlsKey = path.join(dir, "public.pem");
  const env = {
    ...process.env,
    MYSQL_ROOT_PASSWORD: fresh(),
    MYSQL_DATABASE: database,
    MYSQL_USER: user,
    MYSQL_PASSWORD: password,
  };
  const run = (...args) => {
    try {
      return execFileSync("docker", args, {
        env,
        encoding: "utf8",
        stdio: "pipe",
        timeout: 60000,
        cwd: dir,
      }).trim();
    } catch {
      throw Error("Private MySQL failed in Docker " + args[0] + ".");
    }
  };
  run(
    "run",
    "--rm",
    "-d",
    "--pull=never",
    "--name",
    container,
    "-p",
    host + "::3306",
    "-e",
    "MYSQL_ROOT_PASSWORD",
    "-e",
    "MYSQL_DATABASE",
    "-e",
    "MYSQL_USER",
    "-e",
    "MYSQL_PASSWORD",
    "mysql:8.4",
  );
  t.after(() => run("stop", container));
  const binding = run("port", container, "3306");
  if (!/^127\.0\.0\.1:\d+$/.test(binding)) throw Error("Unexpected fixture binding.");
  const port = Number(binding.split(":")[1]);
  let client;
  for (let i = 0; i < 120 && !client; i++) {
    try {
      const key = run("exec", container, "cat", "/var/lib/mysql/public_key.pem");
      client = await mysql.createConnection({
        host,
        port,
        user,
        password,
        database,
        connectTimeout: 1000,
        serverPublicKey: key,
      });
      fs.writeFileSync(tlsKey, key, { mode: 0o600 });
    } catch {
      await delay(500);
    }
  }
  if (!client) throw Error("Private MySQL TCP login unavailable.");
  const [[row]] = await client.query("SELECT VERSION() AS version");
  t.diagnostic("MySQL " + row.version);
  await client.end();
  const address = host + ":" + port;
  let copy;
  if (restore === true) {
    const recovery = "kp_workflow_copy";
    const reader = fresh(), writer = fresh();
    const grants = [
      "CREATE USER 'kp_restore'@'%' IDENTIFIED BY '" + reader + "';",
      "CREATE USER 'kp_restored'@'%' IDENTIFIED BY '" + writer + "';",
      "GRANT SELECT ON kp_workflow.* TO 'kp_restore'@'%';",
      "GRANT ALL ON kp_workflow_copy.* TO 'kp_restore'@'%';",
      "GRANT ALL ON kp_workflow_copy.* TO 'kp_restored'@'%';",
    ];
    try {
      execFileSync("docker", ["exec", "-i", "-e", "MYSQL_PWD", container, "mysql", "--no-defaults", "-uroot"], {
        env: { ...process.env, MYSQL_PWD: env.MYSQL_ROOT_PASSWORD },
        input: grants.join("\n"), stdio: "pipe", timeout: 20000, cwd: dir,
      });
    } catch {
      throw Error("Private MySQL recovery account setup failed.");
    }
    // Redirect only this container's loopback port to its local native tools.
    for (const command of ["mysql", "mysqldump"]) {
      const wrapper = [
        "#!/bin/sh", "set -eu",
        'test "$1" = "--no-defaults" && test "$2" = "--protocol=TCP" || exit 2',
        'test "$3" = "--host=127.0.0.1" && test "$4" = "--port=' + port + '" || exit 2',
        "shift 4",
        "exec docker exec -i -e MYSQL_PWD " + container + " " + command +
          ' --no-defaults --protocol=TCP --host=127.0.0.1 --port=3306 "$@"',
      ];
      fs.writeFileSync(path.join(dir, command), wrapper.join("\n") + "\n", { flag: "wx", mode: 0o700 });
    }
    copy = {
      recovery, tools: dir,
      restoreURI: "mysql://kp_restore:" + reader + "@" + address + "/" + database,
      copyURI: "mysql://kp_restored:" + writer + "@" + address + "/" + recovery,
    };
  }
  return {
    driver: "mysql",
    ...copy,
    uri: () =>
      runtime === "go"
        ? user + ":" + password + "@tcp(" + address + ")/" + database + "?parseTime=true"
        : "mysql://" + user + ":" + password + "@" + address + "/" + database,
    settings: { MYSQL_SERVER_PUBLIC_KEY_FILE: tlsKey },
    async audit(id, inspect) {
      const db = await mysql.createConnection({
        host,
        port,
        user,
        password,
        database,
        serverPublicKey: fs.readFileSync(tlsKey, "utf8"),
      });
      try {
        const [rows] = await db.query("SELECT payload FROM kp_documents");
        return actions(
          rows.map(({ payload }) => JSON.parse(payload)),
          id,
          inspect,
        );
      } finally {
        await db.end();
      }
    },
  };
}

async function mongo(t, dir, runtime, restore) {
  const { MongoClient } = require("mongoose").mongo;
  const bin = process.env.KP_PRIVATE_MONGOD;
  if (!bin || !path.isAbsolute(bin)) throw Error("Set KP_PRIVATE_MONGOD to the local mongod binary.");
  const port = await new Promise((resolve, reject) => {
    const socket = net.createServer();
    socket.once("error", reject);
    socket.listen(0, host, () => {
      const port = socket.address().port;
      socket.close(() => resolve(port));
    });
  });
  const key = path.join(dir, "replica.key");
  fs.writeFileSync(key, fresh() + fresh(), { mode: 0o600 });
  const data = path.join(dir, "data");
  fs.mkdirSync(data, { mode: 0o700 });
  const password = fresh();
  // A recovery rehearsal needs a second database in this private replica.
  // The caller cannot choose its name or request access to any other database.
  const recovery = restore === true ? "kp_workflow_copy" : null;
  const restorePassword = recovery && fresh();
  const copyPassword = recovery && fresh();
  const daemon = spawn(
    bin,
    [
      "--auth",
      "--keyFile",
      key,
      "--dbpath",
      data,
      "--port",
      String(port),
      "--bind_ip",
      host,
      "--replSet",
      "kpTest",
      "--oplogSize",
      "64",
      "--wiredTigerCacheSizeGB",
      "0.25",
      "--logpath",
      path.join(dir, "mongo.log"),
    ],
    { cwd: dir, stdio: "ignore" },
  );
  const exited = once(daemon, "exit");
  t.after(async () => {
    if (daemon.exitCode === null && !daemon.signalCode) daemon.kill("SIGTERM");
    await exited;
  });
  const endpoint = host + ":" + port;
  const control = new MongoClient("mongodb://" + endpoint + "/admin", {
    directConnection: true,
    serverSelectionTimeoutMS: 30000,
  });
  try {
    await control.connect();
    const db = control.db("admin");
    await db.command({ replSetInitiate: { _id: "kpTest", members: [{ _id: 0, host: endpoint }] } });
    for (let i = 0; !(await db.command({ hello: 1 })).isWritablePrimary; i++) {
      if (i > 100) throw Error("No private replica primary.");
      await delay(250);
    }
    t.diagnostic("MongoDB " + (await db.command({ buildInfo: 1 })).version + " · private replica set");
    // The first account configures identities only. Neither generated app
    // receives its password or any authority outside the synthetic databases.
    const owner = { username: "kp_bootstrap", password: fresh() };
    await db
      .admin()
      .command({ createUser: owner.username, pwd: owner.password, roles: ["userAdminAnyDatabase"] });
    const manager = new MongoClient("mongodb://" + endpoint + "/admin", {
      auth: owner,
      replicaSet: "kpTest",
    });
    try {
      await manager.connect();
      const admin = manager.db("admin").admin();
      await admin.command({ createUser: user, pwd: password, roles: [{ role: "dbOwner", db: database }] });
      if (recovery) {
        // Neither service account can cross between the primary and copy.
        // Only the console can restore, with read-only access on the primary.
        await admin.command({
          createUser: "kp_restore",
          pwd: restorePassword,
          roles: [{ role: "read", db: database }, { role: "dbOwner", db: recovery }],
        });
        await admin.command({ createUser: "kp_restored", pwd: copyPassword, roles: [{ role: "dbOwner", db: recovery }] });
      }
    } finally {
      await manager.close();
    }
  } catch (error) {
    throw Error("Private MongoDB setup failed (" + (Number(error.code) || "driver") + ").");
  } finally {
    await control.close();
  }
  const connection = (name, pwd, database) =>
    "mongodb://" + name + ":" + pwd + "@" + endpoint + "/" + database + "?replicaSet=kpTest&authSource=admin";
  const uri = connection(user, password, database);
  return {
    driver: "mongodb",
    ...(recovery && {
      recovery,
      restoreURI: connection("kp_restore", restorePassword, database),
      copyURI: connection("kp_restored", copyPassword, recovery),
    }),
    uri: () => uri,
    settings: { MONGO_URI: uri },
    async audit(id, inspect) {
      const client = new MongoClient(uri);
      try {
        await client.connect();
        const db = client.db(database);
        if (runtime === "go") {
          const docs = await db.collection("kp_documents").find({}).toArray();
          return actions(
            docs.filter((d) => d.data?.payload).map((d) => JSON.parse(d.data.payload)),
            id,
            inspect,
          );
        }
        return actions(await db.collection("auditlogs").find({ entityId: id }).toArray(), id, inspect);
      } finally {
        await client.close();
      }
    },
  };
}

module.exports = async function privateDocumentDatabase(t, driver, runtime, { restore } = {}) {
  if (driver !== "mysql" && driver !== "mongodb") throw Error("Choose a private workflow database.");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-review-db-"));
  const finalizers = [];
  t.after(async () => {
    for (const close of finalizers.reverse()) await close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const owned = { after: (close) => finalizers.push(close), diagnostic: (v) => t.diagnostic(v) };
  return driver === "mysql" ? mysql(owned, dir, runtime, restore) : mongo(owned, dir, runtime, restore);
};
