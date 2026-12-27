// Node CLI local service commands. Opt in with KP_OPERATIONS_LIVE=1 and the
// generated SQLite dependencies on NODE_PATH for the loopback and Jest tests.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawn, spawnSync } = require("node:child_process");
const { once } = require("node:events");
const { text } = require("node:stream/consumers");
const { setTimeout: delay } = require("node:timers/promises");
const cli = require.resolve("../bin/cli");
const live = { skip: process.env.KP_OPERATIONS_LIVE !== "1", timeout: 180000 };
const commands = ["serve", "dev", "test"];

function project(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp node commands ")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, "orders");
  const env = {
    PATH: process.env.PATH,
    HOME: dir,
    TMPDIR: dir,
    PORT: "0",
    DATABASE_URL: path.join(dir, "test.sqlite"),
    LOG_LEVEL: "info",
    DB_DRIVER: "sqlite",
  };
  const run = (args, cwd = root, envOverride = {}) =>
    spawnSync(process.execPath, args, {
      cwd,
      env: { ...env, ...envOverride },
      encoding: "utf8",
      timeout: 60000,
    });
  const invoke = (...args) => run([cli, ...args], args[0] === "new" ? dir : root);
  const ok = (...args) => {
    const result = invoke(...args);
    assert.equal(result.status, 0, args[0] + " failed");
    return result.stdout;
  };
  ok("new", "orders", "--db", "sqlite");
  ok("m", "order", "-f", "code:string!,count:integer");
  const file = (name) => path.join(root, name);
  const read = (name) => fs.readFileSync(file(name), "utf8");
  const write = (name, text) => fs.writeFileSync(file(name), text);
  const rejected = (args, message, options = {}) => {
    const result = run([cli, ...args], options.cwd || root, options.env);
    assert.equal(result.status, 1, "expected refusal for " + args[0]);
    assert.match(result.stderr, message);
    assert.doesNotMatch(result.stderr, /private-fixture|node:internal|\n\s+at /);
    assert.equal(fs.existsSync(file("unexpected")), false);
  };
  return { dir, root, env, run, invoke, ok, file, read, write, rejected };
}

test("local commands preview stock entry points without installing dependencies or running hooks", (t) => {
  const p = project(t);
  for (const [cmd, body] of [
    ["serve", /node src\/index\.js/],
    ["dev", /watch.*src\/index\.js/i],
    ["test", /jest.*--runInBand/],
  ]) {
    assert.match(p.ok(cmd, "--dry-run"), body);
    assert.match(p.ok(cmd, "--help"), /--dry-run/);
    p.rejected([cmd], /install|npm ci/i);
    p.rejected([cmd, "private-fixture"], /argument|usage/i);
    p.rejected([cmd, "--dry-run", "--dry-run"], /once|usage/i);
    p.rejected([cmd, "--", "private-fixture"], /argument|usage/i);
    p.rejected([cmd, "--private-fixture"], /option|usage/i);
    p.rejected([cmd, "--dry-run"], /project|service/i, { cwd: p.dir });
  }
  assert.equal(fs.existsSync(p.file("node_modules")), false);
  assert.equal(fs.existsSync(p.env.DATABASE_URL), false);
});

test("an incomplete local install cannot fall through to parent dependencies or expose an internal stack", (t) => {
  const p = project(t);
  fs.mkdirSync(p.file("node_modules/express"), { recursive: true });
  p.write("node_modules/express/package.json", JSON.stringify({ name: "express" }));
  p.rejected(["serve"], /install|npm ci/i);
});

