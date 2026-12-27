// Every statement and projection is fixed by the server. The admin API
// remains the only way to inspect record values. Never forward database
// errors, predicates, filter literals, account names or EXPLAIN output.
const { UserError } = require("../utils/project");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { digest } = require("./settings");
const unavailable = () => new UserError("The database history does not match this project. Verify the selected profile and source.");
const pgIndex = /^kp_[a-z0-9_]{1,61}$/;
const storage = {
  go: {
    table: "kp_records",
    tables: ["kp_records", "kp_audit", "kp_migrations", "kp_migration_events", "kp_scope"],
    required: ["kp_records", "kp_migrations"],
    query: "SELECT version FROM public.kp_records WHERE module = $1 ORDER BY id LIMIT 25",
  },
  node: {
    table: "kp_documents",
    tables: ["kp_documents"],
    required: ["kp_documents"],
    query: "SELECT record FROM public.kp_documents WHERE collection = $1 ORDER BY record LIMIT 25",
  },
};

async function transaction(db, visit) {
  await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  try {
    await db.query("SET LOCAL statement_timeout = '2500ms'");
    await db.query("SET LOCAL lock_timeout = '500ms'");
    await db.query("SET LOCAL idle_in_transaction_session_timeout = '5s'");
    const { rows: [target] } = await db.query(
      "SELECT pg_catalog.current_schema()::text AS namespace, pg_catalog.current_database()::text AS database",
    );
    await db.query("SET LOCAL search_path = pg_catalog");
    return await visit(target);
  } finally {
    await db.query("ROLLBACK");
  }
}

async function access(db, runtime, target) {
  if (target.namespace !== "public")
    return { read: "restricted", apply: "restricted", tables: [], issue: "unsupported-schema" };
  const spec = storage[runtime];
  const { rows: tables } = await db.query(
    "SELECT c.relname AS name, c.oid, c.relkind, c.relrowsecurity, " +
      "has_table_privilege(c.oid,'SELECT') AS reader, " +
      "pg_has_role(c.relowner, 'USAGE') AS owner " +
      "FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace " +
      "WHERE n.nspname = 'public' AND c.relname = ANY($1::name[]) ORDER BY c.relname LIMIT 8",
    [spec.tables],
  );
  const { rows: [role] } = await db.query(
    "SELECT has_schema_privilege('public','USAGE') AS reader," +
      "has_schema_privilege('public','CREATE') AS builder, " +
      "pg_is_in_recovery() OR current_setting('default_transaction_read_only') = 'on' AS readonly",
  );
  const readable = role.reader && tables.every((t) => t.relkind === "r" && t.reader && !t.relrowsecurity);
  const managed = spec.required.every((name) => tables.some((t) => t.name === name));
  const read = !readable ? "restricted" : managed ? "available" : "uninitialized";
  // A catalog check cannot prove a specific future migration will succeed.
  const apply = !readable || role.readonly || !role.builder || tables.some((t) => !t.owner)
    ? "restricted" : "requires-review";
  return { read, apply, tables };
}

async function privileges(db, runtime) {
  return transaction(db, async (target) => {
    const { tables, ...result } = await access(db, runtime, target);
    return result;
  });
}

// A restore receipt binds a separate, inactive database. Checking it must
// not establish an inspection capability on the active connection.
async function recoveryHistory(db, { database, design, maxRevisions, maxEvents, stop }) {
  return transaction(db, async (target) => {
    if (target.database !== database) stop("unavailable");
    const { read } = await access(db, design.runtime, target);
    if (read === "restricted") stop("denied");
    if (read !== "available") stop("no-history");
    if (design.runtime === "go") {
      const { rows } = await db.query(
        "SELECT version, left(checksum,65) AS checksum, project=$1 AND tenant='' AND service='' AS owned " +
          "FROM public.kp_migrations ORDER BY version LIMIT $2", [design.name, maxRevisions + 1]);
      return rows;
    }
    const { rows } = await db.query(
      "SELECT left(record,13) AS id, CASE WHEN octet_length(payload)<=4096 THEN payload END AS payload " +
        "FROM public.kp_documents WHERE collection=$1 ORDER BY record LIMIT $2",
      [require("../templates/core/db/revisions").sqlBucket, maxEvents + 1]);
    return rows;
  });
}

