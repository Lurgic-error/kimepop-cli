const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const { normalizeSpec, specFileBody } = require("../utils/spec");

test("Node relational declarations survive regeneration and reject unsupported layouts", () => {
  const raw = { name: "item", storage: "relational", fields: { price: { type: "integer" } } };
  const normalized = normalizeSpec(raw);
  assert.equal(specFileBody(normalized).storage, "relational");
  for (const bad of [
    { storage: "other" },
    { fields: { a: { type: "string", array: true } } },
    { fields: { kp_record: { type: "text" } } },
    { fields: { qty: { type: "integer" }, Qty: { type: "integer" } } },
    { fields: { address: { type: "object" } } },
    { indexes: [{ fields: { price: 1 }, options: { sparse: true } }] },
  ])
    assert.throws(() => normalizeSpec({ ...raw, ...bad }), /relational|object|reserved/i);
});

function available(name) {
  try {
    return Boolean(require.resolve(name));
  } catch {
    return false;
  }
}

const startup = `
  const {connectDatabase,disconnectDatabase} = require("./src/db");
  connectDatabase().catch(error => {
    if (/Schema revision differs/.test(error.message)) process.exitCode=41;
    else if (/Relational schema changed|Inconsistent native projection/.test(error.message)) process.exitCode=42;
    else process.exitCode=43;
  }).finally(disconnectDatabase);
`;
const requestScript = `
  const { createApp } = require("./src/app");
  const { connectDatabase, disconnectDatabase } = require("./src/db");
  const jwt = require("jsonwebtoken");
  const http = require("supertest");
  const assert = require("node:assert/strict");
  (async () => {
    await connectDatabase();
    const app = createApp();
    const call = async (route, payload, permissions = ["warehouse:*", "item:*"], method = payload ? "post" : "get") => {
      const auth = jwt.sign({ userId:"tester", permissions }, process.env.JWT_SECRET, { expiresIn:"2m" });
      const req = http(app)[method]("/api/v1/"+route).set("Authorization","Bearer "+auth);
      return payload ? req.send(payload) : req;
    };
    const get = async () => {
      const res = await call("items");
      assert.equal(res.status,200);
      return res.body.data;
    };
    const items = await get();
    const warehouse = items.length ? items[0].warehouse : (await call("warehouses", {title:"East"})).body.data.warehouseId;
    const item = { warehouse, label:"First", units:2, active:false };
    assert.equal((await call("items",item,["item:read"])).status,403);
    if (!items.length) {
      assert.equal((await call("items",item)).status,201);
    } else {
      assert.equal(items[0].units,2);
      assert.equal(items[0].active,false);
      const res = await Promise.all([1,2].map(() => call("items",{...item, label:"Second"})));
      assert.deepEqual(res.map(r=>r.status).sort(),[201,409]);
      const id = items[0].itemId;
      const changed = await call("items/"+id,{units:4},undefined,"patch");
      assert.equal(changed.status,200);
      assert.equal((await get()).find(r=>r.itemId === id).units,4);
      assert.equal((await get()).length,2);
      const {joinRelated} = require("./src/core");
      const {itemModel} = require("./src/modules/item/models/itemModel");
      const {warehouseModel} = require("./src/modules/warehouse/models/warehouseModel");
      const page = await get();
      const warehousePage = (await call("warehouses")).body.data;
      const sources = page.map(({itemId,warehouse,version})=>({itemId,warehouse,version}));
      const targets = warehousePage.map(({warehouseId,title,version})=>({warehouseId,title,version}));
      const match = options => joinRelated({from:itemModel,to:warehouseModel,via:"warehouse",sources,targets,...options});
      assert.deepEqual(await match(),sources.map(source=>({source,target:targets[0]})));
      assert.deepEqual(await match({targets:[]}),[]);
      assert.deepEqual(await match({sources:items}),[], "a stale source is omitted");
      assert.deepEqual(await match({targets:[{...targets[0],version:10}]}),[]);
      assert.deepEqual(await match({sources:sources.map(({warehouse,...rest})=>rest)}),[]);
      await assert.rejects(match({via:"units"}));
      await assert.rejects(match({targets:[...targets,...targets]}));
      await assert.rejects(match({sources:[{}]}));
      await assert.rejects(match({to:itemModel}));
    }
  })().catch(error=>{console.error(error.name, error.message, error.stack.split("\\n").slice(1,3));process.exitCode=1;}).finally(disconnectDatabase);
`;

