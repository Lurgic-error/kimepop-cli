// Run in a fresh --sql-iam fixture. Service credentials never receive DDL grants.
const { test } = require("node:test");
const { cfg, db } = require("./env.cjs");
const { randomBytes } = require("node:crypto");
const assert = require("node:assert/strict");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
if (
  process.env.KP_TENANT_FIXTURE !== "1" ||
  process.cwd() !== __dirname ||
  !/^kpguide[0-9a-f]{8}$/.test(cfg.tag)
)
  throw Error("Use the isolated SQL IAM runner.");
const id = () => "kp" + randomBytes(10).toString("hex");
for (const driver of ["postgres", "mysql"]) {
  for (const [label, suite, expectedPasses = 1, testPattern] of [
    ["account policy", "tests/integration/account-policy.test.js"],
    // Each session case creates a first administrator, so isolate the
    // generated and upgraded service in distinct databases and roles.
    ["session archive", "tests/integration/admin-session-archive.cjs", 1, "^generated IAM archives"],
    ["session archive after upgrade", "tests/integration/admin-session-archive.cjs", 1, "^IAM upgrade repairs"],
    ["temporary delegation and review", "tests/integration/delegation.cjs", 2],
    ["TOTP and recovery in Chromium", "tests/browser/admin-mfa.cjs"],
    ["passkeys in Chromium", "tests/browser/admin-passkeys.cjs"],
  ])
    test(driver + " " + label + " with restricted runtime grants", { timeout: 260000 }, () => {
      const name = id(),
        user = id(),
        pw = randomBytes(36).toString("hex");
      const owner = db("node", driver, name, true),
        connection = new URL(owner.DATABASE_URL);
      connection.username = user;
      connection.password = pw;
      const postgres = driver === "postgres";
      const args = postgres
        ? [cfg.tag + "pg", "psql", "-U", "kp", "-d", name, "-v", "ON_ERROR_STOP=1"]
        : [cfg.tag + "my", "sh", "-c", "export MYSQL_PWD=$MYSQL_ROOT_PASSWORD; mysql -u root"];
      const input = postgres
        ? "CREATE ROLE " +
          user +
          " LOGIN PASSWORD '" +
          pw +
          "'; ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO " +
          user +
          ";"
        : "CREATE USER '" +
          user +
          "'@'%' IDENTIFIED BY '" +
          pw +
          "'; GRANT SELECT, INSERT, UPDATE, DELETE ON " +
          name +
          ".* TO '" +
          user +
          "'@'%';";
      try {
        execFileSync("docker", ["exec", "-i", ...args], { input, stdio: "pipe", timeout: 10000 });
      } catch {
        throw Error("Unable to provision restricted account.");
      }
      const childEnv = { ...process.env };
      delete childEnv.NODE_TEST_CONTEXT;
      const testFile = path.join(process.env.R, suite);
      try {
        const filter = testPattern ? ["--test-name-pattern=" + testPattern] : [];
        const tap = execFileSync(process.execPath, ["--test", "--test-reporter=tap", ...filter, testFile], {
          stdio: "pipe",
          timeout: 230000,
          env: {
            ...childEnv,
            MYSQL_SERVER_PUBLIC_KEY_FILE: owner.MYSQL_SERVER_PUBLIC_KEY_FILE,
            KP_ACCOUNT_SQL: driver,
            KP_TEST_SESSION_ARCHIVE_MONGO: "0",
            KP_TEST_DELEGATION_MONGO: "0",
            KP_TEST_NODE_ACCOUNTS: "1",
            KP_EVIDENCE: path.join(process.env.E, "iam-" + driver),
            KP_ACCOUNT_MIGRATE: owner.DATABASE_URL,
            KP_ACCOUNT_URL: connection.href,
          },
        }).toString();
        assert.ok(new RegExp("^# pass " + expectedPasses + "$", "m").test(tap) && /^# skipped 0$/m.test(tap));
      } catch (e) {
        const clues = e.stdout
          ?.toString()
          .match(
            /(?:account|admin)-[a-z.-]+:(?:[0-9]+:[0-9]+)|[0-9]{3} !== [0-9]{3}|status [0-9]{3}|ERR_ASSERTION/g,
          );
        throw Error(
          "Generated IAM contract failed. " + (clues?.join(" ") || "Check generated dependencies."),
        );
      }
    });
}