async function scope(db, design) {
  if (design.runtime === "go") {
    const { rows: [verified] } = await db.query(
      "SELECT bool_and((project = $1 AND tenant = '' AND service = '') IS TRUE) AND COUNT(*) <= 4096 AS matches " +
      "FROM (SELECT project,tenant,service FROM public.kp_migrations LIMIT 4097) AS history", [design.name]);
    if (verified?.matches !== true) throw unavailable();
    return;
  }
  const ledger = require("../templates/core/db/revisions");
  const { rows } = await db.query(
    "SELECT record, CASE WHEN octet_length(payload) <= 4096 THEN payload END AS payload " +
    "FROM public.kp_documents WHERE collection = $1 ORDER BY record LIMIT 4097", [ledger.sqlBucket]);
  try {
    if (!rows.length || rows.length > 4096) throw unavailable();
    const events = rows.map(({record, payload}) => {
      const event = JSON.parse(payload);
      if (event._id !== record) throw unavailable();
      return event;
    });
    if (!ledger.read(events, design.name, "postgres").length) throw unavailable();
  } catch { throw unavailable(); }
}

async function statistics(db) {
  const { rows: [stats] } = await db.query(
    "SELECT stats_reset AS reset, now() AS observed FROM pg_stat_database WHERE datname = current_database()",
  );
  return stats;
}

async function overview(db, design, tables) {
  const { rows: indexes } = await db.query(
    "SELECT s.indexrelname AS name, s.relname AS relation, s.idx_scan::text AS scans, " +
      "i.indisvalid AS valid, i.indisunique AS unique, i.indisprimary AS primary " +
      "FROM pg_stat_user_indexes s JOIN pg_index i ON s.indexrelid = i.indexrelid " +
      "WHERE s.relid = ANY($1::oid[]) AND s.indexrelname ~ '^kp_[a-z0-9_]{1,61}$' " +
      "ORDER BY s.relname, s.indexrelname LIMIT 501", [tables.map((t) => t.oid)],
  );
  const stats = await statistics(db);
  return {
    mappings: await require("./postgres-mappings")(db,design),
    stats, tables: tables.map(({ name }) => ({ name })), indexes: indexes.slice(0, 500),
    limited: indexes.length > 500,
  };
}

async function explain(db, runtime, name, collection, savedLookup) {
  const spec = storage[runtime];
  const query = "EXPLAIN (FORMAT JSON, ANALYZE FALSE, COSTS TRUE) " + (savedLookup?.query || spec.query);
  const { rows } = await db.query(query, savedLookup?.values || [collection]);
  const nodes = [];
  function add(node, depth) {
    if (!node || depth > 20 || nodes.length > 100) throw unavailable();
    const label = node["Node Type"];
    const index = node["Index Name"];
    nodes.push({
      depth, kind: typeof label === "string" && /^[A-Za-z ]{1,48}$/.test(label) ? label : "Plan step",
      ...(pgIndex.test(index) && { index }),
      ...(Number.isFinite(node["Plan Rows"]) && { rows: node["Plan Rows"] }),
      ...(Number.isFinite(node["Total Cost"]) && { cost: node["Total Cost"] }),
    });
    for (const child of node.Plans || []) add(child, depth + 1);
  }
  add(rows[0]?.["QUERY PLAN"]?.[0]?.Plan, 0);
  return { nodes, table: spec.table, module: name, executed: false, limit: 25 };
}

function applicationModule(design, name) {
  const owners = design.modules.filter((m) => m.name === name && m.domain !== "iam");
  if (typeof name !== "string" || !/^[a-zA-Z][a-zA-Z0-9]{0,69}$/.test(name) || owners.length !== 1)
    throw new UserError("Choose one application module to inspect.");
  const owner = owners[0];
  const collection = design.runtime === "node" ? owner.collection ?? name : name;
  if (!/^[a-zA-Z][a-zA-Z0-9]{0,69}$/.test(collection) || design.runtime === "node" &&
      design.modules.some((m) => m !== owner && (m.collection ?? m.name) === collection))
    throw new UserError("This module does not have a distinct storage name.");
  return { owner, collection };
}

async function verifiedRead(db, design, visit) {
  return transaction(db, async (target) => {
    const { tables, read } = await access(db, design.runtime, target);
    if (read !== "available") throw new UserError("Check read permission and the project migration history.");
    await scope(db, design);
    const details = await visit(tables);
    return { ...details, readOnly: true, database: target.database, observedAt: new Date().toISOString() };
  });
}

function publicFields(owner) {
  return owner.fields.filter((f) =>
    !["secret","encrypted","object","file","document","image","attachment","json"].includes(f.type) &&
    !f.internal && !f.inputOnly && !f.mask && !f.readPermission && !f.classification && !f.sensitive &&
    !f.options?.sensitive && !/password|token|key|credential|secret/i.test(f.name));
}

