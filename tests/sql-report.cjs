const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os"),
  { spawnSync } = require("node:child_process");
const { condition: w, all, any } = require("../templates/core/utils/query.mjs");
const stock = { tenant: "east", subject: "maker", purpose: "stock", revision: "v1" };
const fixture = (file) =>
  fs.readFileSync(path.resolve(__dirname, "../internal/analytics/testdata", file), "utf8");
function dependencyCheck(driver) {
  if (driver === "postgres" && !process.env.KP_PRIVATE_PG_BIN) return "set KP_PRIVATE_PG_BIN";
  for (const name of ["knex", driver === "sqlite" ? "better-sqlite3" : "pg"]) {
    try {
      require.resolve(name);
    } catch {
      return "install " + name + " in the test environment";
    }
  }
  return false;
}
for (const driver of ["sqlite", "postgres"])
  test(
    driver + " generated SQL reports agree across Go and Node.js",
    { skip: dependencyCheck(driver) },
    async (t) => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-sql-"));
      t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
      const run = (args, cwd = tmp) => {
        const r = spawnSync(process.execPath, [require.resolve("../bin/cli"), ...args], {
          cwd,
          encoding: "utf8",
        });
        assert.equal(r.status, 0, "CLI " + args[0] + " failed");
      };
      run(["new", "inventory", "--db", driver]);
      const root = path.join(tmp, "inventory"),
        source = path.join(root, "src/core/utils/query-sql.mjs");
      assert.ok(fs.existsSync(source), "missing generated SQL report library");
      const { sqlReport } = require(source);
      const dbConfig = {
        client: driver === "sqlite" ? "better-sqlite3" : "pg",
        connection: { filename: ":memory:" },
        useNullAsDefault: true,
        pool: { min: 1, max: 1 },
      };
      if (driver === "postgres") {
        const pg = await require("./fixtures/private-postgres.cjs")(t);
        await pg.sql("CREATE DATABASE kp_report");
        dbConfig.connection = pg.uri("kp_report");
        t.diagnostic(pg.version);
      }
      const result = spawnSync("go", ["test", "-count=1", "-run", "^TestSQLReport", "./internal/analytics"], {
        cwd: path.resolve(__dirname, ".."),
        env: { ...process.env, KP_SQL_REPORT_TEST_DB: driver === "postgres" ? dbConfig.connection : "" },
        encoding: "utf8",
        timeout: 90000,
      });
      assert.equal(result.status, 0, "Go SQL contract failed");
      const db = require("knex")(dbConfig);
      t.after(() => db.destroy());
      for (const stmt of fixture("reports.sql").split(";")) if (stmt.trim()) await db.raw(stmt);
      const orders = sqlReport("kp_report_orders", stock, ["code", "area", "units", "price"]);
      const sales = sqlReport("kp_report_sales", stock, ["parent", "units"]).filter(w("units", "gt", 0));
      const summary = orders
        .annotate("gross", "units", "*", "price")
        .correlate("sold", "code", sales, "parent", ["sum", "units"]);
      const tests = [
        summary
          .annotate("remaining", "units", "-", "sold")
          .filter(all(w("sold", "gt", 0), any(w("area", "exact", "West"), w("code", "exact", "D"))))
          .values("code", "gross", "sold", "remaining")
          .orderBy("-gross"),
        summary
          .groupBy("area")
          .aggregate({ records: ["count"], turnover: ["sum", "gross"] })
          .having(w("records", "gt", 1))
          .orderBy("area"),
        summary
          .correlate("sales", "code", sales, "parent", ["count"])
          .exclude(w("sold", "gt", 0))
          .values("code", "sold", "sales"),
        orders.values("area").distinct().orderBy("area"),
        summary
          .correlate("seen", "code", sales, "parent", ["exists"])
          .filter(w("seen", "exact", true))
          .values("code")
          .orderBy("-code")
          .slice(1, 2),
        orders.filter(w("code", "in", ["B", "G"])).values("code"),
        orders.filter(w("code", "exact", "unknown' OR code='A")),
        orders
          .join(sales, "code", "parent", { item: "units" }, "left")
          .values("code", "item")
          .orderBy("code", "item"),
        summary
          .window("ranking", "rank", ["area"], ["-gross"])
          .window("running", "running_sum", ["area"], ["-gross"], "gross")
          .values("code", "ranking", "running")
          .orderBy("code"),
        orders.values("code").difference(orders.filter(w("area", "exact", "West")).values("code")),
        orders
          .filter(w("code", "exact", "C"))
          .union(orders.filter(w("code", "exact", "B")))
          .values("code")
          .orderBy("code"),
        orders
          .intersection(orders.filter(w("area", "icontains", "we")))
          .values("code")
          .orderBy("code"),
        orders.filter(w("area", "icontains", "%")),
        orders.inQuery("code", sales, "parent").values("code").orderBy("code"),
      ];
      const expected = JSON.parse(fixture("report-results.json"));
      for (const [i, query] of tests.entries()) assert.deepEqual(await query.list(db), expected[i]);
      const ordered = summary.orderBy("-sold", "code"),
        page = ordered.slice(1, 2),
        empty = ordered.slice(2, 2);
      for (const [query, size] of [
        [summary, 3],
        [page, 1],
        [empty, 0],
        [tests[1], 1],
        [tests[3], 2],
        [orders.filter(w("code", "in", ["D", "E", "F", "G", "hidden"])), 0],
      ]) {
        assert.equal(await query.count(db), size);
        assert.equal(await query.exists(db), size > 0);
      }
      assert.equal((await ordered.first(db)).code, "A");
      assert.equal((await ordered.last(db)).code, "C");
      assert.equal((await page.first(db)).code, "B");
      assert.equal((await page.last(db)).code, "B");
      assert.equal((await page.get(db)).code, "B");
      assert.equal((await orders.get(db, w("code", "exact", "C"))).code, "C");
      await assert.rejects(empty.get(db), { code: "NO_ROWS" });
      await assert.rejects(orders.get(db), { code: "MULTIPLE_ROWS" });
      await assert.rejects(orders.get(db, w("secret", "exact", "omit")), TypeError);
      await assert.rejects(page.get(db, w("code", "exact", "B")), TypeError);
      await assert.rejects(orders.values("code").valuesList(db, "price"), TypeError);
      for (const edge of ["first", "last"]) {
        await assert.rejects(orders[edge](db), TypeError);
        assert.equal(await empty[edge](db), null);
      }
      await assert.rejects(ordered.valuesList(db, "secret"), TypeError);
      assert.deepEqual(await ordered.valuesList(db, "code"), ["A", "B", "C"]);
      assert.deepEqual(await ordered.slice(2, 3).valuesList(db, "sold"), [null]);
      const child = sales.orderBy("-units");
      const parent = orders.values("code").orderBy("-code");
      assert.deepEqual(await parent.slice(1, 3).prefetch(db, "items", "code", child, "parent", "units"), [
        { code: "B", items: [{ units: 1 }] },
        { code: "A", items: [{ units: 2 }, { units: 1 }] },
      ]);
      assert.deepEqual(await parent.slice(0, 1).prefetch(db, "items", "code", child, "parent", "units"), [
        { code: "C", items: [] },
      ]);
      const foreign = sqlReport("kp_report_sales", { ...stock, purpose: "audit" }, [
        "parent",
        "units",
      ]).orderBy("units");
      for (const bad of [sales, child.slice(0, 1), foreign])
        await assert.rejects(
          parent.slice(0, 0).prefetch(db, "items", "code", bad, "parent", "units"),
          TypeError,
        );
      await assert.rejects(parent.prefetch(db, "code", "code", child, "parent", "units"), TypeError);
      await assert.rejects(parent.prefetch(db, "items", "code", child, "parent", "secret"), TypeError);
      const tx = await db.transaction();
      try {
        await tx.raw(`WITH RECURSIVE numbers(n) AS (
          VALUES (1) UNION ALL SELECT n+1 FROM numbers WHERE n<10001
        ) INSERT INTO orders(kp_tenant,kp_subject,kp_purpose,kp_revision,code,area,units,archived)
        SELECT 'east','maker','stock','v1',CAST(n AS TEXT),'large',n,0 FROM numbers`);
        const large = orders.filter(w("area", "exact", "large")).orderBy("units");
        assert.equal(await large.count(tx), 10001);
        assert.equal((await large.last(tx)).code, "10001");
        assert.equal(await large.slice(10001, 10002).exists(tx), false);
        assert.equal((await large.valuesList(tx, "code")).length, 10000);
        for (const [records, key] of [
          [large, "area"],
          [large.slice(0, 800), "code"],
          [large.slice(0, 1), "area"],
        ])
          await assert.rejects(records.prefetch(tx, "items", key, large, key, "units"), TypeError);
      } finally {
        await tx.rollback();
      }
      await db("orders").update({ units: 20 }).where({ code: "A" });
      assert.equal((await tests[0].list(db))[0].code, "A");
      const saved = fs.readFileSync(source);
      const keep = path.join(root, "src/stock-report.mjs");
      fs.writeFileSync(keep, "// authored report\n");
      fs.unlinkSync(source);
      run(["upgrade", "--dry-run"], root);
      assert.equal(fs.existsSync(source), false);
      run(["upgrade", "--allow-dirty"], root);
      run(["generate"], root);
      assert.equal(fs.readFileSync(keep, "utf8"), "// authored report\n");
      assert.deepEqual(fs.readFileSync(source), saved);
    },
  );
