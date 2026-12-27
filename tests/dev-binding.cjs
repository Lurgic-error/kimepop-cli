// Run with a generated SQLite project's dependencies on NODE_PATH.
const test = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { execFileSync, fork } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { hashContent, readState } = require("../utils/state");

const startup = "src/index.js";
const loopback = fs.readFileSync(path.join(__dirname, "fixtures/startup-loopback.txt"), "utf8");
const oldest = fs.readFileSync(path.join(__dirname, "fixtures/project-3.2.0", startup), "utf8");
const previous = oldest.replace("    logger.info(", "    const { port } = server.address();\n    logger.info(")
  .replace("port: config.app.port,", "port,").replace("${config.app.port}", "${port}");

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-dev-binding-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, "demo");
  const file = path.join(root, startup);
  const env = { PATH: process.env.PATH, NODE_PATH: process.env.NODE_PATH, PORT: "0",
    DB_DRIVER: "sqlite", DATABASE_URL: path.join(dir, "demo.db") };
  function cli(...args) {
    return execFileSync(process.execPath, [require.resolve("../bin/cli.js"), ...args], {
      cwd: args[0] === "new" ? dir : root, env, stdio: "pipe", encoding: "utf8",
    });
  }
  cli("new", "demo", "--db", "sqlite");
  cli("m", "item", "--fields", "name:string!");
  const guard = path.join(dir, "listen.cjs");
  // Observe the actual listener. Never let a failing dev regression or a
  // production configuration open a public socket in the test environment.
  fs.writeFileSync(guard, `
    const { Server } = require("node:net");
    const listen = Server.prototype.listen;
    Server.prototype.listen = function (port, host) {
      if (host !== "127.0.0.1") {
        process.send({ blocked: true, wildcard: typeof host !== "string" });
        return this;
      }
      this.once("listening", () => process.send({ bound: this.address() }));
      return listen.apply(this, arguments);
    };
  `);
  async function start(settings, check) {
    const child = fork(startup, [], {
      cwd: root, env: { ...env, ...settings }, execArgv: ["--require", guard], silent: true,
    });
    const exited = once(child, "exit");
    const timer = setTimeout(() => child.kill("SIGKILL"), 60000);
    let log = "";
    for (const stream of [child.stdout,child.stderr]) stream.on("data",chunk=>{log+=chunk});
    try {
      const [message] = await Promise.race([once(child, "message"), exited.then(([code]) => [{ code }])]);
      await check(message,child,exited,()=>log);
    } finally {
      child.kill();
      await exited;
      clearTimeout(timer);
    }
  }
  function migrate() {
    execFileSync(process.execPath, ["src/db.js", "migrate"], { cwd: root, env, stdio: "pipe" });
  }
  return { root, file, cli, migrate, start, read: () => fs.readFileSync(file, "utf8") };
}

async function local({ bound }) {
  assert.equal(bound?.address, "127.0.0.1", "development auth must be loopback-only");
  assert.ok(bound.port > 0);
  const res = await fetch(`http://127.0.0.1:${bound.port}/api/v1/items`, { signal: AbortSignal.timeout(5000) });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).success, true);
}

test("direct generated development startup serves the API only on loopback even with a wildcard HOST", async (t) => {
  const app = fixture(t);
  app.migrate();
  await app.start({}, local);
  await app.start({ HOST: "0.0.0.0", NODE_ENV: "test", AUTH_MODE: "dev" }, local);
});

test("production keeps its JWT listener policy and refuses the development actor", async (t) => {
  const app = fixture(t);
  app.migrate();
  const production = { NODE_ENV: "production", JWT_SECRET: randomBytes(48).toString("hex") };
  await app.start({ ...production, AUTH_MODE: "jwt" }, (result) => {
    assert.deepEqual(result, { blocked: true, wildcard: true });
  });
  await app.start({ ...production, AUTH_MODE: "dev" }, (result) => {
    assert.notEqual(result.code, 0);
    assert.ok(Number.isInteger(result.code));
  });
});

