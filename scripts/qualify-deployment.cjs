// A local, synthetic deployment rehearsal. Never accept a service or database URL.
"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { spawn, execFileSync, fork } = require("node:child_process");
const { once } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");
const { randomBytes, createHash } = require("node:crypto");
const http = require("node:http"),
  https = require("node:https");
const { generate } = require("../tests/fixtures/workflow-service.cjs");
const { summarize, verifyPage, updatedQuantity } = require("./qualify-services.cjs");
const root = path.resolve(__dirname, "..");
const quiet = (cmd, args, options = {}) =>
  execFileSync(cmd, args, { cwd: root, encoding: "utf8", stdio: "pipe", timeout: 120000, ...options }).trim();
const digest = (dir) => {
  const h = createHash("sha256");
  for (const f of fs.readdirSync(dir, { recursive: true }).sort()) {
    if (!/^(?:api|go\.mod|go\.sum|package\.json|.*\.(?:m?js|go|json))$/.test(f) || f.startsWith("."))
      continue;
    const file = path.join(dir, f);
    if (!fs.lstatSync(file).isFile()) continue;
    h.update(f)
      .update("\0")
      .update(createHash("sha256").update(fs.readFileSync(file)).digest());
  }
  return h.digest("hex");
};
function verify(report) {
  assert.match(report.base, /^[a-f0-9]{40}$/);
  const expected = new Set(["go/sqlite", "go/postgres", "node/sqlite", "node/postgres"]);
  for (const r of report.services) {
    assert.ok(expected.delete(r.runtime + "/" + r.database));
    for (const k of ["previous", "candidate"]) assert.match(r[k], /^[a-f0-9]{64}$/);
    assert.equal(r.previous, r.restored);
    assert.notEqual(r.previous, r.candidate);
    for (const k of ["records", "recovered", "rolledBack"]) assert.equal(r[k], 40);
    for (const k of ["isolated", "denied", "oldKeyRejected", "tls", "crash"]) assert.equal(r[k], true);
    assert.equal(r.concurrency, 4);
    assert.equal(r.requests, 120);
    assert.deepEqual(r.routeHistory, [404, 200, 404]);
    assert.deepEqual(r.race, [200, 409, 409, 409]);
    assert.match(r.databaseVersion, /^\d+\.\d+(\.\d+)?$/);
    const stats = summarize(r.samples, 120);
    assert.deepEqual(r.latency, stats);
  }
  assert.equal(expected.size, 0);
}
async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}
async function close(server) {
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
}