test("local commands reject changed commands, redirected entries and unsupported profiles before launch", (t) => {
  const p = project(t);
  const initial = p.read("package.json");
  const marker = 'require("node:fs").writeFileSync("unexpected","private-fixture");';
  for (const cmd of commands) {
    const pkg = JSON.parse(initial);
    pkg.scripts[cmd === "serve" ? "start" : cmd] = "node private-fixture.js";
    p.write("private-fixture.js", marker);
    p.write("package.json", JSON.stringify(pkg));
    p.rejected([cmd, "--dry-run"], /generated|script/i);
    p.rejected([cmd], /generated|script/i);
    p.write("package.json", initial);
    const entry = cmd === "test" ? "jest.config.js" : "src/index.js";
    const original = p.read(entry);
    p.write(entry, marker);
    p.rejected([cmd], /generated|upgrade/i);
    fs.unlinkSync(p.file(entry));
    fs.symlinkSync(p.file("private-fixture.js"), p.file(entry));
    p.rejected([cmd], /entry|generated|regular/i);
    fs.unlinkSync(p.file(entry));
    p.write(entry, original);
  }
  p.write("package.json", '{"name":"private-fixture"');
  p.rejected(["test"], /package.json|generated/i);
  p.write("package.json", initial);
  p.write(".env", "NODE_ENV=production\nDATABASE_URL=private-fixture\n");
  p.rejected(["dev"], /development/i);
  p.rejected(["test"], /production/i);
  p.write(".env", "AUTH_MODE=jwt\n");
  p.rejected(["dev"], /development|serve/i);
  p.write("src/index.js", fs.readFileSync(path.join(__dirname, "fixtures/startup-loopback.txt")));
  p.rejected(["serve"], /upgrade/i);
});

// Use the existing local installation, never npm, a network registry, or the user's
// database. Jest must be local to this project, not resolved through NODE_PATH.
function installed(p) {
  const dependencyRoot = path.resolve(require.resolve("jest/bin/jest"), "../../..");
  fs.mkdirSync(p.file("node_modules"));
  for (const name of fs.readdirSync(dependencyRoot)) {
    if (name.startsWith(".")) continue;
    const from = path.join(dependencyRoot, name),
      to = p.file("node_modules/" + name);
    if (name === "jest") fs.cpSync(from, to, { recursive: true });
    else fs.symlinkSync(from, to, "junction");
  }
  const pkg = JSON.parse(p.read("package.json"));
  // The offline test harness can split newly pinned dependencies from its
  // shared SQLite and Jest installation. Give the service a real local tree.
  for (const name of Object.keys(pkg.dependencies)) {
    const target = p.file("node_modules/" + name);
    if (fs.existsSync(target)) continue;
    const source = (process.env.NODE_PATH || "")
      .split(path.delimiter)
      .find((dir) => dir && fs.existsSync(path.join(dir, name, "package.json")));
    assert.ok(source, "Include " + name + " in the generated-service test dependencies");
    fs.symlinkSync(path.resolve(source, name), target, "junction");
  }
  // None of these hooks belong in a direct service command.
  for (const hook of ["prestart", "predev", "pretest", "poststart", "postdev", "posttest"])
    pkg.scripts[hook] = "node unexpected.cjs";
  p.write("package.json", JSON.stringify(pkg));
  p.write("nodemon.json", JSON.stringify({ exec: "node unexpected.cjs" }));
  p.write("unexpected.cjs", 'require("node:fs").writeFileSync("unexpected","hook")');
}

async function running(p, cmd, work) {
  const child = spawn(process.execPath, [cli, cmd], {
    cwd: p.root,
    env: p.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = once(child, "exit");
  const ports = [];
  let pending = "",
    stops = 0;
  child.stderr.resume();
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    const lines = (pending + chunk).split("\n");
    pending = lines.pop();
    for (const line of lines) {
      let row;
      try {
        row = JSON.parse(line);
      } catch {
        continue;
      }
      if (row.msg === "orders is listening") ports.push(row.port);
      if (row.msg === "Shutting down") stops++;
    }
  });
  async function ready(index = 0) {
    const end = Date.now() + 50000;
    while (!ports[index]) {
      if (child.exitCode !== null || child.signalCode !== null) assert.fail(cmd + " exited before listening");
      assert.ok(Date.now() < end, "server did not start");
      await delay(50);
    }
    const url = "http://127.0.0.1:" + ports[index] + "/api/v1/orders";
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).success, true);
    return url;
  }
  try {
    const url = await ready();
    const latest = (await work?.(url, ready)) || url;
    child.kill(cmd === "serve" ? "SIGTERM" : "SIGINT");
    assert.deepEqual(await exited, [0, null]);
    assert.equal(stops, ports.length, "each generated listener drains exactly once");
    assert.equal(fs.existsSync(p.file("unexpected")), false);
    await assert.rejects(fetch(latest, { signal: AbortSignal.timeout(2000) }), /fetch failed/);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    await exited;
  }
}

