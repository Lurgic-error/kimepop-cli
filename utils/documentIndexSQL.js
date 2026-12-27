// This adapter only operates on Kimepop's bounded document table. No DDL or
// predicate from a project file is executable. All keys pass the planner.
const fs = require("node:fs");
const { expression } = require("../templates/core/db/indexKey");
const { UserError } = require("./project");
const { connect } = require("../gui/database");

// Used for display and installation. The planner supplies every identifier.
function definition({driver, bucket, go}, item) {
  const keys = Object.entries(item.fields).map(
    ([name, dir]) => "(" + expression(driver, bucket, name, go) + ") " + (dir === 1 ? "ASC" : "DESC"),
  );
  return (
    (item.unique ? "UNIQUE " : "") +
    "INDEX " + item.name +
    (driver === "mysql" ? "" : " ON kp_documents") +
    " (" + keys.join(",") + ")"
  );
}

module.exports = async function sqlIndexes(ctx, operation) {
  const { driver, go, bucket, target, config, apply, prefix, env } = ctx;
  const mysql = driver === "mysql";
  const pg = driver === "postgres";
  const sqlite = driver === "sqlite";
  async function run(db) {
    const query = async (sql, values = []) => {
      if (mysql) return (await db.query(sql, values))[0];
      if (pg) {
        let n = 0;
        return (
          await db.query(
            sql.replaceAll("?", () => "$" + ++n),
            values,
          )
        ).rows;
      }
      const stmt = db.prepare(sql);
      return /^SELECT/.test(sql) ? stmt.all(...values) : stmt.run(...values);
    };

    async function physical() {
      const out = new Map();
      const sql = mysql
        ? "SELECT INDEX_NAME AS name, NON_UNIQUE AS unq, SEQ_IN_INDEX AS seq, COLLATION AS direction, EXPRESSION AS expr, COLUMN_NAME AS col, IS_VISIBLE AS visible FROM information_schema.statistics WHERE table_schema=database() AND table_name='kp_documents' ORDER BY INDEX_NAME,SEQ_IN_INDEX"
        : pg
          ? "SELECT indexname AS name,indexdef AS ddl FROM pg_indexes WHERE schemaname=current_schema() AND tablename='kp_documents' ORDER BY indexname"
          : "SELECT name,sql AS ddl FROM sqlite_master WHERE type='index' AND tbl_name='kp_documents' ORDER BY name";
      for (const item of await query(sql)) {
        if (!item.name.startsWith(prefix)) continue;
        if (!out.has(item.name)) out.set(item.name, []);
        out.get(item.name).push(item);
      }
      return out;
    }

    const table = "kp_index_registry";
    async function registry() {
      const check = mysql
        ? "SELECT 1 FROM information_schema.tables WHERE table_schema=database() AND table_name='kp_index_registry'"
        : pg
          ? "SELECT 1 FROM information_schema.tables WHERE table_schema=current_schema() AND table_name='kp_index_registry'"
          : "SELECT 1 FROM sqlite_master WHERE type='table' AND name='kp_index_registry'";
      if (!(await query(check)).length) return [];
      return (
        await query("SELECT name,entry FROM " + table + " WHERE name LIKE ? ORDER BY name", [prefix + "%"])
      )
        .filter((x) => x.name.startsWith(prefix))
        .map((x) => ({ ...JSON.parse(x.entry), name: x.name }));
    }

    const source = go ? "doc_key AS id,payload" : "record AS id,payload";
    const rows = async () =>
      (
        await query(
          "SELECT " +
            source +
            " FROM kp_documents WHERE " +
            (go ? "bucket" : "collection") +
            "=? ORDER BY id LIMIT 10001",
          [bucket],
        )
      ).map(({ id, payload }) => {
        const doc = JSON.parse(payload);
        return { id, value: go ? JSON.parse(doc.Payload) : doc, version: payload };
      });
    async function install(plan) {
      await query(
        "CREATE TABLE IF NOT EXISTS " + table + " (name VARCHAR(64) PRIMARY KEY, entry TEXT NOT NULL)",
      );
      if (mysql) {
        const ops = [
          ...plan.create.map((x) => "ADD " + definition(ctx, x)),
          ...plan.drop.map((x) => "DROP INDEX " + x.name),
        ];
        if (ops.length) await query("ALTER TABLE kp_documents " + ops.join(","));
      } else {
        for (const item of plan.create) await query("CREATE " + definition(ctx, item));
        for (const item of plan.drop) await query("DROP INDEX " + item.name);
      }
      const installed = await physical();
      for (const item of [...plan.drop, ...plan.create])
        await query("DELETE FROM " + table + " WHERE name=?", [item.name]);
      for (const item of plan.create) {
        const fingerprint = ctx.digest(installed.get(item.name));
        await query("INSERT INTO " + table + "(name,entry) VALUES (?,?)", [
          item.name,
          JSON.stringify({ ...item, fingerprint }),
        ]);
      }
    }
    if (mysql) {
      if (apply) {
        const [lock] = await query(
          "SELECT GET_LOCK(CONCAT('kp-index-', LEFT(SHA2(DATABASE(),256),40)),5) AS acquired",
        );
        if (Number(lock.acquired) !== 1)
          throw new UserError("Another index migration is running. Check status.");
      }
      // ALTER TABLE adds and removes indexes atomically in InnoDB. Connection
      // close releases the advisory lock even after a lost client response.
      return operation({ physical, registry, rows, install });
    }
    await query(sqlite && apply ? "BEGIN IMMEDIATE" : "BEGIN");
    try {
      if (pg && apply) await query("LOCK TABLE kp_documents IN SHARE ROW EXCLUSIVE MODE");
      const result = await operation({ physical, registry, rows, install });
      await query("COMMIT");
      return result;
    } catch (e) {
      await query("ROLLBACK");
      throw e;
    }
  }
  if (!sqlite) return connect(driver, config, env, run);
  if (!fs.lstatSync(config.file).isFile()) throw new UserError("Choose an existing SQLite file.");
  const Database =
    process.getBuiltinModule("node:sqlite")?.DatabaseSync ||
    require(require.resolve("better-sqlite3", { paths: [process.cwd()] }));
  const db = new Database(config.file, { readOnly: !apply, readonly: !apply, fileMustExist: true });
  try {
    return await run(db);
  } finally {
    db.close();
  }
};
module.exports.statement = (ctx, item) =>
  (ctx.driver === "mysql" ? "ALTER TABLE kp_documents ADD " : "CREATE ") + definition(ctx, item);