test("SQL report query rejects hidden columns, unchecked scopes, expression strings and excess work", () => {
  const { sqlReport } = require("../templates/core/utils/query-sql.mjs");
  const q = sqlReport("kp_report_orders", stock, ["code", "units"]);
  for (const invalid of [
    () => sqlReport("kp_records", stock, ["units"]),
    () => sqlReport("kp_report_orders", {}, ["units"]),
    () => sqlReport("kp_report_orders", stock, ["kp_subject"]),
    () => q.filter(w("secret", "gt", 0)),
    () => q.values("secret"),
    () => q.annotate("code", "units", "+", "units"),
    () => q.orderBy("-secret"),
    () => q.slice(2, 1),
    () =>
      q.correlate(
        "n",
        "code",
        sqlReport("kp_report_sales", { ...stock, tenant: "west" }, ["parent"]),
        "parent",
        ["exists"],
      ),
    () => q.annotate("n", "units", "OR", "units"),
    () =>
      q.filter(
        w(
          "code",
          "in",
          Array.from({ length: 900 }, (_, i) => i),
        ),
      ),
    () => q.orderBy("units").values("code"),
  ])
    assert.throws(invalid);
  const { text, args } = q.filter(w("code", "exact", "fixture")).sql();
  assert.doesNotMatch(text, /fixture|maker/);
  assert.equal(args.length, 5);
  assert.throws(() => {
    let deep = q;
    for (let i = 0; i < 32; i++) deep = deep.filter(w("units", "gt", 1));
  });
});
test("read methods issue bounded SQL without loading the whole report", async () => {
  const { sqlReport } = require("../templates/core/utils/query-sql.mjs");
  const q = sqlReport("kp_report_orders", stock, ["code", "units"]).orderBy("-units", "code");
  const statements = [];
  const db = {
    client: { config: { client: "better-sqlite3" } },
    async raw(text, args) {
      statements.push(text);
      assert.deepEqual(args, Object.values(stock));
      return [{ code: "A", units: 1, total: 1 }];
    },
  };
  assert.equal(await q.count(db), 1);
  assert.equal(await q.exists(db), true);
  await q.first(db);
  await q.last(db);
  await q.get(db);
  await q.valuesList(db, "code");
  assert.match(statements[0], /^SELECT COUNT\(\*\)/);
  assert.doesNotMatch(statements[0], /LIMIT 10000/);
  assert.match(statements[1], /EXISTS/);
  assert.match(statements[2], /LIMIT 1\b/);
  assert.match(statements[3], /NULLS FIRST.*LIMIT 1\b/);
  assert.match(statements[4], /LIMIT 2\b/);
  assert.match(statements[5], /^SELECT b\."code" FROM/);
  statements.length = 0;
  const recording = {
    client: db.client,
    async raw(text) {
      statements.push(text);
      return statements.length === 1
        ? [
            { code: "A", units: 1 },
            { code: "A", units: 2 },
            { code: null, units: 3 },
          ]
        : [{ code: "A", units: 5 }];
    },
  };
  const joined = await q.prefetch(recording, "items", "code", q, "code", "units");
  assert.equal(statements.length, 2);
  joined[0].items[0].units = 10;
  assert.deepEqual(joined[1].items, [{ units: 5 }]);
  assert.deepEqual(joined[2].items, []);
});
