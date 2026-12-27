// Use the same workspace UI journey on two private databases per pair. Only
// the disposable fixture process handles database administrator credentials.
const { randomBytes } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const path = require("node:path");
const { cfg, db } = require("./env.cjs");
if (
  process.env.KP_LIVE_FIXTURE !== "1" ||
  process.env.KP_TENANT_FIXTURE !== "1" ||
  process.cwd() !== __dirname ||
  !/^kpguide[0-9a-f]{8}$/.test(cfg.tag) ||
  !cfg.mongoSecret
)
  throw Error("Use the isolated workspace IAM runner.");

const register = require(path.join(process.env.R, "tests/browser/workspace-access-live.cjs"));
const id = () => "kp" + randomBytes(10).toString("hex");
async function provision(runtime, driver) {
  const name = id(),
    user = id(),
    password = randomBytes(36).toString("hex");
  try {
    const fixture = db(runtime, driver, name, true);
    if (driver === "mongodb") {
      const { MongoClient } = require("mongoose").mongo;
      const admin = new MongoClient("mongodb://127.0.0.1:" + cfg.mongo + "/?replicaSet=kpTest", {
        auth: { username: "fixture", password: cfg.mongoSecret },
        authSource: "admin",
      });
      try {
        await admin
          .db(name)
          .command({ createUser: user, pwd: password, roles: [{ role: "readWrite", db: name }] });
      } finally {
        await admin.close();
      }
    } else {
      const pg = driver === "postgres";
      const args = pg
        ? [cfg.tag + "pg", "psql", "-U", "kp", "-d", name, "-v", "ON_ERROR_STOP=1"]
        : [cfg.tag + "my", "sh", "-c", "export MYSQL_PWD=$MYSQL_ROOT_PASSWORD; mysql -u root"];
      const sql = pg
        ? "CREATE ROLE " +
          user +
          " LOGIN PASSWORD '" +
          password +
          "'; GRANT USAGE, CREATE ON SCHEMA public TO " +
          user +
          ";"
        : "CREATE USER '" +
          user +
          "'@'%' IDENTIFIED BY '" +
          password +
          "'; GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX, DROP, REFERENCES ON " +
          name +
          ".* TO '" +
          user +
          "'@'%';";
      execFileSync("docker", ["exec", "-i", ...args], { input: sql, stdio: "pipe", timeout: 15000 });
    }
    if (driver === "mysql") {
      process.env.MYSQL_SERVER_PUBLIC_KEY_FILE = fixture.MYSQL_SERVER_PUBLIC_KEY_FILE;
      if (runtime === "go")
        return {
          name,
          uri: user + ":" + password + "@tcp(127.0.0.1:" + cfg.myPort + ")/" + name + "?parseTime=true",
        };
    }
    const address = new URL(fixture.DATABASE_URL);
    address.username = user;
    address.password = password;
    return { name, uri: address.href };
  } catch {
    throw Error("Could not provision the private " + driver + " workspace database.");
  }
}

for (const driver of ["postgres", "mysql", "mongodb"]) register(driver, provision);