for (const driver of ["sqlite", "postgres"])
  test(
    "generated Node " + driver + " native tables, upgrade, joins and key enforcement",
    {
      timeout: 180000,
      skip:
        !["knex", "mingo", "supertest", driver === "sqlite" ? "better-sqlite3" : "pg"].every(available) ||
        (driver === "postgres" && !process.env.KP_PRIVATE_PG_BIN),
    },
    async (t) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-native-node-"));
      t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
      const root = path.join(dir, "inventory");
      const pg = driver === "postgres" && (await require("./fixtures/private-postgres.cjs")(t));
      if (pg) {
        await pg.sql("CREATE DATABASE kp_native");
        t.diagnostic(pg.version);
      }
      const uri = pg ? pg.uri("kp_native") : path.join(dir, "inventory.db");
      const env = {
        HOME: dir,
        PATH: process.env.PATH,
        NODE_PATH: process.env.NODE_PATH,
        DB_DRIVER: driver,
        DATABASE_URL: uri,
        AUTH_MODE: "jwt",
        JWT_SECRET: randomBytes(48).toString("hex"),
        NODE_ENV: "test",
        LOG_LEVEL: "silent",
      };
      const execute = (...args) =>
        spawnSync(process.execPath, args[0] === "-e" ? args : [require.resolve("../bin/cli"), ...args], {
          cwd: args[0] === "new" ? dir : root,
          env,
          encoding: "utf8",
          timeout: 45000,
        });
      const run = (...args) => {
        const result = execute(...args);
        assert.equal(result.status, 0, args[0] + " " + result.stderr.slice(0, 600));
        return result.stdout;
      };
      run("new", "inventory", "--db", driver);
      run("m", "warehouse", "-f", "title:string!", "--module-options", '{"storage":"relational"}');
      run("m", "item", "-f", "warehouse:ref(warehouse)!,label:string!,units:integer!,active:boolean");
      const edit = (name, changes) => {
        const file = path.join(root, "src/modules", name, name + ".spec.js");
        delete require.cache[require.resolve(file)];
        fs.writeFileSync(
          file,
          "module.exports = " + JSON.stringify({ ...require(file), ...changes }, null, 2) + ";\n",
        );
      };
      const warehouse = require(path.join(root, "src/modules/warehouse/warehouse.spec.js"));
      assert.equal(warehouse.storage, "relational");
      edit("warehouse", {
        fields: { ...warehouse.fields, privateNote: { type: "string", internal: true } },
      });
      edit("item", { indexes: [{ fields: { warehouse: 1, label: 1 }, options: { unique: true } }] });
      const policy = path.join(root, "src/modules/item/policies/item.policy.js");
      fs.appendFileSync(policy, "\n// authored marker\n");
      const authored = fs.readFileSync(policy, "utf8");
      const migrate = (name) => {
        run("generate");
        assert.equal(fs.readFileSync(policy, "utf8"), authored);
        run("migrate", "create", name);
        run("migrate", "apply");
        run("migrate", "verify");
        run("migrate", "apply");
      };
      migrate("initial");
      run("-e", requestScript);
      const sqlite = !pg && require("better-sqlite3")(uri);
      if (sqlite) {
        sqlite.pragma("foreign_keys=ON");
        t.after(() => sqlite.close());
        t.diagnostic(sqlite.prepare("SELECT sqlite_version() AS v").get().v);
      }
      async function sql(statement) {
        if (pg) return pg.sql(statement, [], "kp_native");
        const query = sqlite.prepare(statement);
        return query.reader ? query.all() : query.run();
      }
      assert.deepEqual(await sql("SELECT title FROM kp_native_warehouse"), [{ title: "East" }]);
      await assert.rejects(sql('SELECT w."privateNote" FROM kp_native_warehouse w'), /42703|no such column/);
      edit("item", { storage: "relational" });
      run("upgrade", "--allow-dirty");
      run("generate");
      assert.equal(fs.readFileSync(policy, "utf8"), authored);
      run("migrate", "create", "add-items");
      assert.equal(execute("-e", startup).status, 41, "refuse startup before migration");
      // Simulate a pre-existing orphan in the private envelope store.
      const { payload: before, record } = (
        await sql("SELECT record,payload FROM kp_documents WHERE collection='item'")
      )[0];
      const set = (value) =>
        sql(
          "UPDATE kp_documents SET payload='" +
            value.replaceAll("'", "''") +
            "' WHERE collection='item' AND record='" +
            record.replaceAll("'", "''") +
            "'",
        );
      await set(JSON.stringify({ ...JSON.parse(before), warehouse: "missing" }));
      const failed = execute("migrate", "apply");
      assert.equal(failed.status, 1);
      assert.match(failed.stderr, /relational tables/);
      await assert.rejects(sql("SELECT * FROM kp_native_item"), /42P01|no such table/);
      assert.equal(
        (await sql("SELECT record FROM kp_documents WHERE collection='_schema_revisions'")).length,
        1,
      );
      await set(before);
      run("migrate", "apply");
      run("migrate", "verify");
      run("migrate", "apply");
      run("-e", requestScript);
      const join =
        'SELECT title,label,CAST(units AS INTEGER) AS units FROM kp_native_item i JOIN kp_native_warehouse w ON i.warehouse=w."warehouseId" ORDER BY label';
      const expected = [
        { title: "East", label: "First", units: 4 },
        { title: "East", label: "Second", units: 2 },
      ];
      assert.deepEqual(await sql(join), expected);
      await assert.rejects(sql("UPDATE kp_native_item SET warehouse='missing'"), /23503|FOREIGN KEY/);
      await assert.rejects(sql("UPDATE kp_native_item SET label='First'"), /23505|UNIQUE/);
      await assert.rejects(sql("UPDATE kp_native_item SET units=NULL"), /23502|NOT NULL/);
      await assert.rejects(sql("DELETE FROM kp_native_warehouse"), /23503|FOREIGN KEY/);
      assert.deepEqual(await sql(join), expected);
      await assert.rejects(
        set(JSON.stringify({ ...JSON.parse(before), warehouse: "missing" })),
        /23503|FOREIGN KEY/,
      );
      assert.deepEqual(await sql(join), expected);
      // A native release cannot downgrade or reshape without an explicit recovery.
      run("-e", startup);
      const itemFile = path.join(root, "src/modules/item/item.spec.js");
      delete require.cache[require.resolve(itemFile)];
      const original = require(itemFile);
      const { active, ...withoutActive } = original.fields;
      for (const patch of [{ indexes: [] }, { fields: withoutActive }, { storage: undefined }]) {
        edit("item", patch);
        run("generate");
        assert.equal(execute("-e", startup).status, 41);
        assert.match(execute("migrate", "diff").stderr, /installed relational layout/);
        edit("item", original);
      }
      run("generate");
      run("migrate", "verify");
      // Exercise an actual independent restore, including the native objects.
      if (!pg || process.env.KP_RELATIONAL_BACKUPS === "1") {
        env.KIMEPOP_BACKUP_PATH = path.join(dir, pg ? "saved.kpbackup" : "saved.db");
        const target = pg ? "kp_recovered" : path.join(dir, "recovered.db");
        const receipt = JSON.parse(run("backup"));
        assert.equal(receipt.revision, 2);
        run("restore", target, receipt.sha256);
        env.DATABASE_URL = pg ? pg.uri(target) : target;
        run("migrate", "verify");
        run("-e", startup);
        if (pg) assert.deepEqual(await pg.sql(join, [], target), expected);
        else {
          const restored = require("better-sqlite3")(target, { readonly: true });
          try {
            assert.deepEqual(restored.prepare(join).all(), expected);
          } finally {
            restored.close();
          }
        }
        env.DATABASE_URL = uri;
        t.diagnostic(
          "Verified the relational schema, service startup and joined rows on a separate restore.",
        );
      }
      // An unrelated schema marker must not be accepted as part of this application.
      await sql(
        "INSERT INTO kp_documents(collection,record,payload) VALUES('_native_schema','kp_native_unexpected','stale')",
      );
      assert.equal(execute("-e", startup).status, 42);
      assert.equal(execute("migrate", "verify").status, 1);
      await sql(
        "DELETE FROM kp_documents WHERE collection='_native_schema' AND record='kp_native_unexpected'",
      );
      await sql(
        pg ? "ALTER TABLE kp_documents DISABLE TRIGGER kp_sync_item" : "DROP TRIGGER kp_native_item_u",
      );
      assert.equal(execute("migrate", "verify").status, 1);
      assert.equal(execute("-e", startup).status, 42, "service must detect a missing or disabled trigger");
    },
  );