test("a generated listener closes its database once even on repeated shutdown signals",{
  skip: process.platform === "win32",
}, async t=>{
  const app=fixture(t);
  app.migrate();
  const flag=path.join(app.root,"closed");
  fs.appendFileSync(path.join(app.root,"src/db.js"), `
    module.exports.disconnectDatabase=async()=>{
      require("node:fs").appendFileSync("closed","x");
      process.send({closing:true});
      await new Promise(resolve=>setTimeout(resolve,400));
    };
  `);
  await app.start({}, async (message,child,exit)=>{
    assert.ok(message.bound);
    const closing=once(child,"message");
    child.kill("SIGTERM");
    assert.deepEqual((await closing)[0],{closing:true});
    child.kill("SIGINT");
    assert.deepEqual(await exit,[0,null]);
    assert.equal(fs.readFileSync(flag,"utf8"),"x");
  });
});

test("a stalled disconnect cannot silently exit with success and a failed start omits driver details",{
  skip: process.platform === "win32",timeout:90000,
},async t=>{
  const app=fixture(t);
  app.migrate();
  const db=path.join(app.root,"src/db.js");
  fs.appendFileSync(db,'\nmodule.exports.disconnectDatabase=()=>new Promise(()=>{});\n');
  await app.start({},async (message,child,exit)=>{
    assert.ok(message.bound);
    child.kill("SIGTERM");
    assert.deepEqual(await exit,[1,null]);
  });
  fs.appendFileSync(db,'\nmodule.exports.connectDatabase=async()=>{throw Error("synthetic-driver-details")};\n');
  await app.start({},({code},child,exit,readLog)=>{
    assert.equal(code,1);
    const output=readLog();
    assert.ok(output.includes("Failed to start"));
    assert.ok(!output.includes("synthetic-driver-details"));
  });
});

for (const [version, original] of [["3.2", oldest], ["ephemeral port", previous], ["loopback",loopback]]) {
  test(`upgrade previews and safely replaces the stock ${version} listener`, async (t) => {
    const app = fixture(t);
    const legacy = original.replace(/\r?\n/g, "\r\n");
    fs.writeFileSync(app.file, legacy);
    assert.match(app.cli("upgrade", "--dry-run"), /would update.*src\/index\.js/);
    assert.equal(app.read(), legacy);
    assert.match(app.cli("upgrade", "--allow-dirty"), /updated.*src\/index\.js/);
    const after = app.read();
    assert.notEqual(after, legacy);
    assert.ok(!after.replaceAll("\r\n", "").includes("\n"));
    assert.equal(readState(app.root).authored[startup], hashContent(after));
    app.migrate();
    await app.start({}, local);
    assert.doesNotMatch(app.cli("upgrade", "--dry-run"), /src\/index\.js/);
    assert.equal(app.read(), after);
  });
}

test("upgrade explains manual loopback binding and preserves edited startup files and links", (t) => {
  const app = fixture(t);
  const linked = path.join(app.root, "custom.js");
  fs.writeFileSync(linked, previous);
  const edited = previous + "\n// Application startup hook\n";
  fs.writeFileSync(app.file, edited);
  function manual() {
    const preview = app.cli("upgrade", "--dry-run");
    assert.match(preview, /manual.*src\/index\.js.*127\.0\.0\.1/);
    assert.doesNotMatch(preview, /would update.*src\/index\.js/);
    const report = app.cli("upgrade", "--allow-dirty");
    assert.match(report, /manual.*src\/index\.js.*127\.0\.0\.1/);
    assert.equal(fs.readFileSync(linked, "utf8"), previous);
  }
  manual();
  assert.equal(app.read(), edited);
  app.cli("generate");
  assert.equal(app.read(), edited);
  fs.unlinkSync(app.file);
  fs.linkSync(linked, app.file);
  manual();
  assert.equal(fs.statSync(linked).nlink, 2);
  fs.unlinkSync(app.file);
  fs.symlinkSync("../custom.js", app.file);
  manual();
  assert.ok(fs.lstatSync(app.file).isSymbolicLink());
});
