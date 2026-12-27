// The project operator can test the active database. Return only setup facts
// for the saved project here. Never accept a URL, table or tenant from the page.
const fs = require("node:fs");
const path = require("node:path");
const { isDeepStrictEqual } = require("node:util");
const { details, connect } = require("./database");
const { digest } = require("./settings");
const { UserError } = require("../utils/project");

function directory(users, roles, marker = false) {
  if (users && roles) return "present";
  return users || roles || marker ? "review" : "empty";
}

async function relational(db, driver, design, iam) {
  const go = design.runtime === "go";
  const docs = go && driver === "mysql";
  const table = go && !docs ? "kp_records" : "kp_documents";
  const sqlite = driver === "sqlite";
  const postgres = driver === "postgres";
  const exists = async (query, value) => {
    const sql = "SELECT 1 FROM " + query + " LIMIT 1";
    const args = value === undefined ? [] : [value];
    if (sqlite) return !!db.prepare(sql).get(...args);
    if (postgres) return !!(await db.query(sql.replace("?", "$1"), args)).rowCount;
    return !!(await db.execute(sql, args))[0].length;
  };
  const catalog = sqlite
    ? "sqlite_master WHERE type='table'"
    : postgres
      ? "pg_catalog.pg_tables WHERE schemaname=current_schema()"
      : "information_schema.tables WHERE table_schema=database() AND table_type='BASE TABLE'";
  const column = sqlite ? "name" : postgres ? "tablename" : "table_name";
  if (!(await exists(catalog + " AND " + column + "=?", table)))
    return { database: (await exists(catalog)) ? "review" : "empty" };
  // Go native tables, Go document stores and Node.js SQL have distinct
  // collection keys. Check existence without selecting any record fields.
  const where = table + " WHERE " + (docs ? "bucket" : go ? "module" : "collection") + "=?";
  const has = (name) =>
    exists(where, docs ? digest(["record", design.name, name]) : go ? name : name.slice(0, -1));
  if (!iam) return { database: "present" };
  const accounts = directory(
    await has("users"),
    await has("roles"),
    !go && (await exists(where + " AND record='iam'", "_kp_bootstrap")),
  );
  return { database: "present", accounts };
}

async function mongo(db, design, iam) {
  const go = design.runtime === "go";
  async function exists(filter) {
    const cursor = db.listCollections(filter, { nameOnly: true, maxTimeMS: 5000 });
    try {
      return !!(await cursor.next());
    } finally {
      await cursor.close();
    }
  }
  const layouts = go ? ["kp_documents"] : ["_kp_schema_revisions", ...(iam ? ["users", "roles"] : [])];
  if (!(await exists({ name: { $in: layouts }, type: "collection" })))
    return { database: (await exists({})) ? "review" : "empty" };
  if (!iam) return { database: "present" };
  const has = async (name, filter = {}) =>
    !!(await db.collection(name).countDocuments(filter, { limit: 1, maxTimeMS: 5000 }));
  const member = (name) =>
    go ? has("kp_documents", { bucket: digest(["record", design.name, name]) }) : has(name);
  const accounts = directory(
    await member("users"),
    await member("roles"),
    !go && (await has("_kp_bootstrap", { _id: "iam" })),
  );
  return { database: "present", accounts };
}

async function inspect({ root }, env, design, iam) {
  const node = design.runtime === "node";
  const driver = node ? design.nodeDatabase : design.database;
  if (!["sqlite", "postgres", "mysql", "mongodb"].includes(driver) || design.enterprise)
    return { database: "manual" };
  const uri = node && driver === "mongodb" ? env.MONGO_URI : env.DATABASE_URL;
  if (!uri) return { database: "missing" };
  if (env.DB_DRIVER && env.DB_DRIVER !== driver) return { database: "unavailable" };
  try {
    const db = details(driver, uri, root, design.runtime);
    if (driver === "sqlite" && !fs.lstatSync(db.file, { throwIfNoEntry: false }))
      return {
        database: fs.realpathSync(path.dirname(db.file)) === fs.realpathSync(root) ? "new" : "unavailable",
      };
    return await connect(driver, db, env, (client) =>
      driver === "mongodb" ? mongo(client, design, iam) : relational(client, driver, design, iam),
    );
  } catch {
    // A driver error can contain addresses, a login or a filesystem path.
    return { database: "unavailable" };
  }
}

module.exports = async function setupStatus(ctx, input, admin, server) {
  const changed = () => {
    throw new UserError("The project changed. Reopen the saved project before checking setup.");
  };
  const { design, revision } = ctx.read();
  if (input.revision !== revision || Object.keys(input).some((key) => !["action", "revision"].includes(key)))
    changed();
  const settings = ctx.settings.snapshot();
  const env = ctx.env();
  const info = await admin({ action: "describe", revision });
  if (info.revision !== revision) changed();
  const facts = await inspect(ctx, env, design, info.iam);
  const current = ctx.read();
  if (
    current.revision !== revision ||
    !isDeepStrictEqual(current.membership, info.membership) ||
    ctx.settings.snapshot().revision !== settings.revision
  )
    changed();
  const service = server();
  const packages = require("./project-packages").inspect(ctx, design);
  const key = !env.JWT_SECRET ? "missing" : Buffer.byteLength(env.JWT_SECRET) < 32 ? "short" : "configured";
  const jwt =
    (env.AUTH_MODE === "jwt" || (!env.AUTH_MODE && design.runtime === "go")) && key === "configured";
  return {
    accounts: "unchecked",
    ...(packages && { packages: { status: packages.status, count: packages.count } }),
    ...facts,
    iam: info.iam,
    ...(info.membership ? { membership: info.membership } : {}),
    signing: settings.signing,
    ...(settings.fieldProtection && { fieldProtection: settings.fieldProtection }),
    key,
    policy: !settings.policy
      ? "unavailable"
      : settings.policy.enabled || settings.policy.external
        ? "configured"
        : design.runtime === "node" && design.nodeDatabase !== "mongodb"
          ? "required"
          : "optional",
    auth: settings.oidcAccess
      ? settings.oidcAccess.source === "local" ? "oidc" : "oidc-review"
      : design.enterprise ? "enterprise" : info.dev ? "development" : jwt ? "jwt" : "missing",
    connected: !!info.external,
    canConnect: !!info.issuers.length,
    linkedElsewhere: info.linkedElsewhere,
    authenticated: info.authenticated,
    server: service.status === "Running" && service.revision !== revision ? "Changed" : service.status,
    records: info.modules.some((m) => m.domain !== "iam" && m.base && m.idField),
    needsUpgrade: info.nodeAccountUpgrade || info.nodeConsumerUpgrade,
  };
};
