const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { service } = require("./fixtures/workflow-service.cjs");
const { query } = require("../templates/core/utils/query.mjs");
const keys = ["claimId", "version", "quantity"];
const id = "claimId";
test("mutations bind each selected id and version to a detached change", () => {
  const rows = [
    { claimId: "b", version: 2, quantity: 1 },
    { claimId: "a", version: 1, quantity: 2 },
  ];
  const source = query(rows, [...keys, "status"]);
  const patch = { quantity: 9 };
  const plan = source.orderBy(id).bulkUpdate(
    id,
    new Map([
      ["b", patch],
      ["a", { quantity: 4 }],
    ]),
  );
  patch.quantity = 100;
  assert.deepEqual(plan, {
    op: "update",
    queryBatch: [
      { claimId: "a", quantity: 4, version: 1 },
      { claimId: "b", quantity: 9, version: 2 },
    ],
  });
  assert.throws(() =>
    source.bulkUpdate(
      id,
      new Map([
        ["a", patch],
        ["other", patch],
      ]),
    ),
  );
  for (const bad of [{}, { hidden: 1 }, { status: "approved" }, { version: 1 }, { claimId: "x" }])
    assert.throws(() => source.update(id, bad));
  for (const version of [undefined, null, 0, -1, 1.5, "1", Number.MAX_SAFE_INTEGER + 1])
    assert.throws(() => query([{ claimId: "a", version }], keys).restore(id));
  for (const invalid of [
    [],
    [rows[0], rows[0]],
    Array.from({ length: 101 }, (_, i) => ({ claimId: String(i), version: 1 })),
  ])
    assert.throws(() => query(invalid, keys).restore(id));
  assert.throws(() => source.delete(id, " "));
  assert.throws(() => source.archive(id, "a".repeat(1001)));
});
for (const runtime of ["node", "go"])
  for (const database of ["sqlite", "postgres"])
    test(runtime + " " + database + " applies reviewed selections atomically", async (t) => {
      const cleanups = [];
      t.after(async () => {
        for (const close of cleanups.reverse()) await close();
      });
      const owned = { after: (close) => cleanups.push(close), diagnostic: (v) => t.diagnostic(v) };
      const pg =
        database === "postgres" ? await require("./fixtures/private-postgres.cjs")(owned) : undefined;
      if (pg) await pg.sql("CREATE DATABASE kp_workflow");
      const { request, root, env, run, server, design } = await service(
        owned,
        runtime,
        (m) => {
          m.statuses = [];
          m.fields = [m.fields[0]];
          m.behavior = { storage: "relational", recordScope: "creator" };
        },
        pg,
      );
      async function create(user) {
        const result = await request(user, "POST", "", { quantity: 1 });
        assert.equal(result.code, 201);
        return result.data;
      }
      const a = await create("owner"),
        b = await create("owner"),
        c = await create("peer");
      const read = async (row) => (await request("owner", "GET", "/" + row.claimId)).data;
      const audit = async (row) => {
        if (runtime === "node")
          return (
            await request("owner", "GET", "/" + row.claimId + "/audit", undefined, [
              "claim:*",
              "console:audit",
            ])
          ).data;
        if (pg) return pg.sql("SELECT id FROM kp_audit WHERE id=$1", [row.claimId], "kp_workflow");
        const db = require("better-sqlite3")(env.DATABASE_URL, { readonly: true });
        try {
          return db.prepare("SELECT id FROM kp_audit WHERE id=?").all(row.claimId);
        } finally {
          db.close();
        }
      };
      const write = (body, permissions) => request("owner", "PATCH", "/bulk", body, permissions);
      const item = ({ claimId, version }) => ({ claimId, version, quantity: 2 });
      const raw = { op: "update", queryBatch: [item(a), { ...item(b), version: 2 }] };
      assert.equal((await write(raw)).code, 409);
      const make = runtime === "node" ? require(path.join(root, "src/core/utils/query.mjs")).query : query;
      const selection = make([a, b], keys);
      const edits = selection.update(id, { quantity: 2 });
      assert.equal((await write(edits, [])).code, 403);
      assert.equal((await write(make([a, c], keys).update(id, { quantity: 2 }))).code, 403);
      for (const last of [
        item(a),
        { ...item(b), version: null },
        { ...item(b), version: undefined },
        { ...item(b), version: 1.5 },
        { ...item(b), status: "approved" },
        { ...item(b), unknownField: "unrecognized" },
      ])
        assert.equal((await write({ ...raw, queryBatch: [item(a), last] })).code, 400);
      assert.equal((await write({ ...edits, items: [item(a)] })).code, 400);
      assert.equal((await write(selection.restore(id))).code, 400);
      assert.equal((await read(a)).version, 1);
      assert.equal((await audit(a)).length, 1);
      const attempts = await Promise.all([write(edits), write(edits)]);
      assert.deepEqual(attempts.map((x) => x.code).sort(), [200, 409]);
      for (const row of [a, b]) {
        const updated = await read(row);
        assert.equal(updated.quantity, 2);
        assert.equal(updated.version, 2);
        assert.equal((await audit(row)).length, 2);
      }
      if (database === "sqlite") {
        await server.stop();
        const authored = path.join(
          root,
          runtime === "go" ? "internal/analytics/project_mutations_test.go" : "project-query-test.cjs",
        );
        const text =
          runtime === "go"
            ? fs.readFileSync(path.join(__dirname, "../internal/analytics/query_mutations_test.go"), "utf8")
            : 'const {query}=require("./src/core/utils/query.mjs"); require("node:assert/strict").equal(query([{claimId:"a",version:1}],["claimId","version"]).restore("claimId").op,"restore");';
        fs.writeFileSync(authored, text);
        const check = () => {
          assert.equal(fs.readFileSync(authored, "utf8"), text);
          execFileSync(
            runtime === "go" ? "go" : process.execPath,
            runtime === "go" ? ["test", "./internal/analytics"] : [authored],
            { cwd: root, env, stdio: "pipe" },
          );
        };
        check();
        run("upgrade", "--dry-run");
        run("upgrade", "--allow-dirty");
        run("generate");
        check();
        await server.start(design, "test", new AbortController().signal, []);
      }
      const current = make([await read(a), await read(b)], keys);
      const lifecycle = (op, body) =>
        request(
          "owner",
          op === "delete" ? "DELETE" : "PATCH",
          "/bulk" + (op === "delete" ? "" : "/" + op),
          body,
        );
      assert.equal((await lifecycle("archive", selection.archive(id, "stale"))).code, 409);
      assert.equal((await lifecycle("archive", current.archive(id, "finished"))).code, 200);
      const archived = make(
        [a, b].map((row) => ({ ...row, version: 3 })),
        keys,
      );
      assert.equal((await lifecycle("restore", archived.restore(id))).code, 200);
      assert.equal((await lifecycle("delete", current.delete(id, "stale"))).code, 409);
      assert.equal((await read(a)).version, 4);
      assert.equal(
        (await lifecycle("delete", make([await read(a), await read(b)], keys).delete(id, "retired"))).code,
        200,
      );
      // Creator scope in Node denies access when no authorized row exists.
      assert.equal((await request("owner", "GET", "/" + a.claimId)).code, runtime === "node" ? 403 : 404);
      assert.deepEqual((await request("owner", "GET")).data, []);
    });
