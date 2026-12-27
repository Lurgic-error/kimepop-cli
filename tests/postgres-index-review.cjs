const test = require("node:test");
const assert = require("node:assert/strict");
const setup = require("./fixtures/postgres-index-review.cjs");

for (const runtime of ["go", "node"])
  test(
    runtime +
      " saved composite declarations match owned PostgreSQL definitions and bound duplicate counts expose no values",
    {
      skip: !process.env.KP_PRIVATE_PG_BIN || !process.env.KIMEPOP_GO,
      timeout: 240000,
    },
    async (t) => {
      const { table, id, sql, proof, inspect, project } = await setup(t, runtime, true);
      const grant = await proof();
      const source = project.read().revision;
      const list = await inspect(grant);
      assert.equal(list.readOnly, true);
      assert.equal(list.module, "crmSurvey");
      assert.equal(list.table, table);
      assert.equal(list.indexes.length, 3);
      const [pair, unique, single] = list.indexes;
      assert.equal(single.state, "verified");
      assert.deepEqual(single.columns, [{ field: "label", direction: 1 }]);
      assert.equal((await inspect(grant, { operation: "index-check", index: single.name })).duplicates, 5);
      assert.equal(pair.unique, false);
      assert.equal(pair.state, "verified");
      assert.equal(unique.unique, true);
      assert.equal(unique.state, "verified");
      assert.match(pair.name, /^kp_[a-z0-9_]{12,60}$/);
      assert.equal(
        pair.columns.map(({ field, direction }) => field + direction).join(","),
        "label1,rating-1",
      );
      assert.ok(Date.parse(list.stats.observed));
      assert.ok(Number(pair.scans) >= 0);
      const check = () => inspect(grant, { operation: "index-check", index: pair.name });
      const details = await check();
      assert.equal(details.readOnly, true);
      assert.equal(details.executed, false);
      assert.ok(details.nodes.length > 0);
      assert.equal(details.checked, 5);
      assert.equal(details.complete, true);
      assert.equal(details.missing, 2);
      assert.equal(details.duplicateGroups, runtime === "go" ? 1 : 2);
      assert.equal(details.duplicates, runtime === "go" ? 2 : 4);
      assert.equal((await inspect(grant, { operation: "index-check", index: unique.name })).duplicates, 0);
      assert.equal(
        /private-id|isolation-marker|hidden-code|kp_reader|postgres:|SELECT |payload|data ->|::text/i.test(
          JSON.stringify([list, details]),
        ),
        false,
      );
      for (const body of [
        { operation: "indexes", module: "roles" },
        { operation: "indexes", extra: 1 },
        { operation: "indexes", source: "wrong" },
        { operation: "index-check", index: "" },
        { operation: "index-check", index: pair.name, module: "crmRecord" },
        { operation: "index-check", index: pair.name, proof: "wrong" },
        { operation: "index-check", index: pair.name.slice(0, -1) + "_" },
        { operation: "index-check", index: pair.name, sql: "SELECT 1" },
        { operation: "index-check", index: pair.name, analyze: true },
        { operation: "index-check", index: [pair.name] },
        { operation: "index-check", index: pair.name, fields: ["label"] },
      ])
        await assert.rejects(inspect(grant, body));
      assert.equal(project.read().revision, source);
      // A reader without temporary-file privileges should be able to check
      // small keys even when the rest of each document is much larger. Keep
      // unrelated data out of the materialized sample of 10,001 rows.
      await sql("ALTER ROLE kp_reader SET work_mem='4MB'");
      await sql("ALTER ROLE kp_reader SET temp_file_limit='0'");
      const fill = "SELECT 'crmSurvey','zz-test-'||i,";
      const values =
        "jsonb_build_object('code','private-code-'||i,'label','series-'||i,'rating',4,'notes',repeat('n',1400))";
      if (runtime === "go")
        await sql(
          "INSERT INTO kp_records(module,id,version,data) " +
            fill +
            "1," +
            values +
            " FROM generate_series(1,9996)i",
        );
      else
        await sql(
          "INSERT INTO kp_documents(collection,record,payload) " +
            fill +
            values +
            "::text FROM generate_series(1,9996)i",
        );
      const bounded = await check();
      assert.equal(bounded.complete, false);
      assert.equal(bounded.checked, 10000);
      assert.equal(bounded.duplicates, details.duplicates);
      assert.equal(JSON.stringify(bounded).includes("private-code"), false);
      await sql("DROP INDEX public." + pair.name);
      assert.equal((await inspect(grant)).indexes[0].state, "missing");
      await sql(
        "CREATE INDEX " +
          pair.name +
          " ON public." +
          table +
          " (" +
          id +
          ") WHERE " +
          id +
          " <> 'hidden-definition'",
      );
      const changed = await inspect(grant);
      assert.equal(changed.indexes[0].state, "different");
      assert.equal(changed.indexes[0].scans, undefined);
      assert.equal(JSON.stringify(changed).includes("hidden-definition"), false);
      await sql("REVOKE SELECT ON public." + table + " FROM kp_reader");
      await assert.rejects(inspect(grant));
      await assert.rejects(check());
      assert.equal(project.read().revision, source);
    },
  );
