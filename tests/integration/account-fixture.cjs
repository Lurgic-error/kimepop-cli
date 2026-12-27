// Isolated generated-service fixture. Never run the lifecycle tests against a user-provided database.
const { connect } = require("./mongo");
const { execFileSync, spawn } = require("node:child_process");
const { createRequire } = require("node:module");
const { randomBytes } = require("node:crypto");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");

module.exports = async function fixture(t, { policy = true, embedded = true } = {}) {
  if (process.env.KIMEPOP_TEST_MONGO_URI) throw Error("Unset KIMEPOP_TEST_MONGO_URI for private IAM tests.");
  const driver = process.env.KP_ACCOUNT_SQL;
  if (
    driver &&
    driver !== "sqlite" &&
    !(
      ["postgres", "mysql"].includes(driver) &&
      process.env.KP_LIVE_FIXTURE === "1" &&
      process.env.KP_TENANT_FIXTURE === "1" &&
      process.env.KP_ACCOUNT_URL &&
      new URL(process.env.KP_ACCOUNT_URL).hostname === "127.0.0.1" &&
      fs.existsSync("setup.json")
    )
  )
    throw Error("Use the synthetic SQL IAM runner.");
  const migrateUrl = driver && driver !== "sqlite" ? process.env.KP_ACCOUNT_MIGRATE : null;
  if (migrateUrl && new URL(migrateUrl).hostname !== "127.0.0.1")
    throw Error("Use the disposable SQL IAM runner.");
  delete process.env.KP_ACCOUNT_MIGRATE;
  const db = driver ? null : await connect(t, { replicaSet: true, isolatedClient: true });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-node-accounts-"));
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }));
  const root = path.join(dir, "identity");
  const local = createRequire(path.join(root, "package.json"));
  const email = "admin@example.test",
    password = randomBytes(20).toString("hex");
  const mfaKey = randomBytes(32).toString("base64");
  const uri = driver
    ? driver === "sqlite"
      ? path.join(dir, "accounts.sqlite")
      : process.env.KP_ACCOUNT_URL
    : "mongodb://127.0.0.1:" + db.port + "/" + db.name + "?replicaSet=rs0";
  Object.assign(process.env, {
    [driver ? "DATABASE_URL" : "MONGO_URI"]: uri,
    AUTH_MODE: "jwt",
    JWT_SECRET: randomBytes(40).toString("hex"),
    JWT_ISSUER: "private-test",
    JWT_AUDIENCE: "service-test",
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    KIMEPOP_GUI_HOME: path.join(dir, "state"),
  });
  if (policy)
    process.env.KIMEPOP_ACCOUNT_POLICY = JSON.stringify({
      sessionLimit: 2,
      idleMinutes: 10,
      passwordLength: 18,
      passwordHistory: 2,
      mfaKey,
      passkeyOrigin: "https://localhost:4317",
    });
  else delete process.env.KIMEPOP_ACCOUNT_POLICY;
  const cli = (cwd, ...args) =>
    execFileSync(process.execPath, [require.resolve("../../bin/cli"), ...args], { cwd, stdio: "pipe" });
  cli(dir, "new", "identity", "--db", driver || "mongodb");
  if (embedded) cli(root, "m", "ticket", "--fields", "name:string!");
  cli(root, "add-iam");
  if (driver) {
    cli(root, "generate");
    cli(root, "doctor");
    cli(root, "upgrade-iam", "--dry-run");
    execFileSync(process.execPath, ["src/db.js", "migrate"], {
      cwd: root,
      stdio: "pipe",
      env: { ...process.env, DATABASE_URL: migrateUrl || uri },
    });
  }
  function seed() {
    return new Promise((resolve, reject) => {
      const child = spawn(
        process.execPath,
        driver
          ? [require.resolve("../../bin/cli"), "seed-iam"]
          : [require.resolve("../../gui/iam-bootstrap")],
        {
          cwd: root,
          stdio: ["pipe", "ignore", "ignore"],
          env: { ...process.env, IAM_ADMIN_EMAIL: email },
        },
      );
      child.once("error", reject);
      child.once("exit", (code) =>
        code === 0 ? resolve() : reject(Error("Fixture administrator bootstrap failed.")),
      );
      child.stdin.end(password + "\n");
    });
  }
  return { dir, root, local, email, password, mfaKey, db, seed, cli };
};
