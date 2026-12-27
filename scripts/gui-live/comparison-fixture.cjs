// Fixtures for the read-only comparison. All DDL is restricted to the
// temporary directory or the database created by verify-gui-live.sh.
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { randomBytes, createHash } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const live = process.env.KP_LIVE_FIXTURE === "1";
const repo = live ? process.env.R : path.resolve(__dirname, "../..");

module.exports = async function prepare(t, runtime, driver) {
  const go = runtime === "go";
  const sqlite = driver === "sqlite";
  const mongo = driver === "mongodb";
  if (
    !sqlite &&
    (!live || process.cwd() !== __dirname || !/^kpguide[0-9a-f]{8}$/.test(require("./env.cjs").cfg.tag))
  )
    throw Error("Use the disposable test runner");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-compare-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, "journal");
  const name = "kpcompare" + randomBytes(5).toString("hex");
  const env = sqlite
    ? {
        ...process.env,
        DATABASE_URL: path.join(root, "journal.db"),
        DB_DRIVER: driver,
        NODE_ENV: "test",
        LOG_LEVEL: "silent",
        APP_ENV: "development",
        AUTH_MODE: "dev",
        KIMEPOP_MIGRATION_ACTOR: "fixture-operator",
      }
    : require("./env.cjs").db(runtime, driver, name, true);
  env.KIMEPOP_GUI_HOME = path.join(dir, "private");
  env.KIMEPOP_NODE_CLI = path.join(repo, "bin/cli.js");
  for (const key of [
    "DATABASE_URL",
    "DB_DRIVER",
    "MONGO_URI",
    "MYSQL_SERVER_PUBLIC_KEY_FILE",
    "KIMEPOP_GUI_HOME",
    "KIMEPOP_NODE_CLI",
  ]) {
    const prior = process.env[key];
    t.after(() => {
      if (prior == null) delete process.env[key];
      else process.env[key] = prior;
    });
    if (env[key] != null) process.env[key] = env[key];
  }
  const binary = go ? [env.KIMEPOP_GO] : [process.execPath, env.KIMEPOP_NODE_CLI];
  const run = (cwd, ...args) => {
    const task = spawnSync(binary[0], [...binary.slice(1), ...args], {
      cwd,
      env,
      encoding: "utf8",
      timeout: 90000,
    });
    if (task.status !== 0) {
      const hint = /(?:permission|connect|database|invalid|indexes|missing|syntax|duplicate)/i.exec(
        task.stderr || "",
      );
      throw Error("Fixture setup " + args[0] + " failed · " + (hint?.[0] || task.status));
    }
    return task.stdout;
  };
  const cli = (...args) => run(root, ...args);
  run(dir, "new", "journal", "--db", driver);
  cli(
    "m",
    "product",
    "-f",
    "name:string!,region:string!",
    "--module-options",
    JSON.stringify({ indexes: [{ fields: { name: 1, region: -1 } }] }),
  );
  cli("migrate", "create", "baseline");
  cli("migrate", "apply");
  cli("migrate", "verify");
  const session = require(repo + "/gui/project")(root, binary);
  t.after(() => session.console.close());
  const sqliteDb = () => require("better-sqlite3")(env.DATABASE_URL, { fileMustExist: true });
  const mysql = (query) => require("./env.cjs").sql("mysql", name, query);
  const db = async (work) => {
    if (sqlite) {
      const file = sqliteDb();
      try {
        return await work(file);
      } finally {
        file.close();
      }
    }
    assert.ok(mongo);
    const client = new (require("mongodb").MongoClient)(env.MONGO_URI);
    try {
      return await work(client.db());
    } finally {
      await client.close();
    }
  };
  const collection = go ? "kp_documents" : "products";
  let index;
  async function install() {
    if (go && sqlite) index = "kp_audit_record";
    else if (mongo && !go) {
      const job = spawnSync(
        process.execPath,
        [
          "-e",
          `
        const model=require("./src/modules/product/models/productModel").productModel;
        (async()=>{
          await model.db.openUri(process.env.MONGO_URI,{autoIndex:false});
          try { await model.createIndexes() } finally { await model.db.close() }
        })().catch(()=>process.exit(1))
      `,
        ],
        { cwd: root, env, timeout: 30000 },
      );
      assert.equal(job.status, 0, "Initialize the generated model indexes");
      index = "name_1_region_-1";
    } else {
      const plan = JSON.parse(cli("indexes", "plan", "product", "--json"));
      assert.equal(plan.create.length, 1);
      index = plan.create[0].name;
      cli("indexes", "apply", "product", "--approve", plan.approval, "--json");
    }
    assert.match(index, /^(?:kp_ix_[0-9a-f]{12}_[0-9a-f]{20}|kp_audit_record|name_1_region_-1)$/);
  }
  async function drop(core = false) {
    const label = core ? "kp_documents_bucket" : index;
    if (mongo) return db((conn) => conn.collection(collection).dropIndex(label));
    if (sqlite) return db((conn) => conn.exec("DROP INDEX " + label));
    return mysql("DROP INDEX " + label + " ON kp_documents");
  }
  async function replace() {
    if (mongo) return db((conn) => conn.collection(collection).createIndex({ name: -1 }, { name: index }));
    if (sqlite) return db((conn) => conn.exec("CREATE INDEX " + index + " ON kp_documents (record)"));
    return mysql("CREATE INDEX " + index + " ON kp_documents (" + (go ? "revision" : "record") + ")");
  }
  async function removeOwnership() {
    if (mongo) return db((conn) => conn.collection("kp_index_registry").deleteOne({ _id: index }));
    if (sqlite) return db((conn) => conn.prepare("DELETE FROM kp_index_registry WHERE name=?").run(index));
    return mysql("DELETE FROM kp_index_registry WHERE name='" + index + "'");
  }
  function addExcludedField() {
    assert.ok(!go && mongo);
    const file = path.join(root, "src/modules/product/product.spec.js");
    const spec = require(file);
    spec.fields.keyMaterial = { type: "string", index: true };
    fs.writeFileSync(file, "module.exports = " + JSON.stringify(spec));
    cli("generate");
    cli("migrate", "create", "additional");
    cli("migrate", "apply");
  }
  async function hideCollection() {
    assert.ok(!go && mongo);
    return db((conn) => conn.collection(collection).rename("previousproducts"));
  }
  async function snapshot() {
    const hash = (value) => createHash("sha256").update(value).digest("hex");
    if (sqlite) return hash(fs.readFileSync(env.DATABASE_URL));
    if (mongo)
      return db(async (conn) => {
        const out = [];
        const names = (await conn.listCollections().toArray()).map((item) => item.name).sort();
        for (const key of names) {
          const table = conn.collection(key);
          out.push([key, await table.listIndexes().toArray(), await table.find({}).sort({ _id: 1 }).toArray()]);
        }
        return hash(JSON.stringify(out));
      });
    const names = mysql("SHOW TABLES").split("\n");
    assert.ok(names.every((x) => /^[a-z0-9_]+$/.test(x)));
    return hash(names.map((key) => mysql("SHOW CREATE TABLE " + key + "; SELECT * FROM " + key)).join("\n"));
  }
  return { root, session, install, drop, replace, snapshot, removeOwnership, addExcludedField, hideCollection };
};
