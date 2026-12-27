const assert = require("node:assert/strict");
const test = require("node:test");
const fixture = require("./fixtures/native-foreign-keys.cjs");

test(
  "Go SQLite validates the native key and Compare versions stops on missing constraints",
  {
    skip: !process.env.KIMEPOP_GO,
    timeout: 240000,
  },
  async (t) => {
    const fs = require("node:fs");
    const path = require("node:path");
    const { root, cli, run } = require("./fixtures/database-review.cjs").fixture(t, "go", "index-pair", "sqlite");
    const dir = path.join(root, "internal/modules/crmSurvey");
    const spec = path.join(
      dir,
      fs.readdirSync(dir).find((name) => name.endsWith(".spec.json")),
    );
    const database = path.join(root, "relations.db");
    const env = { DATABASE_URL: database, DB_DRIVER: "sqlite", KIMEPOP_MIGRATION_ACTOR: "fixture" };
    fs.writeFileSync(path.join(root, ".env"), "DATABASE_URL=" + database + "\nDB_DRIVER=sqlite\n", {
      mode: 0o600,
    });
    fs.writeFileSync(
      spec,
      JSON.stringify({ ...JSON.parse(fs.readFileSync(spec, "utf8")), storage: "relational" }),
    );
    for (const args of [
      ["generate"],
      ["migrate", "create", "initial"],
      ["migrate", "apply"],
      ["migrate", "verify"],
    ])
      run(args, { env });
    const session = require("../gui/project")(root, cli);
    t.after(() => session.console.close());
    const compare = async () => {
      const settings = (await session.console.handle("database", { action: "read" })).revision;
      const before = fs.readFileSync(database);
      const result = await session.migrations.revisionPlan({
        revision: session.read().revision,
        settings,
        compareOnly: true,
        wholeProject: true,
      });
      assert.ok(fs.readFileSync(database).equals(before), "Inspecting a SQLite key changed the file.");
      assert.ok(!("approval" in result || "token" in result));
      return result;
    };
    const db = require("better-sqlite3")(database, { fileMustExist: true });
    t.after(() => db.close());
    db.pragma("foreign_keys=ON");
    const hasKey = () =>
      db
        .pragma("foreign_key_list('kp_native_crmsurvey')")
        .some((key) => key.from === "recordId" && key.table === "kp_records" && key.to === "id");
    assert.ok(hasKey());
    db.exec("BEGIN");
    try {
      db.exec(`INSERT INTO kp_records(module,id,version,data) VALUES ('crmSurvey','sample',1,'{}')`);
      assert.throws(
        () =>
          db.exec(`INSERT INTO kp_native_crmsurvey(module,id,label,rating,"recordId")
      VALUES ('crmSurvey','sample','Example',2,'missing')`),
        (err) => err.code === "SQLITE_CONSTRAINT_FOREIGNKEY",
      );
    } finally {
      db.exec("ROLLBACK");
    }
    assert.equal((await compare()).finding, "matched");
    // The test owns this empty database. Recreate just this native table
    // without its generated business constraint and then restore the original.
    const { sql } = db
      .prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name='kp_native_crmsurvey'")
      .get();
    assert.match(sql, /^CREATE TABLE (?:IF NOT EXISTS )?kp_native_crmsurvey\s*\([^;]+\)$/i);
    const changed = sql.replace(
      /,\s*FOREIGN KEY\(kp_target_\d+,\s*"recordId"\) REFERENCES kp_records\(module,id\)/,
      "",
    );
    assert.ok(sql !== changed, "Expected the generated key declaration.");
    const peers = db
      .prepare(
        "SELECT sql FROM sqlite_schema WHERE type IN ('index','trigger') AND tbl_name='kp_native_crmsurvey' AND sql IS NOT NULL ORDER BY rowid",
      )
      .all();
    const replace = (ddl) =>
      db.transaction(() => {
        db.exec("DROP TABLE kp_native_crmsurvey");
        db.exec(ddl);
        for (const peer of peers) db.exec(peer.sql);
      })();
    replace(changed);
    assert.ok(!hasKey());
    const missing = await compare();
    assert.equal(missing.finding, "drift");
    replace(sql);
    assert.ok(hasKey());
    assert.equal((await compare()).finding, "matched");
  },
);

