const test = require("node:test");
const assert = require("node:assert/strict");
const prepare = require("./comparison-fixture.cjs");
const drivers = process.env.KP_LIVE_FIXTURE === "1" ? ["mysql", "mongodb"] : ["sqlite"];

for (const driver of drivers)
  for (const runtime of ["node", "go"]) {
    test(
      runtime + " " + driver + " compares live storage without installing or repairing indexes",
      {
        skip: runtime === "go" && !process.env.KIMEPOP_GO,
        timeout: 180000,
      },
      async (t) => {
        const { session, install, drop, replace, snapshot, removeOwnership, addExcludedField, hideCollection } =
          await prepare(t, runtime, driver);
        const state = () => session.console.handle("database", { action: "read" });
        const request = async () => ({
          compareOnly: true,
          wholeProject: true,
          settings: (await state()).revision,
          revision: session.read().revision,
        });
        const compare = async (expected) => {
          const before = await snapshot();
          const result = await session.migrations.revisionPlan(await request());
          assert.equal(result.kind, "comparison");
          if (/^[a-z-]{1,30}$/.test(result.finding))
            t.diagnostic(runtime + " " + driver + " · expected " + expected + " · observed " + result.finding);
          assert.equal(result.finding, expected);
          assert.ok(!("id" in result || "approval" in result || "values" in result || "changes" in result));
          assert.ok(
            !/kp_ix_|kp_documents|region|keyMaterial|CREATE INDEX|:\/\/|[a-f0-9]{64}/i.test(
              JSON.stringify(result),
            ),
          );
          await assert.rejects(session.migrations.apply({ kind: "revision", id: result.id, confirmed: true }));
          assert.ok(before === (await snapshot()), "Comparison changed the database");
          return result;
        };
        assert.equal((await state()).canCompareVersions, true, "Read-only comparison is available");
        const version = await request();
        for (const extra of [
          { target: "product" },
          { query: "placeholder" },
          { fileOnly: true },
          { settings: "stale" },
          { execute: true },
        ])
          await assert.rejects(session.migrations.revisionPlan({ ...version, ...extra }));
        const native = runtime === "go" && driver === "sqlite";
        const original = process.env.TENANT_ID;
        try {
          process.env.TENANT_ID = "fixture";
          assert.equal(
            (await state()).canCompareVersions,
            false,
            "Scoped storage disallows a general comparison",
          );
          const restricted = await session.migrations.revisionPlan(await request());
          assert.equal(restricted.finding, "restricted");
          assert.equal(restricted.physical, undefined);
          assert.equal(restricted.records, undefined);
        } finally {
          if (original == null) delete process.env.TENANT_ID;
          else process.env.TENANT_ID = original;
        }
        if (!native && !(driver === "mongodb" && runtime === "node")) {
          const initial = await compare("indexes-pending");
          assert.equal(initial.physical.pending, 1);
          assert.equal(initial.physical.missing, 0);
        }
        await install();
        const result = await compare("matched");
        assert.deepEqual([result.applied, result.pending, result.records], [1, 0, 0]);
        assert.equal(result.physical.layout, "matched");
        if (!native) assert.ok(result.physical.matched >= 1);
        await drop();
        const drift = await compare(native ? "drift" : "index-drift");
        assert.equal((await state()).connection.comparison, "incompatible");
        if (native) return;
        assert.equal(drift.physical.missing, 1);
        assert.equal(drift.physical.different, 0);
        await replace();
        const changed = await compare("index-drift");
        assert.equal(changed.physical.missing, 0);
        assert.equal(changed.physical.different, 1);
        if (runtime === "node" && driver === "mongodb") {
          addExcludedField();
          const hidden = await compare("index-drift");
          assert.equal(hidden.physical.partial, true, "The model's excluded field cannot be checked");
          assert.equal(hidden.physical.missing, 0, "Excluded keys must not be counted");
          await hideCollection();
          const unavailable = await compare("incomplete");
          assert.equal(unavailable.physical.layout, "unverified");
          assert.equal(unavailable.physical.missing, 0);
        } else {
          await removeOwnership();
          const unknown = await compare("incomplete");
          assert.equal((await state()).connection.comparison, "failed");
          assert.equal(unknown.physical.partial, true);
          assert.equal(unknown.physical.matched + unknown.physical.pending + unknown.physical.missing, 0);
        }
        if (runtime === "go") {
          await drop(true);
          const core = await compare("drift");
          assert.equal(core.physical.layout, "different");
          assert.equal(core.records, undefined);
        }
      },
    );
  }
