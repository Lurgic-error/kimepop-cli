// Exercises real generated migrations. With no arguments the suite uses only SQLite.
// Under scripts/verify-gui-live.sh this also runs against isolated network fixtures.
const assert = require("node:assert/strict");
const { execFileSync, spawn, spawnSync } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const repo = process.env.R || path.resolve(__dirname, "../..");
const node = path.join(repo, "bin/cli.js");
const tag = () => "kprev" + randomBytes(6).toString("hex");
if (
  process.env.KP_LIVE_FIXTURE === "1" &&
  (process.cwd() !== __dirname || !/^kpguide[0-9a-f]{8}$/.test(require("./env.cjs").cfg.tag))
)
  throw Error("Use the isolated verification runner");
const matrix =
  process.env.KP_LIVE_FIXTURE === "1"
    ? [
        ["node", "postgres"],
        ["node", "mysql"],
        ["node", "mongodb"],
        ["go", "postgres"],
        ["go", "mysql"],
        ["go", "mongodb"],
      ]
    : [["node", "sqlite"], ...(process.env.KIMEPOP_GO ? [["go", "sqlite"]] : [])];

for (const [runtime, driver] of matrix)
  test(runtime + " " + driver + " checks and reverses unused schema additions", async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-revisions-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const root = path.join(dir, "journal");
    const go = runtime === "go";
    const cli = go ? [process.env.KIMEPOP_GO] : [process.execPath, node];
    const env =
      driver === "sqlite"
        ? {
            ...process.env,
            DB_DRIVER: "sqlite",
            DATABASE_URL: path.join(root, "test.db"),
            NODE_ENV: "test",
            APP_ENV: "development",
            AUTH_MODE: "dev",
            LOG_LEVEL: "silent",
          }
        : require("./env.cjs").db(runtime, driver, tag(), true);
    env.KIMEPOP_GUI_HOME = path.join(dir, "private");
    env.KIMEPOP_MIGRATION_ACTOR = "fixture-operator";
    for (const name of [
      "DB_DRIVER",
      "DATABASE_URL",
      "MONGO_URI",
      "MYSQL_SERVER_PUBLIC_KEY_FILE",
      "KIMEPOP_GUI_HOME",
    ]) {
      const prior = process.env[name];
      t.after(() => {
        if (prior === undefined) delete process.env[name];
        else process.env[name] = prior;
      });
      if (env[name] !== undefined) process.env[name] = env[name];
    }
    const run = (cwd, ...args) => {
      const task = spawnSync(cli[0], [...cli.slice(1), ...args], {
        cwd,
        env,
        encoding: "utf8",
        stdio: "pipe",
        timeout: 90000,
      });
      if (task.status !== 0) {
        // Preserve expected error categories without connection strings,
        // local paths or database messages in the test runner's diagnostics.
        const reason = /populated|contain data|backfill|incompatible|removing|canonical|chain/i.exec(
          task.stderr || "",
        );
        throw Error("Revision fixture CLI failed · " + (reason?.[0].toLowerCase() || task.status));
      }
      return task.stdout.replace(/^database .*$/gm, "");
    };
    const m = (...args) => run(root, "migrate", ...args);
    const { port, wait } = require("./env.cjs");
    const executable = path.join(dir, "api");
    let built = false;
    let starts = 0;
    async function service(expectReady, work) {
      const listen = await port();
      if (go && !built) {
        execFileSync("go", ["build", "-p", "1", "-o", executable, "."], {
          cwd: root,
          env,
          stdio: "pipe",
          timeout: 120000,
        });
        built = true;
      }
      const child = spawn(
        go ? executable : process.execPath,
        go
          ? []
          : [
              "-e",
              "(async()=>{await require('./src/db').connectDatabase();require('./src/app').createApp().listen(Number(process.env.PORT),'127.0.0.1')})()",
            ],
        { cwd: root, env: { ...env, HOST: "127.0.0.1", PORT: String(listen) }, stdio: "ignore" },
      );
      const url = "http://127.0.0.1:" + listen;
      try {
        const attempt = ++starts;
        const started = performance.now();
        let ready = false;
        // Loading a cold generated service and checking its migration chain
        // may take longer than twelve seconds during a full engine run.
        while (performance.now() - started < 45000 && child.exitCode === null && child.signalCode === null) {
          try {
            const health = await fetch(url + "/health", { signal: AbortSignal.timeout(1500) });
            await health.body?.cancel();
            if (health.ok) {
              ready = true;
              break;
            }
          } catch {}
          await wait(100);
        }
        // Record only the phase, timing and process outcome. Never copy
        // driver errors, connection URLs or credentials into test artifacts.
        const outcome = ready ? "ready" : child.exitCode !== null ? "exit " + child.exitCode
          : child.signalCode ? "signal" : "timeout";
        t.diagnostic(`startup ${runtime} ${driver} #${attempt} ${outcome} ${Math.round(performance.now() - started)}ms`);
        assert.equal(ready, expectReady, "generated service startup must honor the database contract");
        if (!ready) {
          assert.ok(child.exitCode > 0, "service refused startup");
          return;
        }
        await work(async (method, suffix = "", body) => {
          const res = await fetch(url + "/api/v1/tickets" + suffix, {
            method,
            headers: { "Content-Type": "application/json" },
            body: body ? JSON.stringify(body) : undefined,
            signal: AbortSignal.timeout(10000),
          });
          assert.equal(res.status, method === "POST" ? 201 : 200);
          return (await res.json()).data;
        });
      } finally {
        if (child.exitCode === null && child.signalCode === null)
          await new Promise((done) => {
            child.once("exit", done);
            child.kill();
          });
      }
    }
    run(dir, "new", "journal", "--db", driver);
    run(root, "m", "ticket", "-f", "name:string!");
    const folder = path.join(root, go ? "migrations" : "migrations/kimepop");
    const spec = path.join(
      root,
      go ? "internal/modules/ticket/ticket.spec.json" : "src/modules/ticket/ticket.spec.js",
    );
    const update = (fields) => {
      const raw = go ? JSON.parse(fs.readFileSync(spec, "utf8")) : require(spec);
      raw.fields = fields;
      fs.writeFileSync(spec, (go ? "" : "module.exports = ") + JSON.stringify(raw));
      run(root, "generate");
      built = false;
    };
    assert.match(m("diff"), /add ticket\.name/);
    assert.throws(() => m("create", ".."));
    m("create", "initial", "--dry-run");
    assert.ok(!fs.existsSync(folder));
    m("create", "initial");
    assert.throws(() => m("create", "empty"));
    assert.match(m("plan"), /000001-initial/);
    m("apply");
    m("apply");
    assert.match(m("verify"), /verified/);
    assert.throws(() => m("rollback"));
    let first;
    await service(true, async (request) => {
      first = (await request("POST", "", { name: "first" })).ticketId;
      assert.ok(first);
    });
    update({ name: { type: "string", required: true }, label: { type: "string" } });
    await service(false);
    assert.match(m("diff"), /add ticket\.label/);
    // Simulate a second operator with a separate CLI process. The existing
    // record keeps its public ID and a governed edit changes its value.
    let currentName = "first";
    function changeRecord(nextName) {
      const input = JSON.stringify([{ field: "name", match: currentName, value: nextName }]);
      const fields = (...args) => {
        const task = spawnSync(
          cli[0],
          [...cli.slice(1), "migrate-fields", "ticket", "--values", "-", "--json", ...args],
          { cwd: root, env, input, encoding: "utf8", timeout: 90000 },
        );
        if (task.status !== 0) throw Error("Fixture field change failed");
        try {
          return JSON.parse(task.stdout);
        } catch {
          throw Error("Invalid fixture field response");
        }
      };
      const plan = fields();
      assert.ok(plan.approval && plan.changes === 1 && !plan.issues.length, "single approved correction");
      assert.equal(fields("--approve", plan.approval).applied, 1);
      currentName = nextName;
    }
    const host = require(path.join(repo, "gui/project"))(root, cli);
    t.after(() => host.console.close());
    let race;
    const session = require(path.join(repo, "gui/migrations"))(
      root,
      cli,
      host.read,
      host.console.env,
      (id) => {
        const scope = host.console.migrationScope(id);
        // The host rechecks the scope with this ID only after comparing
        // fresh records to the preview, before launching the writing CLI.
        if (scope && id && id === race?.id) {
          changeRecord(race.value);
          race = undefined;
        }
        return scope;
      },
      host.console.migrationHistory,
    );
    const review = (rollback = false) =>
      session.revisionPlan({ revision: host.read().revision, wholeProject: true, rollback });
    const submit = ({ id, kind }) => session.apply({ id, kind, confirmed: true });
    async function lateEdit(rollback) {
      const next = await review(rollback);
      assert.equal(next.count, 1);
      race = { id: next.id, value: rollback ? "during-rollback" : "during-apply" };
      const result = await submit(next);
      assert.ok(!race, "second operator committed a real change");
      assert.equal(result.status, "rejected", "stale transaction refused");
      assert.equal(session.status({ id: next.id }).status, "rejected");
      assert.match(m("check"), /checked 1 records/);
    }
    const correction = await host.migrations.preview({
      revision: host.read().revision,
      target: "ticket",
      values: [{ field: "name", match: currentName, value: "never-apply" }],
    });
    assert.ok(correction.id && correction.changes === 1);
    const stale = await review();
    assert.equal(stale.count, 1);
    assert.ok(!Object.hasOwn(stale, "fingerprint"));
    changeRecord("after-preview");
    const superseded = await host.migrations.apply({
      id: correction.id,
      kind: "fields",
      actor: "fixture-reviewer",
      confirmed: true,
    });
    assert.equal(superseded.status, "rejected");
    assert.equal(host.migrations.status({ id: correction.id }).status, "rejected");
    assert.equal((await submit(stale)).status, "rejected");
    assert.equal(fs.readdirSync(folder).length, 1);
    assert.match(m("check"), /checked 1 records/);
    assert.throws(() => m("verify"));
    m("create", "label");
    assert.match(m("status"), /pending 000002-label/);
    assert.throws(() => m("verify"));
    assert.match(m("rollback-plan"), /ticket\.label/);
    await lateEdit(false);
    assert.match(m("status"), /pending 000002-label/);
    assert.equal((await submit(await review())).status, "complete");
    assert.match(m("verify"), /verified/);
    assert.match(m("rollback-check"), /checked 1/);
    assert.match(m("verify"), /verified/);
    await lateEdit(true);
    assert.match(m("verify"), /verified/);
    assert.equal((await submit(await review(true))).status, "complete");
    await service(false);
    assert.match(m("status"), /pending 000002-label/);
    m("apply");
    let second;
    await service(true, async (request) => {
      assert.equal((await request("GET", "/" + first)).name, "during-rollback");
      second = (await request("POST", "", { name: "second", label: "kept" })).ticketId;
      assert.ok(second);
    });
    assert.throws(() => m("rollback-check"), /populated|contain data/);
    assert.throws(() => m("rollback"), /populated|contain data/);
    await service(true, async (request) => {
      assert.equal((await request("GET", "/" + second)).label, "kept");
    });
    // The first name includes a hyphen. Changing its validation rule must
    // block the revision until a reviewed correction fixes just that row.
    const letters = { type: "string", required: true, pattern: "^[A-Za-z]+$" };
    update({ name: letters, label: { type: "string" } });
    assert.match(m("diff"), /require ticket\.name/);
    assert.throws(() => m("check"), /backfill/);
    m("create", "letters");
    assert.throws(() => m("apply"), /backfill/);
    assert.match(m("status"), /pending 000003-letters/);
    changeRecord("approved");
    assert.match(m("check"), /checked 2 records/);
    const patternReview = await review();
    assert.equal(patternReview.count, 2);
    assert.equal((await submit(patternReview)).status, "complete");
    assert.match(m("verify"), /verified/);
    assert.throws(() => m("rollback-check"));
    assert.throws(() => m("rollback"));
    await service(true, async (request) => {
      assert.equal((await request("GET", "/" + first)).name, "approved");
      const unchanged = await request("GET", "/" + second);
      assert.equal(unchanged.name, "second");
      assert.equal(unchanged.label, "kept");
    });
    update({
      name: letters,
      label: { type: "string" },
      note: { type: "integer", required: true },
    });
    await service(false);
    assert.throws(() => m("check"), /backfill/);
    m("create", "require-note");
    assert.throws(() => m("apply"), /backfill/);
    assert.match(m("status"), /pending 000004-require-note/);
    if (driver === "sqlite" && !go) {
      const db = require("better-sqlite3")(env.DATABASE_URL);
      try {
        const update = db.prepare(
          "UPDATE kp_documents SET payload=json_set(payload,'$.note',0) WHERE collection='ticket'",
        );
        assert.equal(update.run().changes, 2);
      } finally {
        db.close();
      }
      m("apply");
      m("verify");
      await service(true, async (request) => assert.equal((await request("GET", "/" + second)).note, 0));
    }
    update({ name: { type: "string", required: true } });
    assert.throws(() => m("create", "remove"), /incompatible|removing/);
    const previous = path.join(folder, "000001-initial.json");
    fs.appendFileSync(previous, " ");
    assert.throws(() => m("diff"), /canonical|chain/);
  });