const probeFile = path.join(__dirname, "qualification-probe.cjs");
const checksum = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
function commandPath(name) {
  const file = process.env.PATH.split(path.delimiter)
    .map((dir) => path.join(dir, name))
    .find((f) => {
      try {
        return fs.statSync(f).isFile() && (fs.statSync(f).mode & 0o111) !== 0;
      } catch {
        return false;
      }
    });
  return fs.realpathSync(file);
}
function instrumentation(cli) {
  return {
    version: 1,
    parallelProfiles: 4,
    probe: checksum(probeFile),
    runner: checksum(__filename),
    goCLI: checksum(cli),
    fixtures: createHash("sha256")
      .update(
        JSON.stringify([
          checksum(require.resolve("../tests/fixtures/private-postgres.cjs")),
          checksum(require.resolve("../tests/fixtures/workflow-service.cjs")),
          checksum(require.resolve("./qualify-services.cjs")),
          checksum(require.resolve("./verify-gui.cjs")),
        ]),
      )
      .digest("hex"),
    pgDump: checksum(commandPath("pg_dump")),
    pgRestore: checksum(commandPath("pg_restore")),
    postgres: checksum(path.join(process.env.KP_PRIVATE_PG_BIN, "postgres")),
    node: checksum(process.execPath),
    openssl: checksum(commandPath("openssl")),
  };
}
async function probeFailover(input, cut) {
  const observer = fork(probeFile, [], {
    env: {},
    execArgv: [],
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  const exit = once(observer, "exit");
  const timer = setTimeout(() => observer.kill("SIGKILL"), 90000);
  let stopped = false,
    result,
    failure;
  observer.on("message", async (msg) => {
    if (msg === "cut" && !stopped) {
      stopped = true;
      try {
        await cut();
        if (observer.connected) observer.send("stopped");
      } catch {
        observer.kill("SIGKILL");
      }
    } else if (msg?.result) result = msg.result;
    else if (msg?.failure) failure = msg.failure;
    else observer.kill("SIGKILL");
  });
  try {
    observer.send(input);
    const [code] = await exit;
    if (failure) throw Object.assign(Error("probe failure"), { code: "probe-" + failure });
    assert.ok(code === 0 && stopped && result);
    return result;
  } finally {
    clearTimeout(timer);
    if (observer.exitCode === null && !observer.signalCode) observer.kill("SIGKILL");
  }
}
async function exercise(runtime, database, cert, key, failover) {
  const cleanup = [],
    fixture = { after: (fn) => cleanup.unshift(fn) };
  let stage = "generate",
    child,
    exit,
    primary;
  async function stop(signal = "SIGTERM") {
    if (!child) return;
    const owned = child;
    const timer = setTimeout(() => owned.kill("SIGKILL"), 6000);
    try {
      if (owned.exitCode === null && !owned.signalCode) owned.kill(signal);
      const [, ended] = await exit;
      if (signal === "SIGKILL") assert.equal(ended, signal);
    } finally {
      clearTimeout(timer);
      child = null;
    }
  }
  try {
    const pg =
      database === "postgres" ? await require("../tests/fixtures/private-postgres.cjs")(fixture) : null;
    if (pg) await pg.sql("CREATE DATABASE kp_workflow");
    const {
      root: app,
      env,
      run,
    } = await generate(
      fixture,
      runtime,
      (m) => {
        m.statuses = [];
        m.behavior = { recordScope: "creator", storage: "relational" };
        m.fields = [m.fields[0]];
      },
      pg,
    );
    const dir = path.dirname(app),
      saved = path.join(dir, "previous"),
      backup = path.join(dir, "backup");
    const build = () => {
      if (runtime === "go") quiet("go", ["build", "-o", "api", "."], { cwd: app, env });
      else quiet(process.execPath, ["--check", "src/index.js"], { cwd: app, env });
    };
    stage = "previous build";
    run("migrate", "create", "initial");
    run("migrate", "apply");
    run("migrate", "verify");
    build();
    fs.cpSync(app, saved, { recursive: true });
    const previous = digest(saved);
    assert.equal(digest(app), previous);
    let backend,
      fallback,
      cutovers = 0;
    const proxy = https.createServer({ cert, key, minVersion: "TLSv1.2" }, (req, res) => {
      function send(target, retryable) {
        const upstream = http.request(
          {
            hostname: "127.0.0.1",
            port: target,
            path: req.url,
            method: req.method,
            headers: req.headers,
            agent: false,
          },
          (r) => {
            if (failover) r.headers["x-qualification-replica"] = target === fallback ? "2" : "1";
            res.writeHead(r.statusCode, r.headers);
            r.pipe(res);
          },
        );
        upstream.on("error", (error) => {
          if (res.headersSent) return res.destroy();
          // No application response arrived. Only the fixed GET probe can
          // retry on a refused connection. Writes are never replayed.
          if (
            retryable &&
            req.method === "GET" &&
            fallback &&
            target !== fallback &&
            error.code === "ECONNREFUSED"
          ) {
            if (backend === target) {
              backend = fallback;
              cutovers++;
            }
            return send(fallback, false);
          }
          res.writeHead(502);
          res.end();
        });
        if (retryable) req.pipe(upstream);
        else upstream.end();
      }
      send(backend, true);
    });
    const port = await listen(proxy);
    cleanup.unshift(() => close(proxy));
    function issue(userId, permissions = ["claim:*"]) {
      return require("jsonwebtoken").sign({ userId, permissions }, env.JWT_SECRET, { expiresIn: "5m" });
    }
    async function call(token, method = "GET", suffix = "", body, resource = "claims") {
      const start = performance.now();
      const result = await new Promise((resolve, reject) => {
        const req = https.request(
          {
            hostname: "127.0.0.1",
            port,
            agent: false,
            path: "/api/v1/" + resource + suffix,
            method,
            ca: cert,
            headers: { "content-type": "application/json", authorization: "Bearer " + token },
            signal: AbortSignal.timeout(10000),
          },
          (r) => {
            if (!r.socket.authorized) return reject(Error("TLS verification failed"));
            let raw = "";
            r.on("data", (c) => (raw += c));
            r.on("error", reject);
            r.on("end", () => {
              try {
                resolve({
                  status: r.statusCode,
                  ...(raw && r.statusCode !== 404 ? { body: JSON.parse(raw) } : {}),
                });
              } catch {
                reject(Error("Response format"));
              }
            });
          },
        );
        req.on("error", reject);
        req.end(body ? JSON.stringify(body) : undefined);
      });
      return { ...result, ms: performance.now() - start };
    }
    async function start(folder) {
      const reserve = http.createServer();
      backend = await listen(reserve);
      await close(reserve);
      const entry =
        'const db=require("./src/db"); db.connectDatabase().then(()=>require("./src/app").createApp().listen(+process.env.PORT,"127.0.0.1"));';
      child = spawn(
        runtime === "go" ? path.join(folder, "api") : process.execPath,
        runtime === "go" ? [] : ["-e", entry],
        {
          env: { ...env, HOST: "127.0.0.1", PORT: String(backend) },
          cwd: folder,
          stdio: "ignore",
        },
      );
      exit = once(child, "exit");
      const token = issue("owner");
      for (let i = 0; i < 600; i++) {
        if (child.exitCode !== null) throw Error("Exited");
        if ((await call(token)).status === 200) return token;
        await delay(100);
      }
      throw Error("Timeout");
    }
    stage = "previous startup";
    const probe = async () =>
      (await call(issue("owner", ["facility:*"]), "GET", "", undefined, "facilities")).status;
    const old = await start(app);
    const routeHistory = [await probe()];
    assert.equal(routeHistory[0], 404);
    const ids = new Map();
    stage = "seed and scope";
    assert.equal((await call(issue("reader", ["claim:read"]), "POST", "", { quantity: 101 })).status, 403);
    for (let i = 1; i <= 40; i++) {
      const result = await call(old, "POST", "", { quantity: i });
      assert.equal(result.status, 201);
      const r = result.body.data;
      assert.equal(r.version, 1);
      assert.equal(r.quantity, i);
      assert.ok(r.claimId);
      ids.set(r.claimId, i);
    }
    assert.equal(ids.size, 40);
    const first = ids.keys().next().value;
    const confirm = async (token, expected) => {
      const other = issue("other");
      assert.equal((await call(other)).body.meta.total, 0);
      assert.ok([403, 404].includes((await call(other, "GET", "/" + first)).status));
      const page = await call(token, "GET", "?limit=50");
      assert.equal(page.status, 200);
      assert.equal(page.body.meta.total, 40);
      assert.equal(page.body.data.length, 40);
      assert.deepEqual(new Map(page.body.data.map((r) => [r.claimId, r.quantity])), expected);
      return page.body.data.length;
    };
    await confirm(old, ids);
    await stop();
    stage = "backup";
    const tools = (exe, args, databaseName) => {
      const u = new URL(pg.uri(databaseName));
      quiet(exe, args, {
        env: {
          PATH: process.env.PATH,
          PGHOST: u.hostname,
          PGPORT: u.port,
          PGDATABASE: databaseName,
          PGUSER: u.username,
          PGPASSWORD: u.password,
        },
      });
    };
    let databaseVersion;
    if (pg) {
      databaseVersion = pg.version.split(" ").at(-1);
      tools("pg_dump", ["-Fc", "-f", backup], "kp_workflow");
    } else {
      const db = require("better-sqlite3")(env.DATABASE_URL, { readonly: true });
      try {
        databaseVersion = require("./qualify-services.cjs").sqliteVersion(env.DATABASE_URL);
        await db.backup(backup);
      } finally {
        db.close();
      }
    }
    const backupHash = failover && checksum(backup);
    stage = "candidate migration";
    run("m", "facility", "-f", "title:string!");
    run("generate");
    run("migrate", "create", "facility");
    run("migrate", "apply");
    run("migrate", "verify");
    build();
    const candidate = digest(app);
    assert.notEqual(previous, candidate);
    env.JWT_SECRET = randomBytes(48).toString("hex");
    stage = "candidate startup";
    const token = await start(app);
    routeHistory.push(await probe());
    assert.equal(routeHistory[1], 200);
    assert.equal((await call(old)).status, 401);
    await confirm(token, ids);
    stage = "parallel reads";
    const samples = [];
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        for (let i = 0; i < 30; i++) {
          const page = await call(token, "GET", "?limit=25");
          assert.equal(page.status, 200);
          assert.equal(page.body.meta.total, 40);
          verifyPage(page.body.data, ids, 25);
          samples.push(page.ms);
        }
      }),
    );
    stage = "concurrent changes";
    const edits = await Promise.all(
      [51, 52, 53, 54].map((quantity) => call(token, "PATCH", "/" + first, { quantity, version: 1 })),
    );
    const race = edits.map((r) => r.status).sort();
    assert.deepEqual(race, [200, 409, 409, 409]);
    const current = new Map(ids);
    current.set(
      first,
      updatedQuantity(
        edits.map((r) => ({ code: r.status, data: r.body.data })),
        first,
        [51, 52, 53, 54],
      ),
    );
    let drill;
    if (failover) {
      stage = "standby";
      primary = { child, exit, backend };
      child = null;
      const standbyToken = await start(app);
      await confirm(standbyToken, current);
      fallback = backend;
      backend = primary.backend;
      const standby = digest(app);
      assert.equal(standby, candidate);
      const expected = [...current].map(([id, n]) => [id, [n, id === first ? 2 : 1]]);
      stage = "failover";
      const result = await probeFailover(
        {
          port,
          cert: cert.toString(),
          owner: token,
          retired: old,
          reader: issue("reader", ["claim:read"]),
          other: issue("other"),
          expected,
        },
        async () => {
          assert.equal(primary.child.exitCode, null);
          assert.ok(primary.child.kill("SIGKILL"));
          const [, signal] = await primary.exit;
          assert.equal(signal, "SIGKILL");
          primary = null;
        },
      );
      assert.equal(primary, null);
      assert.equal(backend, fallback);
      assert.equal(cutovers, 1);
      const onlineVersion = (await call(token, "GET", "/" + first)).body.data.version;
      assert.equal(onlineVersion, 2);
      await confirm(standbyToken, current);
      drill = { ...result, killed: true, cutovers, onlineVersion, standby, backup: backupHash };
      fallback = undefined;
      await stop();
    } else await stop("SIGKILL");
    stage = "crash recovery";
    if (pg) pg.restart();
    const recovered = await confirm(await start(app), current);
    assert.equal((await call(token, "GET", "/" + first)).body.data.version, 2);
    await stop();
    stage = "restore previous database";
    if (drill) {
      drill.beforeRestore = checksum(backup);
      assert.equal(drill.beforeRestore, drill.backup);
    }
    if (pg) {
      await pg.sql("CREATE DATABASE kp_recovery");
      tools("pg_restore", ["-d", "kp_recovery", "--exit-on-error", backup], "kp_recovery");
      env.DATABASE_URL = pg.uri("kp_recovery");
    } else {
      env.DATABASE_URL = path.join(dir, "recovery.db");
      fs.copyFileSync(backup, env.DATABASE_URL, fs.constants.COPYFILE_EXCL);
    }
    stage = "previous source verification";
    const restored = digest(saved);
    assert.equal(restored, previous);
    stage = "rollback verification";
    const rollback = await start(saved);
    routeHistory.push(await probe());
    assert.equal(routeHistory[2], 404);
    const rolledBack = await confirm(rollback, ids);
    assert.equal((await call(rollback, "GET", "/" + first)).body.data.version, 1);
    await stop();
    return {
      runtime,
      database,
      previous,
      ...(drill ? { drill } : {}),
      candidate,
      restored,
      records: ids.size,
      recovered,
      rolledBack,
      databaseVersion,
      concurrency: 4,
      routeHistory,
      requests: samples.length,
      latency: summarize(samples, 120),
      samples,
      race,
      crash: true,
      oldKeyRejected: true,
      isolated: true,
      denied: true,
      tls: true,
    };
  } catch (e) {
    const line = e.stack?.match(/qualify-deployment\.cjs:(\d+)/)?.[1];
    throw Error([runtime, database, stage, e.code || "failure", line].join(" "));
  } finally {
    if (primary) {
      primary.child.kill("SIGKILL");
      await primary.exit;
    }
    await stop();
    for (const f of cleanup) await f();
  }
}
// Keep the four independent local profiles from blocking one another's
// HTTPS proxies during migrations, builds and database restarts.
const { Worker, isMainThread, workerData, parentPort } = require("node:worker_threads");
function separateProfile(runtime, database, temp) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(__filename, { workerData: { profile: true, runtime, database, temp } });
    let result;
    worker.on("message", (value) => {
      result = value;
    });
    worker.on("error", () => reject(Error(runtime + " " + database + " worker failed")));
    worker.on("exit", (code) => {
      if (code !== 0 || !result?.row)
        return reject(Error(result?.failure || runtime + " " + database + " incomplete"));
      console.log(runtime, database, result.row.recovered, result.row.rolledBack);
      resolve(result.row);
    });
  });
}
async function run({ failover = false } = {}) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-qualify-"));
  const old = process.env.KIMEPOP_GUI_TEST_GO;
  try {
    const report = {
      base: quiet("git", ["rev-parse", "HEAD"]),
      modified: !!quiet("git", ["status", "--porcelain"]),
      started: new Date().toISOString(),
      go: quiet("go", ["version"]),
      node: process.version,
      services: [],
    };
    process.env.KIMEPOP_GUI_TEST_GO = path.join(temp, "kimepop-go");
    quiet("go", ["build", "-o", process.env.KIMEPOP_GUI_TEST_GO, "./cmd/kimepop-go"]);
    quiet(
      "openssl",
      [
        "req",
        "-x509",
        "-nodes",
        "-newkey",
        "rsa:2048",
        "-days",
        "1",
        "-subj",
        "/CN=Kimepop local fixture",
        "-addext",
        "subjectAltName=IP:127.0.0.1",
        "-out",
        "cert.pem",
        "-keyout",
        "key.pem",
      ],
      { cwd: temp },
    );
    if (failover) {
      report.failover = instrumentation(process.env.KIMEPOP_GUI_TEST_GO);
      const settled = await Promise.allSettled(
        ["sqlite", "postgres"].flatMap((database) =>
          ["go", "node"].map((runtime) => separateProfile(runtime, database, temp)),
        ),
      );
      for (const result of settled) {
        if (result.status === "rejected") throw result.reason;
        report.services.push(result.value);
      }
    } else
      for (const database of ["sqlite", "postgres"])
        for (const runtime of ["go", "node"]) {
          const row = await exercise(
            runtime,
            database,
            fs.readFileSync(path.join(temp, "cert.pem")),
            fs.readFileSync(path.join(temp, "key.pem")),
            failover,
          );
          report.services.push(row);
          console.log(runtime, database, row.recovered, row.rolledBack);
        }
    report.finished = new Date().toISOString();
    verify(report);
    if (failover) {
      assert.deepEqual(instrumentation(process.env.KIMEPOP_GUI_TEST_GO), report.failover);
      require(probeFile).verifyFailover(report);
    }
    return report;
  } finally {
    if (old) process.env.KIMEPOP_GUI_TEST_GO = old;
    else delete process.env.KIMEPOP_GUI_TEST_GO;
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
module.exports = { run, verify };
if (!isMainThread && require.main === module && workerData?.profile) {
  const { runtime, database, temp } = workerData;
  assert.ok(["go", "node"].includes(runtime) && ["sqlite", "postgres"].includes(database));
  exercise(
    runtime,
    database,
    fs.readFileSync(path.join(temp, "cert.pem")),
    fs.readFileSync(path.join(temp, "key.pem")),
    true,
  ).then(
    (row) => parentPort.postMessage({ row }),
    (error) => parentPort.postMessage({ failure: error.message }),
  );
} else if (require.main === module) {
  const failover = process.argv[2] === "--failover";
  const file = process.argv[failover ? 3 : 2];
  if (!file || fs.existsSync(file)) throw Error("Choose a new evidence path.");
  run({ failover })
    .then((r) => fs.writeFileSync(file, JSON.stringify(r, null, 2) + "\n", { flag: "wx", mode: 0o600 }))
    .catch((e) => {
      console.error(
        /^(go|node) (sqlite|postgres) /.test(e.message)
          ? e.message
          : "Local qualification failed at " +
              (e.stack?.match(/qualify-deployment\.cjs:(\d+)/)?.[1] ?? "startup"),
      );
      process.exitCode = 1;
    });
}