for (const driver of ["sqlite", "postgres"])
  test(
    "native " + driver + " narrows typed ranges and bounded memberships without filtering private fields",
    {
      skip:
        !available("knex") ||
        !available(driver === "postgres" ? "pg" : "better-sqlite3") ||
        (driver === "postgres" && !process.env.KP_PRIVATE_PG_BIN),
    },
    async (t) => {
      let connection = { filename: ":memory:" };
      if (driver === "postgres") {
        const pg = await require("./fixtures/private-postgres.cjs")(t);
        await pg.sql("CREATE DATABASE kp_read");
        connection = pg.uri("kp_read");
      }
      const db = require("knex")({
        client: driver === "postgres" ? "pg" : "better-sqlite3",
        connection,
        useNullAsDefault: true,
      });
      t.after(() => db.destroy());
      const plan = {
        collection: "claim",
        columns: [
          { name: "quantity", type: "integer" },
          { name: "label", type: "string" },
        ],
      };
      await db.schema.createTable("kp_read_claim", (table) => {
        table.integer("quantity");
        table.text("label");
        table.boolean("kp_matches");
        table.text("kp_payload");
      });
      const data = [
        { quantity: null, label: "blank" },
        { quantity: 2, label: "two" },
        { quantity: 10, label: "ten" },
        { quantity: 11, label: "eleven" },
      ];
      await db("kp_read_claim").insert(
        data.map((row) => ({ ...row, kp_matches: true, kp_payload: JSON.stringify(row) })),
      );
      const fetch = (filter) => require("../templates/core/db/relational").rows(db, plan, filter);
      assert.deepEqual(await fetch({ quantity: { $gt: 2, $lte: 10 } }), [data[2]]);
      assert.deepEqual(await fetch({ quantity: { $gte: 2, $lt: 10 } }), [data[1]]);
      assert.deepEqual(await fetch({ label: { $in: ["two", "absent"] } }), [data[1]]);
      assert.deepEqual(await fetch({ quantity: { $in: [] } }), []);
      for (const filter of [
        { quantity: { $in: [null, 10] } },
        { quantity: { $gt: "2" } },
        { label: { $in: [/ten/] } },
        { secret: { $in: ["two"] } },
        { label: { $lt: "two" } },
      ])
        assert.equal((await fetch(filter)).length, 4);
    },
  );
