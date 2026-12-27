// Test-owned only. Authentication is generated locally, never logged or passed to the CLI.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const { randomBytes } = require("node:crypto");
const { execFileSync } = require("node:child_process");

module.exports = async function privatePostgres(t, { localSocket = false } = {}) {
  const bin = process.env.KP_PRIVATE_PG_BIN;
  if (!bin || !path.isAbsolute(bin)) throw Error("Set KP_PRIVATE_PG_BIN to the local PostgreSQL bin directory.");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-db-test-"));
  const data = path.join(dir, "data");
  const host = "127.0.0.1";
  const port = await new Promise((resolve, reject) => {
    const socket = net.createServer();
    socket.once("error", reject);
    socket.listen(0, host, () => {
      const value = socket.address().port;
      socket.close(() => resolve(value));
    });
  });
  function run(tool, args) {
    try {
      return execFileSync(path.join(bin, tool), args, {
        cwd: dir,
        stdio: "pipe",
        timeout: 60000,
        env: { PATH: process.env.PATH, LANG: "C", HOME: dir },
      });
    } catch {
      throw Error("Private PostgreSQL failed in " + tool + ".");
    }
  }
  const words = () => randomBytes(32).toString("hex");
  const password = words(), passfile = path.join(dir, "private");
  // Go's native maintenance commands require a Unix socket. Keep its path
  // short and private even on macOS with a long per-user TMPDIR.
  const socketDir = localSocket ? fs.mkdtempSync("/tmp/kp-socket-") : null;
  let started = false;
  t.after(() => {
    if (started) run("pg_ctl", ["-D", data, "-m", "fast", "-w", "stop"]);
    if (socketDir) fs.rmSync(socketDir, { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  });
  fs.writeFileSync(passfile, password + "\n", { mode: 0o600 });
  run("initdb", [
    "-D", data, "-U", "kp_owner", "--pwfile=" + passfile, "--auth=scram-sha-256",
    "--no-locale", "--encoding=UTF8", "--no-sync",
  ]);
  fs.unlinkSync(passfile);
  function start() {
    run("pg_ctl", ["-D", data, "-l", path.join(dir, "postgres.log"), "-w", "start", "-o",
      "-h " + host + " -p " + port + " -c unix_socket_directories=" + (socketDir || "''") +
      " -c log_statement=none -c log_min_error_statement=panic"]);
    started = true;
  }
  function restart() {
    // A clean restart of only this test's postmaster, on its original
    // loopback port and with the same private data directory and roles.
    run("pg_ctl", ["-D", data, "-m", "fast", "-w", "stop"]);
    started = false;
    start();
  }
  start();
  const pg = require("pg");
  const params = { host, port, user: "kp_owner", password, database: "postgres" };
  async function sql(text, values, database) {
    const client = new pg.Client({ ...params, database: database || "postgres" });
    try {
      await client.connect();
      return (await client.query(text, values))?.rows;
    } catch (e) {
      throw Error("Private fixture query failed (" + String(e.code || "driver") + ").");
    } finally {
      await client.end();
    }
  }
  const credentials = { kp_owner: password, kp_reader: words(), kp_denied: words() };
  for (const role of ["kp_reader", "kp_denied"])
    await sql("CREATE ROLE " + role + " LOGIN PASSWORD '" + credentials[role] + "'");
  function uri(database, user = "kp_owner") {
    if (!/^kp_[a-z_]+$/.test(database) || !Object.hasOwn(credentials, user)) throw Error("Use test roles only.");
    return "postgres://" + user + ":" + credentials[user] + "@" + host + ":" + port + "/" + database;
  }
  const maintenance = socketDir && (database => uri(database) + "?sslmode=disable&host=" + encodeURIComponent(socketDir));
  return { sql, uri, maintenance, restart, version: run("postgres", ["--version"]).toString().trim() };
};
