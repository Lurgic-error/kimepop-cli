// Vendor database checks run against private test fixtures only. Do not
// inherit service settings, production connections or registry credentials.
const { spawnSync } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: wait } = require("node:timers/promises");

const oracleImage = "container-registry.oracle.com/database/free@sha256:385337c62bf9f826f84eced4f3a6f4fc06192c845cacf40193bc19566a95a14d";
const hex = (n) => randomBytes(n).toString("hex");
class GateFailure extends Error {}
function check(ok, stage) {
  if (!ok) throw new GateFailure(stage);
}
function childEnvironment(input) {
  const env = { GOPROXY: "off", GOENV: "off", GOWORK: "off", GOTOOLCHAIN: "local",
    GOFLAGS: "-p=1 -mod=readonly", GOMAXPROCS: "2", GOTELEMETRY: "off" };
  for (const key of ["PATH", "HOME", "GOMODCACHE", "GOCACHE", "TMPDIR", "LANG"]) {
    if (input[key]) env[key] = input[key];
  }
  return env;
}

// Keep command logs in memory. Neither connection strings nor synthetic
// identities belong in a public test receipt.
function run(stage, cmd, args, { expectFailure, ...options }) {
  const result = spawnSync(cmd, args, {
    stdio: "pipe", encoding: "utf8", timeout: 180000, maxBuffer: 8 * 1024 * 1024, ...options,
  });
  const log = result.stdout + "\n" + result.stderr;
  if (expectFailure) {
    check(result.status > 0 && !result.error && !result.signal && expectFailure.test(log),
      stage + " did not return the expected refusal");
    return;
  }
  if (result.status !== 0) {
    const codes = log.match(/\b(?:ORA|SP2)-\d{4,5}\b/g);
    const lines = [...log.matchAll(/\b([a-z_]+_test\.go:\d+):/g)].map((m) => m[1]);
    const locations = [...new Set([...(codes || []), ...lines])];
    const detail = locations.length ? " (" + locations.slice(0, 5).join(", ") + ")" : "";
    throw new GateFailure(stage + detail + (result.error?.code === "ETIMEDOUT" ? " timed out" : " failed"));
  }
  return result.stdout.trim();
}

function sqlServerFixture(file) {
  // Only the operator of an authorized local SQL Server test host supplies
  // this one-use descriptor. The host, TLS options and login names are fixed.
  const invalid = "Invalid SQL Server fixture";
  const privateFile = "Expected an owned private regular file";
  let descriptor;
  try {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const st = fs.fstatSync(fd);
      check(st.isFile() && st.nlink === 1 && st.uid === process.getuid() && (st.mode & 0o077) === 0, privateFile);
      check(st.size > 0 && st.size <= 4096, invalid);
      descriptor = fs.readFileSync(fd, "utf8");
    } finally { fs.closeSync(fd); }
  } catch (err) {
    if (err instanceof GateFailure) throw err;
    throw new GateFailure(privateFile);
  }
  let data;
  try { data = JSON.parse(descriptor); } catch { throw new GateFailure(invalid); }
  check(data && Object.keys(data).sort().join() === "database,ownerPassword,port,runtimePassword", invalid);
  // This descriptor is flat. Count members before JSON.parse's last-value
  // choice can hide any duplicate database, port or identity.
  check(descriptor.match(/"(?:[^"\\]|\\.)*"\s*:/gu)?.length === 4, invalid);
  const { database, port, ownerPassword, runtimePassword } = data;
  check(typeof database === "string" && /^kpvendor_[0-9a-f]{16}$/.test(database), invalid);
  check(Number.isInteger(port) && port > 1023 && port <= 65535, invalid);
  check([ownerPassword, runtimePassword].every((p) => typeof p === "string" && /^[a-zA-Z0-9_-]{32,96}$/.test(p))
    && ownerPassword !== runtimePassword, invalid);
  const uri = (kind, password) => "sqlserver://" + kind + "_" + database.slice(9) + ":" + password +
    "@127.0.0.1:" + port + "?database=" + database + "&encrypt=true";
  return { owner: uri("kpowner", ownerPassword), runtime: uri("kpruntime", runtimePassword) };
}

function socketPath(socket) {
  check(/^unix:\/\/\/[^\s]+$/.test(socket), "Expected a local Unix socket");
  return socket;
}