test("native key discovery only lists approved relational declarations and reads no record values", async () => {
  const inspect = require("../gui/postgres-references");
  const common = { type: "ref", arg: "crmRecord" };
  const owner = {
    name: "crmSurvey",
    behavior: { storage: "relational" },
    fields: [
      { ...common, name: "recordId" },
      { ...common, name: "optionalId", options: { onDelete: "allow" } },
      { ...common, name: "privateId" },
      { ...common, name: "many", array: true },
      { ...common, name: "passwordId" },
    ],
    inspectReferences: ["recordId", "optionalId", "many", "passwordId"],
  };
  const target = { name: "crmRecord", fields: [{ type: "string", name: "title" }], inspectReferences: [] };
  const design = { name: "example", runtime: "go", database: "postgres", modules: [owner, target] };
  const module = (m) => ({ owner: m, collection: m.name });
  let scoped = false;
  const list = () =>
    inspect({
      db: {
        query: async (text) => {
          assert.equal(
            text,
            "SELECT 1 FROM public.kp_scope LIMIT 1",
            "Listing declarations must not read native rows or a schema definition.",
          );
          return { rowCount: Number(scoped) };
        },
      },
      body: { operation: "references" },
      design,
      selected: module(owner),
      tables: [{ name: "kp_scope" }],
      publicFields: (m) => m.fields,
      applicationModule: (_design, name) => {
        assert.equal(name, target.name);
        return module(target);
      },
    });
  const saved = await list();
  assert.equal(saved.kind, "foreign-key");
  assert.deepEqual(
    saved.references.map((r) => r.field),
    ["recordId"],
  );
  scoped = true;
  await assert.rejects(list(), /non-tenant/);
  scoped = false;
  delete target.inspectReferences;
  assert.deepEqual((await list()).references, []);
  delete owner.inspectReferences;
  await assert.rejects(list(), /public reference/);
});

test(
  "Go PostgreSQL compares installed native keys with approved declarations and flags drift without writes",
  {
    skip: !process.env.KP_PRIVATE_PG_BIN || !process.env.KIMEPOP_GO,
    timeout: 300000,
  },
  async (t) => {
    const { session, version, sql, allow, restrict, drop, install, marker, unchangedSnapshot, assertUnchanged } =
      await fixture(t);
    const call = (action, input = {}) => session.console.handle("database", { action, ...input });
    const { revision } = await call("read");
    const { connection } = await call("test", { revision });
    assert.equal(connection.read, "available");
    const list = (overrides = {}) =>
      call("catalog", {
        revision,
        proof: connection.proof,
        source: session.read().revision,
        operation: "references",
        module: "crmSurvey",
        ...overrides,
      });
    const inspect = (overrides = {}) => list({ operation: "reference-check", field: "recordId", ...overrides });
    const ref = { field: "recordId", target: "crmRecord", required: false };
    const saved = await list();
    assert.equal(saved.kind, "foreign-key");
    assert.deepEqual(saved.references, [ref]);
    assert.ok(saved.readOnly);
    const forbidden =
      /kp_native|kp_target|fixture_private|fixtureName|kp_(?:reader|owner|denied)|postgres:\/\/|SELECT |constraintdef|repeated|password|token/i;
    async function verify(status) {
      const before = await unchangedSnapshot();
      const report = await inspect();
      assert.ok(!forbidden.test(JSON.stringify(report)));
      assert.equal(report.readOnly, true);
      assert.equal(report.kind, "foreign-key");
      assert.equal(report.module, "crmSurvey");
      assert.equal(report.state, status);
      assert.ok(Number.isFinite(Date.parse(report.observedAt)));
      for (const [name, value] of Object.entries(ref)) assert.equal(report[name], value);
      for (const key of ["rows", "id", "ids", "values", "sql", "approval", "query", "checked", "orphans"])
        assert.ok(!(key in report));
      await assertUnchanged(before);
    }
    await verify("matched");
    await assert.rejects(inspect({ field: "label" }), /public reference/i);
    await assert.rejects(inspect({ target: "crmSurvey" }), /supported catalog/i);
    await assert.rejects(inspect({ source: "changed" }), /source/i);
    await assert.rejects(inspect({ proof: "changed" }), /test|connection/i);
    await assert.rejects(
      sql(`UPDATE public.kp_native_crmsurvey SET "recordId"='missing' WHERE id='first'`),
      /23503/,
    );
    await assertUnchanged();
    await restrict();
    await verify("unknown");
    await allow();
    await sql("ALTER TABLE public.kp_native_crmsurvey ENABLE ROW LEVEL SECURITY");
    await verify("unknown");
    await sql("ALTER TABLE public.kp_native_crmsurvey DISABLE ROW LEVEL SECURITY");
    await sql(`ALTER TABLE public.kp_native_crmsurvey ADD CONSTRAINT fixture_second
      FOREIGN KEY(${marker},"recordId") REFERENCES public.kp_records(module,id)`);
    await verify("unknown");
    await sql("ALTER TABLE public.kp_native_crmsurvey DROP CONSTRAINT fixture_second");
    await verify("matched");
    await drop();
    await verify("missing");
    await install("pending");
    await verify("unvalidated");
    await sql("ALTER TABLE public.kp_native_crmsurvey VALIDATE CONSTRAINT fixture_private_key");
    await verify("matched");
    await drop();
    await install("cascade");
    await verify("different");
    await drop();
    await sql(
      "ALTER TABLE public.kp_native_crmsurvey ADD COLUMN kp_target_98 TEXT GENERATED ALWAYS AS ('different') STORED",
    );
    await install("other");
    await verify("different");
    await drop();
    await sql("ALTER TABLE public.kp_native_crmsurvey DROP COLUMN kp_target_98");
    await install();
    await verify("matched");
    await sql("ALTER TABLE public.kp_native_crmsurvey DISABLE TRIGGER ALL");
    await verify("inactive");
    await sql("ALTER TABLE public.kp_native_crmsurvey ENABLE TRIGGER ALL");
    await verify("matched");
    await assertUnchanged();
    t.diagnostic(version);
  },
);
