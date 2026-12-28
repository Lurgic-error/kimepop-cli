// The local vendor gate must reject the wrong target before starting a test.
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

const gate = path.resolve(__dirname, "../scripts/verify-go-vendor.cjs");
const settings = () => ({
  database: "kpvendor_" + randomBytes(8).toString("hex"),
  port: 21433,
  ownerPassword: randomBytes(24).toString("hex"),
  runtimePassword: randomBytes(24).toString("hex"),
});

test("the vendor gate refuses missing targets, extra options and inherited credentials", () => {
  const sentinel = randomBytes(32).toString("hex");
  for (const args of [[], ["sqlserver"], ["oracle", "--url"], ["oracle", "--tmpfs", "--url"], ["mysql"]]) {
    const result = spawnSync(process.execPath, [gate, ...args], {
      env: { PATH: process.env.PATH, KIMEPOP_TEST_ORACLE: sentinel, DATABASE_URL: sentinel },
      encoding: "utf8",
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Expected oracle or sqlserver with a private fixture file/);
    assert.ok(!(result.stdout + result.stderr).includes(sentinel));
  }
});

test("no ambient database, cloud or Docker credentials enter a generated service", () => {
  const { childEnvironment } = require("../scripts/vendor-live/fixture.cjs");
  const safe = childEnvironment({
    PATH: "/fixture", HOME: "/home", GOMODCACHE: "/module-cache", GOCACHE: "/cache",
    DATABASE_URL: "unrelated", KIMEPOP_TEST_SQLSERVER: "unrelated", JWT_SECRET: "unrelated",
    DOCKER_HOST: "unrelated", DOCKER_CONFIG: "unrelated", NODE_OPTIONS: "unrelated",
    MONGO_URI: "unrelated", KIMEPOP_TEST_MONGO_URI: "unrelated", KIMEPOP_NODE_COMPAT_MODULES: "unrelated",
  });
  assert.equal(safe.PATH, "/fixture");
  assert.equal(safe.GOPROXY, "off");
  assert.equal(safe.GOWORK, "off");
  assert.ok(!Object.values(safe).includes("unrelated"));
});

test("the gate accepts a refusal only when the expected diagnostic is present", () => {
  const { run, childEnvironment } = require("../scripts/vendor-live/fixture.cjs");
  const env = childEnvironment(process.env);
  const reject = (program) => run("schema check", process.execPath, ["-e", program], {
    env, expectFailure: /pending migrations/,
  });
  reject('console.error("pending migrations"); process.exit(1)');
  assert.throws(() => reject("process.exit(1)"), /schema check/);
  assert.throws(() => reject('console.error("pending migrations")'), /schema check/);
  const sentinel = randomBytes(18).toString("hex");
  assert.throws(() => reject('console.error("' + sentinel + '"); process.exit(1)'),
    (err) => !err.message.includes(sentinel) && err.message.includes("schema check"));
});

test("SQL Server requires an owned, private descriptor for an isolated loopback database", (t) => {
  const { sqlServerFixture } = require("../scripts/vendor-live/fixture.cjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-descriptor-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "private.json");
  const write = (value) => fs.writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
  const specimen = settings();
  write(specimen);
  const good = sqlServerFixture(file);
  for (const dsn of [good.owner, good.runtime]) {
    const target = new URL(dsn);
    assert.equal(target.hostname, "127.0.0.1");
    assert.equal(target.port, String(specimen.port));
    assert.equal(target.searchParams.get("database"), specimen.database);
    assert.equal(target.searchParams.get("encrypt"), "true");
    assert.equal(target.searchParams.has("TrustServerCertificate"), false);
  }
  assert.notEqual(new URL(good.owner).username, new URL(good.runtime).username);
  for (const change of [
    { database: "master" }, { database: "kpvendor_1" }, { host: "example.org" },
    { port: 0 }, { port: 66535 }, { port: "1433" }, { runtimePassword: specimen.ownerPassword },
    { extraOptions: "trustservercertificate=true" }, { runtimePassword: "" },
  ]) {
    write({ ...specimen, ...change });
    assert.throws(() => sqlServerFixture(file), /Invalid SQL Server fixture/);
  }
  // A second spelling of the same key must not silently select a target.
  for (const duplicate of ['"database":"other"', '"po\\u0072t":34567']) {
    fs.writeFileSync(file, "{" + duplicate + "," + JSON.stringify(specimen).slice(1));
    assert.throws(() => sqlServerFixture(file), /Invalid SQL Server fixture/);
  }
  write(specimen);
  fs.chmodSync(file, 0o644);
  assert.throws(() => sqlServerFixture(file), /private regular file/);
  fs.chmodSync(file, 0o600);
  const alias = path.join(dir, "alias");
  fs.symlinkSync(file, alias);
  assert.throws(() => sqlServerFixture(alias), /private regular file/);
});

test("the Oracle test can use only the local Docker socket and a single loopback mapping", () => {
  const { socketPath, mappedPort } = require("../scripts/vendor-live/fixture.cjs");
  assert.equal(socketPath("unix:///var/run/docker.sock"), "unix:///var/run/docker.sock");
  for (const value of ["ssh://remote", "tcp://127.0.0.1", "unix://server/docker.sock", ""]) {
    assert.throws(() => socketPath(value), /local Unix socket/);
  }
  assert.equal(mappedPort("127.0.0.1:30877"), 30877);
  for (const bind of ["0.0.0.0:30877", "127.0.0.1:0", "127.0.0.1:70301", "127.0.0.1:2121\n[::]:2121"]) {
    assert.throws(() => mappedPort(bind), /loopback/);
  }
});

test("the Oracle listener stays inside its fixture and serves synchronous test processes on loopback", async (t) => {
  const { startOracleLoopback } = require("../scripts/vendor-live/oracle-loopback.cjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-loopback-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const id = randomBytes(32).toString("hex");
  const opts = {
    PATH: dir, DOCKER_HOST: "unix:///fixture.sock", DOCKER_CONFIG: dir, DATABASE_URL: "unrelated",
  };
  await assert.rejects(startOracleLoopback(opts, id.slice(0, 12)), /fixture/);
  await assert.rejects(startOracleLoopback({ ...opts, DOCKER_HOST: "ssh://remote" }, id), /local Unix socket/);
  // Substitute only the Docker command in this unit test. Require the same
  // fixture, process user, listener and private settings on every invocation.
  fs.writeFileSync(path.join(dir, "docker"), `#!${process.execPath}
    const assert = require("node:assert/strict");
    assert.equal(process.env.DOCKER_HOST, "unix:///fixture.sock");
    assert.equal(process.env.DATABASE_URL, undefined);
    assert.deepEqual(process.argv.slice(2, 11),
      ["exec", "-i", "-u", "oracle", "${id}", "python3", "-I", "-B", "-c"]);
    assert.ok(process.argv[11].includes('("127.0.0.1", 1521)'));
    process.stdin.pipe(process.stdout);
  `, { mode: 0o700 });
  const relay = await startOracleLoopback(opts, id);
  t.after(() => relay.close());
  const consumer = `
    const socket = require("node:net").connect(Number(process.argv[1]), "127.0.0.1");
    socket.on("error", () => process.exit(2));
    process.stdin.pipe(socket);
    socket.pipe(process.stdout);
  `;
  function roundTrip() {
    const input = randomBytes(384 * 1024);
    const result = spawnSync(process.execPath, ["-e", consumer, String(relay.port)],
      { input, timeout: 8000, stdio: "pipe" });
    assert.equal(result.status, 0);
    assert.ok(result.stdout.equals(input));
  }
  roundTrip();
  roundTrip();
  await relay.close();
  const closed = spawnSync(process.execPath, ["-e", consumer, String(relay.port)], { timeout: 3000 });
  assert.equal(closed.status, 2);
});

test("the optional Oracle tmpfs requires a quiet VM, disk-free swap limits and a private data mount", () => {
  const { oracleResources, verifyOracleMemory } = require("../scripts/vendor-live/fixture.cjs");
  assert.deepEqual(oracleResources(false), ["--memory=3g"]);
  const vm = "8318976000 true true 2 0";
  const mount = "/opt/oracle/oradata:rw,nosuid,nodev,noexec,size=4608m,mode=0700,uid=54321,gid=54321";
  assert.deepEqual(oracleResources(true, vm),
    ["--memory=6912m", "--memory-swap=6912m", "--tmpfs", mount]);
  for (const sample of [
    "", "2147483648 true true 2 0", "8318976000 true true 2 1", "8318976000 false true 2 0",
    "8318976000 true false 2 0", "8318976000 true true 1 0", "8318976000 true true 2 0 extra",
  ]) assert.throws(() => oracleResources(true, sample), /quiet/);
  const live = "tmpfs\n54321:54321:700\n7247757312\n0";
  verifyOracleMemory(live);
  for (const sample of [
    live.replace("tmpfs", "overlayfs"), live.replace("700", "755"),
    live.replace("54321", "0"), live.replace("7247757312", "max"), live + "1",
  ]) assert.throws(() => verifyOracleMemory(sample), /limits/);
});

test("Oracle cleanup is idempotent after automatic removal and refuses unexpected container IDs", () => {
  const { removableFixture } = require("../scripts/vendor-live/fixture.cjs");
  const id = randomBytes(32).toString("hex");
  const other = randomBytes(32).toString("hex");
  assert.equal(removableFixture("", id), "");
  assert.equal(removableFixture(id, id), id);
  assert.equal(removableFixture(id, undefined), id);
  for (const unexpected of [other, id + "\n" + other, id.slice(0, 12), "invalid"])
    assert.throws(() => removableFixture(unexpected, id), /unexpected fixture/);
});

test("both HTTP modes must have exact counts and no skips or failures", () => {
  const { verifyComparisons } = require("../scripts/vendor-live/fixture.cjs");
  for (const engine of ["oracle", "sqlserver"]) {
    const msg = "compared 114 live HTTP responses against " + engine;
    const strict = msg + " (104 exact, 10 explicit differences, 0 historical controls) compatibility=false";
    const compat = msg + " (106 exact, 0 explicit differences, 8 historical controls) compatibility=true";
    const complete = [strict, compat].join("\n");
    verifyComparisons(engine, complete);
    for (const text of [strict, compat, complete.replace("104 exact", "103 exact"),
      complete.replace("8 historical", "7 historical"),
      complete + "\n--- SKIP: Example", complete + "\nFAIL", complete + "\n" + compat]) {
      assert.throws(() => verifyComparisons(engine, text), /HTTP comparison/);
    }
  }
});

test("generated HTTP comparisons use only the restricted login after native installation", async (t) => {
  const fixture = require("../scripts/vendor-live/fixture.cjs");
  const service = require.resolve("../scripts/vendor-live/service.cjs");
  t.after(() => { delete require.cache[service]; });
  const identities = { owner: "synthetic-installer", runtime: "synthetic-runtime" };
  const stop = new Error("comparison boundary reached");
  t.mock.method(console, "log", () => {}); // No native receipts for simulated child processes.
  for (const engine of ["sqlserver", "oracle"]) {
    const key = "KIMEPOP_TEST_" + engine.toUpperCase();
    const oracle = engine === "oracle";
    const suite = oracle ? "TestLiveOracle" : "TestLiveSQLServer";
    const child = t.mock.method(fixture, "run", (stage, cmd, args, { env }) => {
      if (stage === "Generated HTTP parity") {
        assert.equal(env[key], identities.runtime, engine + " comparison must use the runtime login");
        assert.ok(!Object.values(env).includes(identities.owner));
        throw stop;
      }
      if (stage === "Native adapter") {
        assert.equal(env[key], identities.owner);
        const cases = ["concurrent_unique_field", "large_Unicode_record", "managed_cross-pool_lock"];
        return [oracle ? "Oracle Database 23.0" : "Microsoft SQL Server 16.0", "--- PASS: " + suite + " (",
          ...cases.map((name) => "--- PASS: " + suite + "/" + name + " (")].join("\n");
      }
      assert.ok(!Object.values(env).includes(identities.owner));
      return "--- PASS: " + (stage === "Oracle runtime rollback" ? "TestLiveOracleRuntime" : "TestLiveVendorRuntime") + " (";
    });
    delete require.cache[service];
    await assert.rejects(require(service)(engine, async () => identities, ".", {}), (err) => {
      if (err !== stop) throw err;
      return true;
    });
    child.mock.restore();
  }
});