function mappedPort(bind) {
  const port = Number(/^127\.0\.0\.1:(\d+)$/.exec(bind)?.[1]);
  check(port >= 1024 && port <= 65535, "Expected one loopback port");
  return port;
}

function verifyComparisons(engine, output) {
  const prefix = "compared 114 live HTTP responses against " + engine;
  const lines = output.split("\n").filter((s) => s.includes("compared "));
  check(!/^\s*(?:--- (?:FAIL|SKIP):|FAIL\b)/m.test(output) && lines.length === 2 &&
    lines[0].endsWith(prefix + " (104 exact, 10 explicit differences, 0 historical controls) compatibility=false") &&
    lines[1].endsWith(prefix + " (106 exact, 0 explicit differences, 8 historical controls) compatibility=true"), "Incomplete HTTP comparison");
}

// Optional low-disk fixture. The Lite data files and seed clone share
// memory with the instance. Avoid competing with other active containers.
function oracleResources(tmpfs, capacity) {
  if (!tmpfs) return ["--memory=3g"];
  const bytes = /^(\d+) true true 2 0$/.exec(capacity)?.[1];
  check(Number(bytes) >= 7680 * 1024 * 1024,
    "Oracle tmpfs requires a quiet local VM with 7.5 GiB, cgroup v2 and memory and swap limits");
  return ["--memory=6912m", "--memory-swap=6912m", "--tmpfs",
    "/opt/oracle/oradata:rw,nosuid,nodev,noexec,size=4608m,mode=0700,uid=54321,gid=54321"];
}

function verifyOracleMemory(settings) {
  check(settings === "tmpfs\n54321:54321:700\n7247757312\n0",
    "Oracle data mount, ownership or resource limits do not match");
}

function removableFixture(matches, started) {
  if (!matches) return "";
  check(/^[0-9a-f]{64}$/.test(matches) && (!started || started === matches),
    "Refusing to remove an unexpected fixture");
  return matches;
}

