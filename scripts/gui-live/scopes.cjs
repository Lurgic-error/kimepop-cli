// Both the local browser release tests and the opt-in isolated database runner
// exercise the same fresh project, reviewed design and generated HTTP API.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { spawnSync, spawn } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const { cfg, db, port, wait } = require("./env.cjs");

async function runScopeCase(t, runtime, drivers, network = false) {
  if (
    network &&
    (process.env.KP_LIVE_FIXTURE !== "1" ||
      process.cwd() !== __dirname ||
      !/^kpguide[0-9a-f]{8}$/.test(cfg.tag) ||
      !process.env.R ||
      !process.env.KIMEPOP_GO)
  )
    throw Error("Use the isolated verification runner");
  const repo = network ? process.env.R : path.resolve(__dirname, "../..");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-scope-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const cli = runtime === "go" ? [process.env.KIMEPOP_GO] : [process.execPath, path.join(repo, "bin/cli.js")];
  for (const driver of drivers) {
    const name = "catalog" + driver,
      root = path.join(tmp, name);
    const env = network
      ? db(runtime, driver, "kpscope" + randomBytes(6).toString("hex"), true)
      : {
          ...process.env,
          AUTH_MODE: "dev",
          APP_ENV: "development",
          NODE_ENV: "test",
          LOG_LEVEL: "silent",
          DB_DRIVER: driver,
          DATABASE_URL: path.join(root, "service.db"),
          KIMEPOP_MIGRATION_ACTOR: "fixture",
        };
    env.KIMEPOP_GUI_HOME = path.join(tmp, "private");
    const run = (cwd, cmd, ...args) => {
      const result = spawnSync(cmd, args, { cwd, env, stdio: "pipe", timeout: 120000 });
      // Do not forward child streams or arguments, which can include private connection details.
      const phase = cmd === "go" ? "build" : args[cli.length - 1];
      assert.equal(result.status, 0, runtime + " " + driver + " " + phase);
    };
    const exec = (...args) => run(root, ...cli, ...args);
    run(tmp, ...cli, "new", name, "--db", driver);
    const fields =
      "name:string!,serial:sequence(gapless,reserveUntil:issued,voidOn:cancelled),branch:string!,enabled:boolean,stock:integer,due:dateOnly";
    const options = {
      serial: {
        scope: "branch",
        format: "INV-{scope}-{fiscalYear}-{number}",
        fiscalMonth: 7,
        width: 4,
        start: 9,
      },
      branch: { updatable: false, pattern: "^[A-Z0-9_-]+$" },
      enabled: { default: false },
      stock: { default: 0, min: 0, max: 0 },
      due: { dynamicDefault: "today" },
    };
    exec(
      "m",
      "ticket",
      "-f",
      fields,
      "--statuses",
      "draft,issued,cancelled,archived",
      "--field-options",
      JSON.stringify(options),
    );
    const host = require(path.join(repo, "gui/project"))(root, cli);
    t.after(() => host.console.close());
    const mod = host.read().design.modules[0];
    assert.equal(mod.fields.find((f) => f.name === "branch").immutable, true);
    for (const [name, settings] of Object.entries(options))
      assert.deepEqual(mod.fields.find((f) => f.name === name).options, settings, driver + " " + name);
    if (!network && driver !== "sqlite") continue;
    exec("migrate", "create", "baseline");
    exec("migrate", "apply");
    const go = runtime === "go",
      bin = path.join(tmp, "api");
    if (go) run(root, "go", "build", "-p", "1", "-o", bin, ".");
    const listen = await port(),
      url = "http://127.0.0.1:" + listen;
    const proc = spawn(
      go ? bin : process.execPath,
      go
        ? []
        : [
            "-e",
            "(async()=>{await require('./src/db').connectDatabase();require('./src/app').createApp().listen(Number(process.env.PORT),'127.0.0.1')})()",
          ],
      { cwd: root, env: { ...env, HOST: "127.0.0.1", PORT: String(listen) }, stdio: "ignore" },
    );
    try {
      let up = false;
      for (let i = 0; i < 150 && proc.exitCode === null; i++) {
        try {
          if ((await fetch(url + "/health", { signal: AbortSignal.timeout(900) })).ok) {
            up = true;
            break;
          }
        } catch {}
        await wait(100);
      }
      assert.ok(up, "generated service started");
      const request = async (method, suffix, body, expected) => {
        const r = await fetch(url + "/api/v1/tickets" + suffix, {
          method,
          body: JSON.stringify(body),
          headers: { "content-type": "application/json" },
          signal: AbortSignal.timeout(5000),
        });
        assert.ok(expected.includes(r.status), method + " expected " + expected + ", got " + r.status);
        return (await r.json()).data;
      };
      await request("POST", "", { name: "invalid", branch: "bad!" }, [400, 422]);
      for (const [branch, n] of [
        ["HQ", 9],
        ["EA", 9],
        ["HQ", 10],
      ]) {
        const before = new Date().toISOString().slice(0, 10);
        const row = await request("POST", "", { name: "Synthetic", branch }, [201]);
        assert.equal(row.stock, 0);
        assert.equal(row.enabled, false);
        assert.ok([before, new Date().toISOString().slice(0, 10)].includes(row.due));
        const at = new Date(row.createdAt),
          year = at.getUTCFullYear() - (at.getUTCMonth() < 6 ? 1 : 0);
        assert.equal(row.serial, "INV-" + branch + "-" + year + "-" + String(n).padStart(4, "0"));
        assert.equal(row.metadata.numberStates.serial, "reserved");
        const route = "/" + row.ticketId;
        await request("PATCH", route, { branch: "ZZ" }, [400, 422]);
        const issued = await request("PATCH", route + "/status", { status: "issued", reason: "approved" }, [
          200,
        ]);
        assert.equal(issued.metadata.numberStates.serial, "issued");
        const cancelled = await request(
          "PATCH",
          route + "/status",
          { status: "cancelled", reason: "reversed" },
          [200],
        );
        assert.equal(cancelled.metadata.numberStates.serial, "void");
      }
    } finally {
      if (proc.exitCode === null && proc.signalCode === null)
        await new Promise((ok) => {
          proc.once("exit", ok);
          proc.kill();
        });
    }
    const support = path.join(root, go ? "internal/schema/derived.go" : "src/core/utils/numbering.js");
    fs.renameSync(support, support + ".old");
    const snapshot = host.read();
    await assert.rejects(host.review(snapshot.revision, snapshot.design), /Upgrade.*numbering/i);
    fs.renameSync(support + ".old", support);
  }
}
module.exports = { runScopeCase };
if (require.main === module) {
  const network = process.env.KP_LIVE_FIXTURE === "1";
  const drivers = network ? ["postgres", "mysql", "mongodb"] : ["sqlite"];
  for (const runtime of ["node", "go"])
    for (const driver of drivers)
      test(
        runtime + " " + driver + " fiscal branch counters, immutable scopes, defaults and reservations",
        (t) => runScopeCase(t, runtime, [driver], network),
      );
}
