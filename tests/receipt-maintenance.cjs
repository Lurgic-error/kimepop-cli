const { test } = require("node:test");
const assert = require("node:assert/strict");
const prepare = require("./fixtures/receipt-maintenance.cjs");

for (const runtime of ["go", "node"])
  test(
    runtime + " PostgreSQL retry cleanup separates denied, read-only and owner connections",
    {
      skip:
        !process.env.KP_PRIVATE_PG_BIN ||
        process.env.KP_OPERATIONS_LIVE !== "1" ||
        (runtime === "go" && !process.env.KIMEPOP_GUI_TEST_GO),
      timeout: 360000,
    },
    async (t) => {
      const pg = await require("./fixtures/private-postgres.cjs")(t);
      const db = "kp_workflow";
      const fs = require("node:fs");
      const path = require("node:path");
      const sql = (q, params) => pg.sql(q, params, db);
      t.diagnostic(pg.version);
      await pg.sql("CREATE DATABASE kp_workflow");
      const {
        root,
        env,
        run,
        workspace: session,
      } = await require("./fixtures/workflow-service.cjs").generate(
        t,
        runtime,
        (mod) => {
          mod.statuses = [];
          mod.behavior = { idempotencySeconds: 120 };
        },
        pg,
      );
      t.after(() => session.console.close());
      const go = runtime === "go";
      if (go) {
        run("migrate", "create", "baseline");
        run("migrate", "apply");
      } else
        require("node:child_process").execFileSync(process.execPath, ["src/db.js", "migrate"], {
          cwd: root,
          env,
          stdio: "pipe",
        });
      const key = "1".repeat(64),
        row = {
          request: "2".repeat(64),
          access: "3".repeat(64),
          result: "4".repeat(64),
          id: "fixture",
          expires: 1,
        };
      if (go)
        await sql("INSERT INTO kp_receipts VALUES ($1,$2,1,$3,$4)", [key, row.request, row.id, row.result]);
      else await sql("INSERT INTO kp_documents VALUES ('_request_receipts',$1,$2)", [key, JSON.stringify(row)]);
      const count = async () =>
        Number(
          (
            await sql(
              go
                ? "SELECT count(*) n FROM kp_receipts"
                : "SELECT count(*) n FROM kp_documents WHERE collection='_request_receipts'",
            )
          )[0].n,
        );
      await sql("GRANT SELECT ON ALL TABLES IN SCHEMA public TO kp_reader");
      const profile = async (role) => {
        fs.writeFileSync(path.join(root, ".env"), "DATABASE_URL=" + pg.uri(db, role) + "\n", { mode: 0o600 });
        const revision = session.read().revision;
        const state = await session.console.handle("database", { action: "read" });
        assert.equal(state.canReviewReceipts, true);
        return { revision, settings: state.revision, wholeProject: true, receiptCleanup: true };
      };
      const inspect = async (role) => session.migrations.revisionPlan(await profile(role));
      const remove = (plan) =>
        session.migrations.apply({ id: plan.id, kind: plan.kind, count: plan.count, confirmed: true });
      await assert.rejects(inspect("kp_denied"), /read access/i);
      const read = await inspect("kp_reader");
      assert.equal(read.restricted, true);
      assert.equal(read.id, undefined);
      assert.equal(read.count, 1);
      await assert.rejects(remove(read));
      assert.ok(!/kp_reader|postgres:|fixture|[a-f0-9]{64}/.test(JSON.stringify(read)));
      const owner = await inspect("kp_owner");
      assert.ok(owner.id);
      await profile("kp_reader");
      await assert.rejects(remove(owner));
      assert.equal(await count(), 1);
      const done = await remove(await inspect("kp_owner"));
      assert.equal(done.status, "complete");
      assert.equal(done.applied, 1);
      assert.equal(await count(), 0);
    },
  );

for (const runtime of ["go", "node"])
  test(
    runtime + " GUI reviews only expired retry receipts and journals one scoped cleanup",
    {
      skip: process.env.KP_OPERATIONS_LIVE !== "1" || (runtime === "go" && !process.env.KIMEPOP_GUI_TEST_GO),
      timeout: 360000,
    },
    async (t) => {
      const { workspace: session, add, open, keys } = await prepare(t, runtime);
      const read = () => session.console.handle("database", { action: "read" });
      const state = await read();
      const request = {
        wholeProject: true,
        revision: session.read().revision,
        settings: state.revision,
        receiptCleanup: true,
      };
      const preview = (body) => session.migrations.revisionPlan({ ...request, ...body });
      const apply = (plan, body) =>
        session.migrations.apply({
          id: plan.id,
          kind: "receipts",
          count: plan.count,
          confirmed: true,
          ...body,
        });
      const safe = (result) =>
        assert.ok(
          !/private-example|\.env|[a-f0-9]{64}|(_request|kp)_receipts|:\/\//.test(JSON.stringify(result)),
        );
      assert.equal(state.canReviewReceipts, true, "eligible saved project");
      for (const invalid of [
        { settings: "stale" },
        { receiptCleanup: false },
        { compareOnly: true },
        { wholeProject: false },
        { fileOnly: true },
        { approval: "anything" },
        { target: "other" },
      ])
        await assert.rejects(preview(invalid));
      const first = await preview();
      safe(first);
      assert.equal(first.kind, "receipts");
      assert.ok(first.id);
      assert.equal(first.count, 2);
      assert.equal(first.active, 1);
      for (const invalid of [
        { count: 3 },
        { confirmed: false },
        { count: undefined },
        { kind: "revision" },
        { actor: "other" },
        { db: "changed" },
      ])
        await assert.rejects(apply(first, invalid));
      assert.deepEqual(keys(), [1, 1, 9999999999]);
      add(1, 1, "replaced");
      const rejected = await apply(first);
      assert.equal(rejected.status, "rejected");
      safe(rejected);
      assert.deepEqual(keys(), [1, 1, 9999999999]);
      const plan = await preview();
      const result = apply(plan);
      await assert.rejects(apply(plan));
      assert.equal(session.migrations.status({ id: plan.id }).status, "pending");
      const done = await result;
      assert.equal(done.status, "complete");
      assert.equal(done.applied, 2);
      safe(done);
      assert.deepEqual(keys(), [9999999999]);
      await assert.rejects(apply(plan));
      const empty = await preview();
      assert.equal(empty.id, undefined);
      assert.equal(empty.count, 0);
      assert.equal(empty.active, 1);
      const restarted = open();
      t.after(() => restarted.console.close());
      const stored = restarted.migrations.status({ id: plan.id });
      assert.equal(stored.status, "complete");
      assert.equal(stored.applied, 2);
      assert.equal(stored.kind, "receipts");
      assert.equal(stored.target, "review");
      assert.equal(stored.approval, undefined);
      const { entries } = await restarted.console.handle("database", { action: "migration-history" });
      assert.deepEqual(
        entries.map((item) => item.status),
        ["complete", "rejected"],
      );
    },
  );