// This fixture never pulls images, supplies license flags or accepts a
// pre-existing connection. Use an approved local copy of the pinned image.
async function withOracle(env, dir, exercise, tmpfs = false) {
  const raw = process.env.DOCKER_HOST || run("Docker context", "docker",
    ["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"], { env });
  const local = { ...env, DOCKER_HOST: socketPath(raw), DOCKER_CONFIG: path.join(dir, ".docker") };
  fs.mkdirSync(local.DOCKER_CONFIG, { mode: 0o700 });
  const docker = (stage, args, input) => run(stage, "docker", args, { env: local, input, timeout: 60000 });
  const arch = docker("Docker architecture", ["info", "--format", "{{.Architecture}}"]);
  check(["aarch64", "arm64"].includes(arch) && process.arch === "arm64", "Expected native arm64 Oracle host");
  check(docker("Pinned Oracle Free Lite image", ["image", "inspect", "--format", "{{.Os}}/{{.Architecture}}",
    oracleImage]) === "linux/arm64", "Expected Linux arm64 Oracle Free Lite");
  const resources = oracleResources(tmpfs, tmpfs && docker("Docker capacity", ["info", "--format",
    "{{.MemTotal}} {{.MemoryLimit}} {{.SwapLimit}} {{.CgroupVersion}} {{.ContainersRunning}}"]));
  const tag = "kpvendor-" + hex(10);
  const network = docker("Private network", ["network", "create", "--internal", "--label", "kp.fixture=" + tag, tag]);
  check(/^[0-9a-f]{64}$/.test(network), "Unrecognized Docker network");
  let container, relay;
  const remaining = () => removableFixture(docker("Oracle fixture state",
    ["ps", "-aq", "--no-trunc", "--filter", "label=kp.fixture=" + tag]), container);
  try {
    check(docker("Test network isolation", ["network", "inspect", "--format", "{{.Internal}}", network]) === "true",
      "Expected an internal database network");
    const id = docker("Start Oracle Free Lite", [
      "run", "--rm", "-d", "--pull=never", "--platform=linux/arm64", ...resources, "--cpus=2",
      "--label", "kp.fixture=" + tag, "--name", tag, "--network", network,
      "--log-driver=none", oracleImage,
    ]);
    check(/^[0-9a-f]{64}$/.test(id), "Unrecognized Oracle container");
    container = id;
    check(docker("Oracle port exposure", ["inspect", "--format", "{{len .HostConfig.PortBindings}}", id]) === "0",
      "Unexpected published Oracle port");
    if (tmpfs) {
      verifyOracleMemory(docker("Oracle resource check", ["exec", "-u", "oracle", id, "sh", "-ec",
        'stat -f -c %T /opt/oracle/oradata; stat -c %u:%g:%a /opt/oracle/oradata; ' +
        'cat /sys/fs/cgroup/memory.max /sys/fs/cgroup/memory.swap.max']));
      console.log("PASS Oracle private tmpfs, owner-only mount, enforced cgroup and zero swap");
    }
    // Authenticate as the OS user in this disposable container. SQL and
    // fresh test passwords go through stdin, never through command arguments.
    const sql = (sqlText) => docker("Oracle bootstrap", ["exec", "-i", "-u", "oracle", id, "sh", "-c",
      'exec "$ORACLE_HOME/bin/sqlplus" -L -s "/ as sysdba"'],
      "whenever oserror exit failure\nwhenever sqlerror exit failure\nset heading off pages 0 feedback off echo off verify off define off\n" +
      "alter session set container=FREEPDB1;\n" + sqlText + "\nexit success\n");
    let ready = false;
    for (let attempt = 0; attempt < 120; attempt++) {
      try {
        // The image reopens the PDB during initialization. A single open
        // observation alone can race that restart and fail the first DDL.
        const health = docker("Oracle health", ["inspect", "--format", "{{.State.Health.Status}}", id]);
        ready = health === "healthy" &&
          sql("select open_mode from v$pdbs where name='FREEPDB1';") === "READ WRITE";
        if (ready) break;
      } catch (err) {
        if (!(err instanceof GateFailure)) throw err;
        if (attempt % 5 === 0) check(remaining(), "Oracle exited before opening its pluggable database");
      }
      await wait(1500);
    }
    check(ready, "Oracle did not open its private pluggable database");
    const version = sql("select version_full from v$instance;");
    check(/^\d+(\.\d+){2,5}$/.test(version), "Oracle version unavailable");
    console.log("Oracle Free Lite " + version + " · linux/arm64 · " + oracleImage);
    // Free Lite has no USERS tablespace. Isolate both fixtures from the
    // system tablespace and bound disk use even on the in-memory mount.
    sql("create tablespace KPVENDOR datafile '/opt/oracle/oradata/kpvendor.dbf' size 96M autoextend off;");
    relay = await require("./oracle-loopback.cjs").startOracleLoopback(local, id);
    await exercise(async () => {
      const suffix = hex(8).toUpperCase();
      const owner = "KPO" + suffix;
      const runtime = "KPR" + suffix;
      const ownerPassword = "Ab4" + hex(12);
      const runtimePassword = "Bc5" + hex(12);
      sql([
        'create user ' + owner + ' identified by "' + ownerPassword +
          '" default tablespace KPVENDOR quota 48M on KPVENDOR;',
        'grant create session, create table to ' + owner + ';',
        'create user ' + runtime + ' identified by "' + runtimePassword + '" default tablespace KPVENDOR;',
        'grant create session to ' + runtime + ';',
      ].join("\n"));
      const uri = (name, password) => "oracle://" + name + ":" + password + "@127.0.0.1:" + relay.port + "/FREEPDB1";
      return {
        owner: uri(owner, ownerPassword),
        runtime: uri(runtime, runtimePassword),
        grant() {
          sql([
            "grant select,insert,update,delete on " + owner + ".kp_documents to " + runtime + ";",
            "create trigger " + runtime + ".kp_login after logon on " + runtime + ".schema",
            "begin execute immediate 'alter session set current_schema=" + owner + "'; end;",
            "/",
          ].join("\n"));
        },
      };
    });
  } finally {
    await relay?.close();
    try {
      // A start can fail before the daemon returns an ID. Conversely, --rm
      // may already have removed it. Only act on this attempt's label.
      const id = remaining();
      if (id) docker("Remove test Oracle database", ["rm", "-fv", id]);
    } finally {
      docker("Remove private network", ["network", "rm", network]);
    }
  }
}

module.exports = { GateFailure, check, run, childEnvironment, sqlServerFixture, socketPath, mappedPort,
  verifyComparisons, oracleResources, verifyOracleMemory, removableFixture, withOracle };
