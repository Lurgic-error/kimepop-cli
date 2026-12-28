// Exercise explicitly chosen, trusted local generator sources. Only the generated
// disposable services own data. A historical build never designates a release.
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const assert = require("node:assert/strict");
const { createHash, randomBytes } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const root = path.resolve(__dirname, "..");
const runtimes = ["go", "node"];
const hex = /^[a-f0-9]{64}$/;
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const digest = (file) => hash(fs.readFileSync(file));
function tree(dir) {
  const h = createHash("sha256");
  for (const name of fs.readdirSync(dir, { recursive: true }).sort()) {
    const file = path.join(dir, name);
    if (
      !fs.lstatSync(file).isFile() ||
      name.split(path.sep).some((n) => n.startsWith(".") || n === "node_modules")
    )
      continue;
    h.update(name).update("\0").update(digest(file)).update("\0");
  }
  return h.digest("hex");
}
function instant(value) {
  const timestamp = new Date(value);
  assert.equal(timestamp.toISOString(), value, "Expected a UTC timestamp from the history runner");
  return timestamp;
}
function endExclusive(start) {
  const date = new Date(start + "T00:00:00.000Z");
  assert.equal(date.toISOString().slice(0, 10), start);
  date.setUTCFullYear(date.getUTCFullYear() + 2);
  return date;
}
function validate(report) {
  assert.equal(report.format, 1);
  assert.equal(report.database, "sqlite");
  assert.ok(instant(report.started) < instant(report.finished));
  const { stages, results } = report;
  assert.ok(stages.length >= 2);
  assert.equal(new Set(stages.map((s) => s.source)).size, stages.length);
  for (const stage of stages) {
    assert.match(stage.source, hex);
    for (const runtime of runtimes) {
      assert.match(stage[runtime].version, /^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/);
      assert.match(stage[runtime].cli, hex);
    }
  }
  assert.deepEqual(
    results.map((r) => r.runtime),
    runtimes,
  );
  for (const r of results) {
    assert.equal(r.steps.length, stages.length);
    assert.match(r.authored, hex);
    assert.equal(r.restored, true);
    r.steps.forEach((s, i) => {
      assert.equal(s.source, stages[i].source);
      assert.match(s.project, hex);
      assert.equal(s.authored, r.authored);
      assert.equal(s.version, i + 1);
      for (const key of ["read", "denied", "conflict", "integrity", "preview", "regenerated"])
        assert.equal(s[key], true);
    });
  }
}
function validateDesignation(report, line, predecessors = []) {
  validate(report);
  assert.ok(Date.parse(report.started) >= Date.parse(line.start));
  assert.ok(instant(report.finished) < endExclusive(line.start), "History finished after support ended");
  for (const runtime of runtimes) {
    let previous;
    for (const stage of report.stages) {
      const version = stage[runtime].version;
      assert.match(version, /^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/);
      const parts = version.split(".").map(Number);
      assert.ok(parts.every(Number.isSafeInteger));
      if (previous) {
        const diff = parts.findIndex((p, i) => p !== previous[i]);
        assert.ok(diff >= 0 && parts[diff] > previous[diff]);
      }
      previous = parts;
    }
    assert.equal(previous.slice(0, 2).join("."), line[runtime]);
  }
  // Replaying the register years later must test the overlap at designation.
  const earlier = report.stages.slice(0, -1);
  for (const pair of predecessors) {
    if (endExclusive(pair.start).getTime() <= Date.parse(line.start)) continue;
    assert.ok(
      earlier.some((stage) => runtimes.every((runtime) => stage[runtime].version.startsWith(pair[runtime] + "."))),
      "Missing upgrade from supported predecessor Go " + pair.go + " and Node.js " + pair.node,
    );
  }
}
function run(dir, env, cli, ...args) {
  try {
    return execFileSync(cli[0], [...cli.slice(1), ...args], {
      cwd: dir,
      env,
      encoding: "utf8",
      timeout: 120000,
      stdio: "pipe",
      maxBuffer: 16 * 1024 * 1024,
    }).trim();
  } catch {
    throw Error("failed " + path.basename(cli[0]) + " " + args[0]);
  }
}
function freeze(source, stage) {
  const dir = path.join(stage, "generator");
  fs.mkdirSync(dir, { recursive: true });
  for (const name of [
    "go.mod",
    "go.sum",
    "assets.go",
    "cmd",
    "gui",
    "internal",
    "docs",
    "bin",
    "commands",
    "generators",
    "utils",
    "templates",
    "package.json",
    "package-lock.json",
    "scripts",
  ]) {
    const file = path.join(source, name);
    if (!fs.existsSync(file)) continue;
    fs.cpSync(file, path.join(dir, name), {
      recursive: true,
      filter: (p) =>
        !fs.lstatSync(p).isSymbolicLink() &&
        !path.basename(p).startsWith(".") &&
        path.basename(p) !== "node_modules",
    });
  }
  return dir;
}
async function exercise(temp, runtime, tools, stages) {
  const go = runtime === "go",
    dir = path.join(temp, runtime),
    app = path.join(dir, "ledger");
  fs.mkdirSync(dir);
  const env = {
    ...require("./verify-gui.cjs").testEnvironment(process.env, dir),
    DATABASE_URL: path.join(dir, "db.sqlite"),
    DB_DRIVER: "sqlite",
    AUTH_MODE: "jwt",
    JWT_SECRET: randomBytes(48).toString("hex"),
    NODE_ENV: "test",
    APP_ENV: "development",
    LOG_LEVEL: "silent",
    GOWORK: "off",
    GOPROXY: "off",
  };
  const stateDir = path.join(dir, "state");
  fs.mkdirSync(stateDir);
  const design = {
    name: "ledger",
    runtime,
    database: "sqlite",
    nodeDatabase: "sqlite",
    modules: [{ name: "claim" }],
  };
  let id, authored;
  const policy = path.join(
    app,
    go ? "internal/modules/claim/hooks.go" : "src/modules/claim/policies/claim.policy.js",
  );
  const steps = [];
  async function check(index, restore) {
    const host = require("../gui/operation-runtime").runtime(
      { root: app, stateDir, env: () => env },
      () => {},
      () => {},
    );
    try {
      await host.start(design, "test", new AbortController().signal, []);
      async function request(method, status, body, grant = "claim:*") {
        const token = require("jsonwebtoken").sign(
          { userId: "maker", permissions: [grant] },
          env.JWT_SECRET,
          { expiresIn: "2m" },
        );
        const r = await fetch(host.origin() + "/api/v1/claims" + (method === "POST" ? "" : "/" + id), {
          method,
          headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
          body: body && JSON.stringify(body),
          redirect: "error",
          signal: AbortSignal.timeout(10000),
        });
        assert.equal(r.status, status, method + " expected " + status + " got " + r.status);
        const result = await r.json();
        return result.data;
      }
      if (!id) {
        id = (await request("POST", 201, { quantity: 1 })).claimId;
        assert.ok(typeof id === "string" && id.length > 0);
      }
      async function read(n) {
        const r = await request("GET", 200);
        assert.equal(r.claimId, id);
        assert.equal(r.quantity, n);
        assert.equal(r.version, n);
      }
      await read(Math.max(1, index));
      await request("PATCH", 403, { quantity: 88, version: Math.max(1, index) }, "claim:read");
      if (index) await request("PATCH", 200, { quantity: index + 1, version: index });
      await read(index + 1);
      await request("PATCH", 409, { quantity: 91, version: index || 2 });
      await read(index + 1);
    } finally {
      await host.stop();
    }
    const db = require("better-sqlite3")(env.DATABASE_URL, { readonly: true, fileMustExist: true });
    try {
      assert.equal(db.pragma("integrity_check", { simple: true }), "ok");
      assert.deepEqual(db.pragma("foreign_key_check"), []);
      if (index === 0 && !restore) await db.backup(path.join(dir, "original.db"));
    } finally {
      db.close();
    }
  }
  for (const [i, tool] of tools.entries()) {
    console.log(runtime, "stage", i + 1);
    const command = (...args) => run(app, env, tool[runtime], ...args);
    if (!i) {
      run(dir, env, tool[runtime], "new", "ledger", "--db", "sqlite");
      command("m", "claim", "-f", "quantity:integer!");
      fs.appendFileSync(policy, "\n// Service-owned compatibility fixture\n");
      authored = digest(policy);
    } else {
      const before = tree(app);
      command("upgrade", "--dry-run", "--allow-dirty");
      assert.equal(tree(app), before, "preview changed generated source");
      command("upgrade", "--allow-dirty");
    }
    command("generate");
    command("doctor");
    assert.equal(digest(policy), authored);
    if (go) {
      if (!i) command("migrate", "create", "initial");
      command("migrate", "apply");
    } else run(app, env, [process.execPath], "src/db.js", "migrate");
    const project = tree(app);
    if (!i) fs.cpSync(app, path.join(dir, "old"), { recursive: true });
    await check(i, false);
    steps.push({
      source: stages[i].source,
      project,
      authored: digest(policy),
      version: i + 1,
      read: true,
      denied: true,
      conflict: true,
      integrity: true,
      preview: true,
      regenerated: true,
    });
  }
  fs.renameSync(app, path.join(dir, "upgraded"));
  fs.renameSync(path.join(dir, "old"), app);
  assert.equal(tree(app), steps[0].project);
  env.DATABASE_URL = path.join(dir, "original.db");
  await check(0, true);
  return { runtime, authored, steps, restored: true };
}
async function main([output, ...dirs]) {
  if (!output || !dirs.length || fs.existsSync(output))
    throw Error("Choose a new output and one or more earlier local source trees");
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-history-")));
  const stages = [],
    tools = [],
    started = new Date().toISOString();
  try {
    for (const [i, src] of [...dirs, root].entries()) {
      const stage = path.join(temp, "build-" + i),
        dir = freeze(src, stage);
      const env = {
        ...require("./verify-gui.cjs").testEnvironment(process.env, stage),
        GOPROXY: "off",
        GOWORK: "off",
      };
      const go = [path.join(stage, "kimepop-go")],
        node = [process.execPath, path.join(dir, "bin/cli.js")];
      run(dir, env, ["go"], "build", "-trimpath", "-mod=readonly", "-o", go[0], "./cmd/kimepop-go");
      stages.push({
        source: tree(dir),
        go: { version: JSON.parse(run(dir, env, go, "version")).version, cli: digest(go[0]) },
        node: { version: run(dir, env, node, "--version"), cli: digest(node[1]) },
      });
      tools.push({ go, node });
    }
    const results = [];
    for (const runtime of runtimes) results.push(await exercise(temp, runtime, tools, stages));
    const report = {
      format: 1,
      database: "sqlite",
      started,
      finished: new Date().toISOString(),
      stages,
      results,
    };
    validate(report);
    fs.writeFileSync(output, JSON.stringify(report, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
module.exports = { validate, validateDesignation, endExclusive };
if (require.main === module)
  main(process.argv.slice(2)).catch((e) => {
    console.error(
      "History exercise failed at",
      e.stack?.match(/support-history\.cjs:(\d+)/)?.[1],
      e.code || "check",
      /^(failed |GET |POST |PATCH )/.test(e.message) ? e.message : "",
    );
    process.exitCode = 1;
  });