async function page(db, design, moduleName, page) {
  const { owner, collection } = applicationModule(design, moduleName);
  if (!Number.isSafeInteger(page) || page < 0 || page > 399)
    throw new UserError("Choose a page within the first 10,000 rows.");
  const fields = publicFields(owner).map((f) => f.name);
  if (fields.length > 2048) throw new UserError("Inspect a module with up to 2,048 public fields.");
  return verifiedRead(db, design, async () => {
    // Keep record IDs, source JSON, and all values on the server side of
    // the database connection. Node versions are user data, so omit them.
    const query = design.runtime === "go"
      ? "SELECT version, ARRAY(SELECT k FROM unnest($2::text[]) AS k WHERE data ? k) AS present " +
        "FROM public.kp_records WHERE module = $1 ORDER BY id LIMIT 26 OFFSET $3"
      : "SELECT ARRAY(SELECT k FROM unnest($2::text[]) AS k WHERE payload::jsonb ? k) AS present " +
        "FROM public.kp_documents WHERE collection = $1 ORDER BY record LIMIT 26 OFFSET $3";
    const { rows } = await db.query(query, [collection, fields, page * 25]);
    return { rows: rows.slice(0,25), more: rows.length > 25, page, table: storage[design.runtime].table };
  });
}

const operations = ["overview", "plan", "indexes", "index-check", "references", "reference-check"];
function validate(body, design) {
  const scoped = body.operation !== "overview";
  const check = body.operation === "index-check";
  const reference = body.operation === "reference-check";
  const keys = ["action", "revision", "source", "proof", "operation", ...(scoped ? ["module"] : []),
    ...(check ? ["index"] : []), ...(reference ? ["field"] : [])];
  if (!operations.includes(body.operation) || (check && (typeof body.index !== "string" ||
      !/^kp_(?:[a-f0-9]{24}|ix_[a-f0-9]{12}_[a-f0-9]{20})$/.test(body.index))) ||
      (reference && (typeof body.field !== "string" || !/^[a-zA-Z][a-zA-Z0-9_]{0,62}$/.test(body.field))) ||
      Object.keys(body).length !== keys.length || !keys.every((key) => Object.hasOwn(body, key)))
    throw new UserError("Choose one supported catalog or read-only plan request.");
  if (scoped) applicationModule(design, body.module);
}
async function inspect(db, design, body) {
  validate(body, design);
  return verifiedRead(db, design, (tables) => {
    if (body.operation === "overview") return overview(db, design, tables);
    const selected = applicationModule(design, body.module);
    if (body.operation === "plan") return explain(db, design.runtime, body.module, selected.collection);
    if (body.operation === "references" || body.operation === "reference-check")
      return require("./postgres-references")({ db, design, selected, tables, body, applicationModule, publicFields });
    const table = tables.find(t => t.name === storage[design.runtime].table);
    return require("./postgres-indexes")({
      db, design, selected, table, body, explain, statistics, fields: publicFields(selected.owner),
    });
  });
}

// Each read has its own immutable-by-API local receipt, distinct from the
// application's audit log. No credentials, arbitrary request text, record
// identity, predicates, error details or proof tokens enter this directory.
async function audit(stateDir, context, body, read) {
  const dir = path.join(stateDir, "inspection-audit");
  const id = randomUUID();
  const operation = body.action === "inspect" ? "rows" :
    operations.includes(body.operation) ? body.operation : "rejected";
  const scope = digest(["inspection-v1", context.source, context.revision, context.active]);
  let result;
  try {
    result = await read();
    return result;
  } finally {
    const event = {
      id, operation, scope, at: new Date().toISOString(), outcome: result ? "allowed" : "denied",
      ...(result && operation !== "overview" && { module: result.module || body.moduleName }),
      ...(result?.rows && { page:result.page, count:result.rows.length }),
    };
    try {
      fs.mkdirSync(dir,{recursive:true,mode:0o700});
      const info = fs.lstatSync(dir);
      if (!info.isDirectory() || (process.platform !== "win32" && info.mode & 0o077)) throw Error();
      fs.writeFileSync(path.join(dir,id+".json"),JSON.stringify(event),{flag:"wx",mode:0o600,flush:true});
    } catch {
      throw new UserError("Cannot save the inspection audit. Check private console storage and retry.");
    }
  }
}

module.exports = { privileges, inspect, validate, page, audit, recoveryHistory };