test(
  "serve and dev run a real SQLite API and stop, preserving rows and authored edits through an upgrade",
  live,
  async (t) => {
    const p = project(t);
    installed(p);
    assert.equal(p.run(["src/db.js", "migrate"]).status, 0);
    await running(p, "serve", async (url) => {
      const created = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: "local-order", count: 2 }),
      });
      assert.equal(created.status, 201);
      await created.arrayBuffer();
    });
    const authored = "src/modules/order/order.spec.js";
    p.write(authored, p.read(authored) + "\n// synthetic preserved edit\n");
    const original = p.read(authored);
    p.write("src/index.js", fs.readFileSync(path.join(__dirname, "fixtures/startup-loopback.txt")));
    p.rejected(["serve"], /upgrade/i);
    p.ok("upgrade", "--allow-dirty");
    assert.equal(p.read(authored), original);
    await running(p, "dev", async (url, ready) => {
      assert.match(await (await fetch(url)).text(), /local-order/);
      fs.appendFileSync(p.file("src/app.js"), "\n// reload once\n");
      const refreshed = await ready(1);
      assert.match(await (await fetch(refreshed)).text(), /local-order/);
      return refreshed;
    });
    assert.equal(p.read(authored), original);
    const blocked = p.run([cli, "serve"], p.root, { NODE_ENV: "production", AUTH_MODE: "dev" });
    assert.equal(blocked.status, 1, "a production profile must not be forced into dev");
    assert.equal(fs.existsSync(p.file("unexpected")), false);
  },
);

// Each invocation runs the generated Jest suite, and a passing one runs the
// linked contracts too. Use the console's three-minute tool limit per run.
const suiteLimit = 180000;
const liveSuites = { ...live, timeout: live.timeout + 4 * suiteLimit };
test("test runs generated Jest and linked contract tests, preserving child exit status", liveSuites, async (t) => {
  const p = project(t);
  installed(p);
  async function runSuites() {
    const child = spawn(process.execPath, [cli, "test"], {
      cwd: p.root,
      env: p.env,
      stdio: ["ignore", "pipe", "pipe"],
      timeout: suiteLimit,
      signal: t.signal,
    });
    const [[status, signal], stdout, stderr] = await Promise.all([
      once(child, "close"),
      text(child.stdout),
      text(child.stderr),
    ]);
    // A timeout also sends SIGTERM. Only accept a signal from the tested CLI.
    assert.ok(!child.killed, `The test runner stopped the CLI after ${suiteLimit} ms`);
    return { status, signal, stdout, stderr };
  }
  const { integrationFiles } = require("../gui/integrations");
  const { services, integrations } = require("./fixtures/service-links.json");
  const links = integrationFiles(
    services.map((s) => ({ ...s, runtime: "node" })),
    integrations,
    "orders",
  );
  fs.mkdirSync(p.file("integrations"));
  for (const [name, content] of Object.entries(links)) p.write(name, content);
  assert.match(p.ok("test", "--dry-run"), /node --test integrations\/client\.test\.cjs/);
  const report = await runSuites();
  assert.equal(report.status, 0);
  assert.match(report.stderr, /Tests:.*passed/);
  assert.match(report.stdout, /only this service's integrations/);
  assert.equal(fs.existsSync(p.file("unexpected")), false);
  const suite = "src/local.test.js";
  p.write(suite, 'test("intentional failure",()=>expect(false).toBe(true))');
  const failed = await runSuites();
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /intentional failure/);
  p.write(suite, 'test("controlled exit",()=>process.exit(27))');
  assert.equal((await runSuites()).status, 27);
  if (process.platform !== "win32") {
    p.write(suite, 'test("controlled signal",()=>process.kill(process.pid,"SIGTERM"))');
    assert.equal((await runSuites()).signal, "SIGTERM");
  }
  p.write("integrations/client.test.cjs", p.read("unexpected.cjs"));
  p.rejected(["test"], /integration|service link/i);
});