test("node listeners only see committed writes and unsupported storage is rejected", async (t) => {
  const { EventHandler } = require("../templates/core/events/event");
  const sql = require("../templates/core/db/sql");
  const { review } = require("../templates/core/db/queryBatch");
  const bulk = { action: "update", idField: "claimId" };
  const command = { op: "update", queryBatch: [{ claimId: "a", version: 1, quantity: 2 }] };
  assert.throws(() => review(command, bulk), /SQL/);
  await sql.connect({ driver: "sqlite", uri: ":memory:" }, true);
  t.after(() => sql.disconnect());
  const events = new EventHandler();
  const seen = [];
  events.subscribe("write", (x) => seen.push([x, sql.inTransaction()]));
  const rejected = { statusCode: 409 };
  assert.equal(
    await review(command, bulk).execute(async () => {
      events.publish("write", "rolled back");
      return rejected;
    }),
    rejected,
  );
  assert.deepEqual(seen, []);
  const lifecycle = review(
    {
      op: "restore",
      queryBatch: [
        { claimId: "a", version: 1 },
        { claimId: "b", version: 1 },
      ],
    },
    { ...bulk, action: "restore" },
  );
  await assert.rejects(
    lifecycle.execute(async () => {
      lifecycle.input.ids.pop();
      lifecycle.version("a");
      events.publish("write", "partial");
      return { statusCode: 200, body: { data: [{ claimId: "a", version: 2 }] } };
    }),
    /confirm every reviewed change/,
  );
  assert.deepEqual(seen, []);
  const protectedField = review(command, bulk);
  assert.throws(() =>
    protectedField.version("a", ["quantity"], {
      fields: [{ name: "quantity", classification: "restricted" }],
    }),
  );
  const accepted = review(command, bulk);
  await accepted.execute(async () => {
    accepted.version("a", ["quantity"]);
    events.publish("write", "committed");
    assert.deepEqual(seen, []);
    return { statusCode: 200, body: { data: [{ claimId: "a", version: 2 }] } };
  });
  assert.deepEqual(seen, [["committed", false]]);
});
