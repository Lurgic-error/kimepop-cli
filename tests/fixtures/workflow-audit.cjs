const engines = { postgres: "PostgreSQL", mysql: "MySQL", mongodb: "MongoDB" };
const requested = process.env.KP_PRIVATE_WORKFLOW_DB;
if (requested && !Object.hasOwn(engines, requested)) throw Error("Choose postgres, mysql or mongodb.");

async function privateDatabase(t, engine, runtime) {
  if (!engine) return null;
  if (engine !== "postgres") return require("./workflow-database.cjs")(t, engine, runtime);
  const db = await require("./private-postgres.cjs")(t);
  t.diagnostic(db.version);
  await db.sql("CREATE DATABASE kp_workflow");
  return db;
}

function auditEntry(value) {
  const entry = typeof value === "string" ? JSON.parse(value) : value;
  return [entry.eventName || entry.action, entry.actor?.userId, entry.reason];
}

async function audit(runtime, env, id, database) {
  if (database?.audit) {
    let entries;
    await database.audit(id, events => { entries = events.map(auditEntry); });
    return entries;
  }
  if (database) {
    const sql = runtime === "go" ? "SELECT event FROM kp_audit WHERE id=$1"
      : "SELECT payload AS event FROM kp_documents WHERE payload::jsonb->>'entityId'=$1";
    return (await database.sql(sql, [id], "kp_workflow")).map(({ event }) => auditEntry(event));
  }
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(env.DATABASE_URL, { readOnly: true });
  try {
    const sql = runtime === "go" ? "SELECT event FROM kp_audit WHERE id=?"
      : "SELECT payload AS event FROM kp_documents WHERE json_extract(payload, '$.entityId')=?";
    return db.prepare(sql).all(id).map(({ event }) => auditEntry(event));
  } finally {
    db.close();
  }
}

module.exports = { audit, privateDatabase, engines, requested };
