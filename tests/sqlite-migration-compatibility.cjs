// Three schema revisions per language. Optionally build the first with a
// previous CLI and rehearse recovery into a fresh copy. All stores are private.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");
const { createServer } = require("node:net");
const { once } = require("node:events");
const { spawn, spawnSync } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const { setTimeout: wait } = require("node:timers/promises");
const { testEnvironment } = require("../scripts/verify-gui.cjs");

async function freePort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  await new Promise((done) => server.close(done));
  return port;
}

const goCLI = process.env.KIMEPOP_GUI_TEST_GO || process.env.KIMEPOP_GO;
for (const runtime of ["node", "go"]) {
  const go = runtime === "go";
  const prior = go ? process.env.KP_PRIOR_GO_CLI : process.env.KP_PRIOR_NODE_CLI;
  test(
    runtime + " SQLite ordered schema recovery and service versions 1, 2 and 3",
    {
      // Both paths start three service versions and rehearse rollback.
      // Keep the tighter CLI and listener deadlines on each individual step.
      timeout: 420000,
      skip: go && !goCLI,
    },
    async (t) => {
      // The host keys the restore journal by canonical project folder.
      const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-order-")));
      t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
      let db = path.join(dir, "fixture.db");
      // The GUI host reads launch settings before the project's own .env.
      // Never let an inherited database URL redirect a migration rehearsal.
      for (const [key, value] of Object.entries({
        KIMEPOP_GUI_HOME: path.join(dir, "console"),
        DB_DRIVER: "sqlite",
        DATABASE_URL: db,
      })) {
        const previous = process.env[key];
        process.env[key] = value;
        t.after(() => {
          if (previous === undefined) delete process.env[key];
          else process.env[key] = previous;
        });
      }
      const env = {
        ...testEnvironment(process.env, dir),
        DB_DRIVER: "sqlite",
        DATABASE_URL: db,
        APP_ENV: "development",
        NODE_ENV: "test",
        AUTH_MODE: "jwt",
        JWT_SECRET: randomBytes(48).toString("hex"),
        LOG_LEVEL: "silent",
        HOST: "127.0.0.1",
        KIMEPOP_MIGRATION_ACTOR: "fixture",
        GOPROXY: process.env.GOPROXY || "off",
        GOFLAGS: "-p=1",
        GOMAXPROCS: "2",
      };
      const cli = go ? [goCLI] : [process.execPath, require.resolve("../bin/cli")];
      if (prior) assert.ok(path.isAbsolute(prior) && prior !== cli.at(-1), "Choose a distinct local baseline CLI");
      const baseline = prior ? (go ? [prior] : [process.execPath, prior]) : cli;
      function run(root, args, refused, executable = cli) {
        const r = spawnSync(executable[0], [...executable.slice(1), ...args], {
          env,
          cwd: root,
          encoding: "utf8",
          stdio: "pipe",
          timeout: 90000,
        });
        const operation = args.slice(0, 2).join(" ");
        if (refused) {
          assert.ok(
            r.status > 0 && refused.test(r.stderr + r.stdout),
            operation + " must reject an incompatible revision",
          );
        } else {
          assert.equal(r.status, 0, operation + " failed");
        }
        return r.stdout;
      }
      const migrate = (root, command, refused) => run(root, ["migrate", command], refused);
      const host = (root) => {
        const workspace = require("../gui/project")(root, cli);
        assert.ok(workspace.console.env().DATABASE_URL === db, "Use only the fixture database");
        return workspace;
      };
      const state = () => {
        const sql = new (require("node:sqlite").DatabaseSync)(db, { readOnly: true });
        const rows = (q) => sql.prepare(q).all();
        try {
          if (go)
            return {
              records: rows("SELECT * FROM kp_records ORDER BY module,id"),
              audits: rows("SELECT * FROM kp_audit ORDER BY module,id,rowid"),
              ledger: rows("SELECT * FROM kp_migrations ORDER BY version"),
              events: rows("SELECT operation,version FROM kp_migration_events ORDER BY rowid").map(
                (r) => r.operation + r.version,
              ),
            };
          return {
            records: rows(
              "SELECT * FROM kp_documents WHERE collection <> '_schema_revisions' ORDER BY collection,record",
            ),
            ledger: rows("SELECT * FROM kp_documents WHERE collection='_schema_revisions' ORDER BY record"),
            events: rows(
              "SELECT payload FROM kp_documents WHERE collection='_schema_revisions' ORDER BY record",
            ).map(({ payload }) => {
              const r = JSON.parse(payload);
              return r.operation + r.version;
            }),
          };
        } finally {
          sql.close();
        }
      };
      const unchanged = (snapshot) =>
        assert.ok(isDeepStrictEqual(state(), snapshot), "Preserve all records, audits and revision history");
      const executables = new Map();
      async function service(root, work) {
        // Rehearse rollback with the original executable, not a rebuild.
        let executable = executables.get(root);
        if (go && !executable) {
          executable = path.join(dir, "fixture-service-" + executables.size);
          run(root, ["build", "-ldflags=-s -w", "-o", executable, "."], null, ["go"]);
          executables.set(root, executable);
        }
        // Let Node reserve its own port. A separate probe socket released
        // before module loading can be reused while another suite starts.
        const port = go ? await freePort() : 0;
        let origin = go ? "http://127.0.0.1:" + port : null;
        const args = go
          ? []
          : [
              "-e",
              `(async () => {
                await require('./src/db').connectDatabase();
                const server = require('./src/app').createApp().listen(0, '127.0.0.1', () => {
                  process.send({ port: server.address().port });
                });
              })()`,
            ];
        const child = spawn(go ? executable : process.execPath, args, {
          cwd: root,
          env: { ...env, PORT: String(port) },
          stdio: go ? ["ignore", "pipe", "pipe"] : ["ignore", "pipe", "pipe", "ipc"],
        });
        if (!go) child.once("message", ({ port }) => {
          if (Number.isInteger(port) && port > 0 && port < 65536) origin = "http://127.0.0.1:" + port;
        });
        const exited = once(child, "close");
        let databaseRefusal = false;
        const reason = go ? /Database initialization failed/i : /Schema revision differs/i;
        for (const stream of [child.stdout, child.stderr])
          stream.on("data", (chunk) => {
            if (reason.test(chunk.toString())) databaseRefusal = true;
          });
        try {
          let ready = false;
          const deadline = performance.now() + 30000;
          while (performance.now() < deadline && child.exitCode === null && child.signalCode === null) {
            try {
              if (origin && (await fetch(origin + "/health", { signal: AbortSignal.timeout(800), redirect: "error" })).ok) {
                ready = true;
                break;
              }
            } catch {}
            await wait(80);
          }
          const status = ready ? "ready" : child.exitCode !== null ? "exit " + child.exitCode
            : child.signalCode || (origin ? "health check timed out" : "listener timed out");
          assert.equal(ready, !!work, "Service startup must agree with current schema · " + status);
          if (!work) {
            assert.ok(child.exitCode > 0, "Mismatched service must refuse startup");
            await exited;
            assert.ok(databaseRefusal, "A mismatched service must reach database verification");
            return;
          }
          const token = require("jsonwebtoken").sign(
            { userId: "fixture", permissions: ["ticket:*", "zone:*"] },
            env.JWT_SECRET,
            { expiresIn: "2m" },
          );
          return await work(async (method, route, body, status = method === "POST" ? 201 : 200) => {
            const r = await fetch(origin + "/api/v1/" + route, {
              method,
              headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
              redirect: "error",
              body: body ? JSON.stringify(body) : undefined,
              signal: AbortSignal.timeout(5000),
            });
            assert.equal(r.status, status, "Unexpected response from generated " + method + " handler");
            return (await r.json()).data;
          });
        } finally {
          if (child.exitCode === null && child.signalCode === null) child.kill();
          await exited;
        }
      }
      async function plan(root, rollback = false) {
        const session = host(root);
        try {
          const review = await session.migrations.revisionPlan({
            revision: session.read().revision,
            wholeProject: true,
            rollback,
          });
          assert.ok(review.id);
          const receipt = await session.migrations.apply({
            kind: review.kind,
            id: review.id,
            confirmed: true,
          });
          assert.equal(receipt.status, "complete");
          return review;
        } finally {
          await session.console.close();
        }
      }
      const [v1, v2, v3] = [1, 2, 3].map((n) => path.join(dir, String(n), "journal"));
      fs.mkdirSync(path.dirname(v1));
      run(path.dirname(v1), ["new", "journal", "--db", "sqlite"], null, baseline);
      fs.writeFileSync(path.join(v1, ".env"), "DATABASE_URL=" + db + "\nDB_DRIVER=sqlite\n", { mode: 0o600 });
      run(v1, ["m", "ticket", "-f", "title:string!"], null, baseline);
      run(v1, ["migrate", "create", "tickets"], null, baseline);
      run(v1, ["migrate", "apply"], null, baseline);
      const first = await service(v1, (request) => request("POST", "tickets", { title: "First" }));
      assert.ok(first.ticketId);
      const initial = state();
      assert.deepEqual(initial.events, ["apply1"]);
      const recovery = prior ? await require("./fixtures/restore-versions.cjs")(dir, host, v1) : null;
      unchanged(initial);
      // The zone must be applied before tickets can point at it, even though
      // "ticket" sorts before "zone" in the plain diff display.
      fs.cpSync(v1, v2, { recursive: true });
      if (prior) {
        const session = host(v2);
        try {
          const before = session.read();
          const upgrade = await session.review(before.revision, before.design, "upgrade");
          assert.ok(upgrade.files.length, "The prior CLI must produce an actual upgrade");
          session.apply(upgrade.id);
        } finally {
          await session.console.close();
        }
      }
      run(v2, ["m", "zone", "-f", "title:string!"]);
      run(v2, ["migrate", "create", "zones"]);
      fs.cpSync(v2, v3, { recursive: true });
      const { field } = await import("../gui/web/design.mjs");
      const editor = host(v3);
      try {
        const { revision, design } = editor.read();
        design.modules
          .find((m) => m.name === "ticket")
          .fields.push({ ...field("zoneId", "ref"), arg: "zone" });
        const edit = await editor.review(revision, design);
        editor.apply(edit.id);
      } finally {
        await editor.console.close();
      }
      assert.match(migrate(v3, "diff"), /add ticket\.zoneId/);
      run(v3, ["migrate", "create", "assignment"]);
      unchanged(initial);
      for (const command of ["check", "apply"]) {
        migrate(v3, command, /in (revision )?order/i);
        unchanged(initial);
      }
      const ahead = host(v3);
      let guidance;
      try {
        await assert.rejects(
          ahead.migrations.revisionPlan({ revision: ahead.read().revision, wholeProject: true }),
          (e) => {
            guidance = e.message;
            return true;
          },
        );
      } finally {
        await ahead.console.close();
      }
      await service(v3);
      unchanged(initial);
      const zones = await plan(v2);
      assert.equal(zones.count, 1);
      assert.deepEqual(state().events, ["apply1", "apply2"]);
      migrate(v2, "verify");
      const second = state();
      await service(v1);
      migrate(v1, "verify", /missing migration|version mismatch/i);
      unchanged(second);
      const owner = await service(v2, async (request) => {
        assert.deepEqual(await request("GET", "tickets/" + first.ticketId), first);
        return request("POST", "zones", { title: "North" });
      });
      assert.ok(owner.zoneId);
      const assigned = await plan(v3);
      assert.equal(assigned.count, 2);
      migrate(v3, "verify");
      const third = state();
      assert.deepEqual(third.events, ["apply1", "apply2", "apply3"]);
      await service(v2);
      unchanged(third);
      await plan(v3, true);
      assert.deepEqual(state().events, ["apply1", "apply2", "apply3", "rollback3"]);
      await service(v3);
      await service(v2, async (request) => {
        assert.deepEqual(await request("GET", "tickets/" + first.ticketId), first);
        assert.deepEqual(await request("GET", "zones/" + owner.zoneId), owner);
      });
      await plan(v3);
      const linked = await service(v3, async (request) => {
        assert.deepEqual(await request("GET", "tickets/" + first.ticketId), first);
        return request("POST", "tickets", { title: "Linked", zoneId: owner.zoneId });
      });
      assert.equal(linked.zoneId, owner.zoneId);
      const populated = state();
      assert.deepEqual(populated.events, ["apply1", "apply2", "apply3", "rollback3", "apply3"]);
      for (const command of ["rollback-check", "rollback"]) {
        migrate(v3, command, /populated|contain data/i);
        unchanged(populated);
      }
      await service(v3, async (request) => {
        assert.deepEqual(await request("GET", "tickets/" + linked.ticketId), linked);
        assert.deepEqual(await request("GET", "tickets/" + first.ticketId), first);
        assert.deepEqual(await request("GET", "zones/" + owner.zoneId), owner);
      });
      migrate(v3, "verify");
      unchanged(populated);
      assert.ok(
        /in (revision )?order/i.test(guidance) && /source/i.test(guidance),
        "A forward comparison must explain how to apply earlier source revisions in order",
      );
      t.diagnostic(
        "3 generated service schemas, 5 confirmed revision events, 2 preserved tickets and their zone",
      );
      if (recovery) {
        const primary = db;
        const restored = await recovery(v3);
        unchanged(populated);
        try {
          process.env.DATABASE_URL = env.DATABASE_URL = db = restored;
          unchanged(initial);
          await service(v3);
          migrate(v3, "check", /in (revision )?order/i);
          unchanged(initial);
          await service(v1, async request => {
            assert.deepEqual(await request("GET", "tickets/" + first.ticketId), first);
          });
          await plan(v2);
          await plan(v3);
          migrate(v3, "verify");
          assert.deepEqual(state().events, ["apply1", "apply2", "apply3"]);
          await service(v3, async request => {
            assert.deepEqual(await request("GET", "tickets/" + first.ticketId), first);
            await request("GET", "tickets/" + linked.ticketId, undefined, 404);
          });
        } finally {
          process.env.DATABASE_URL = env.DATABASE_URL = db = primary;
        }
        unchanged(populated);
        t.diagnostic("Previous CLI backup recovered separately, then advanced in order without changing the primary");
      }
    },
  );
}
