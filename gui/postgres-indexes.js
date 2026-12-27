// The console calls this only inside a verified, read-only project
// transaction. Queries operate on a saved declaration, never a draft shape,
// user-supplied expression, sort fragment, identifier or lookup value.
const { createHash } = require("node:crypto");
const { UserError } = require("../utils/project");
const { indexable } = require("./web/domain.mjs");
const limit = 128;
const denied = () => new UserError("Select a public index from this module's saved definitions.");

// Mirror internal/store/sql.go's deterministic names. Never execute the
// formatted strings here. Match only the exact catalog representation of
// ordinary B-trees. Extensions and unknown server formatting stay unverified.
function declaration(design, owner, collection, pairs, unique, single) {
  const go = design.runtime === "go";
  let name;
  if (go) {
    const keys = single
      ? pairs[0][0]
      : pairs.map(([field, dir]) => "(data ->> '" + field + "') " + (dir === 1 ? "ASC" : "DESC")).join(",");
    name =
      "kp_" +
      createHash("sha256")
        .update(owner.name + ":" + keys + ":" + unique)
        .digest("hex")
        .slice(0, 24);
  } else {
    const { indexIdentity } = require("../commands/indexes");
    name = indexIdentity("node", design.name, owner.name, collection).declaration(
      Object.fromEntries(pairs),
      unique,
    ).name;
  }
  const columns = pairs.map(([field, direction]) => ({ field, direction }));
  const terms = columns.map(({ field, direction }) => {
    const value = "COALESCE((((payload)::jsonb -> '" + field + "'::text))::text, 'null'::text)";
    const term = go
      ? "((data ->> '" + field + "'::text))"
      : "( CASE WHEN ((collection)::text = '" +
        collection +
        '\'::text) THEN ("left"(' +
        value +
        ", 52) || md5(" +
        value +
        ")) ELSE NULL::text END)";
    return term + (direction === -1 ? " DESC" : "");
  });
  const ddl =
    "CREATE " +
    (unique ? "UNIQUE " : "") +
    "INDEX " +
    name +
    " ON public." +
    (go ? "kp_records" : "kp_documents") +
    " USING btree (" +
    terms.join(", ") +
    ")" +
    (go ? " WHERE (module = '" + owner.name + "'::text)" : "");
  return { name, columns, unique, ddl };
}

function saved(design, { owner, collection }, fields) {
  if (
    owner.lockedViews?.includes("indexes") ||
    owner.behavior?.storage === "relational" ||
    /^(users?|roles?|permissions?|sessions?|accounts?|credentials?|auth)$/i.test(owner.name)
  )
    throw new UserError("Check this module through its own migration review.");
  const visible = new Set(
    fields
      .filter((f) => indexable(f, owner) && /^[A-Za-z][A-Za-z0-9_]{0,62}$/.test(f.name))
      .map((f) => f.name),
  );
  const declared = new Map();
  function add(input, unique, single = false) {
    if (declared.size > limit) return;
    const pairs = Object.entries(input || {});
    if (!pairs.length || pairs.length > 8 || !pairs.every(([k, d]) => visible.has(k) && [1, -1].includes(d)))
      return;
    const item = declaration(design, owner, collection, pairs, unique, single);
    declared.set(item.name, item);
  }
  for (const i of owner.behavior?.indexes || []) add(i.fields, !!i.options?.unique);
  for (const f of fields)
    if (f.options?.index || f.options?.unique) add({ [f.name]: 1 }, !!f.options.unique, true);
  return [...declared.values()];
}

async function inventory(db, oid, candidates) {
  const { rows } = await db.query(
    "SELECT s.indexrelname AS name, s.idx_scan::text AS scans, i.indisvalid AND i.indisready AS valid," +
      " CASE WHEN octet_length(pg_get_indexdef(i.indexrelid))<=32768 THEN pg_get_indexdef(i.indexrelid) END AS ddl" +
      " FROM pg_stat_user_indexes s JOIN pg_index i ON i.indexrelid=s.indexrelid" +
      " WHERE s.relid=$1::oid AND s.indexrelname=ANY($2::name[]) LIMIT 128",
    [oid, candidates.map((item) => item.name)],
  );
  const lookup = new Map(rows.map((row) => [row.name, row]));
  return candidates.map(({ ddl, ...item }) => {
    const dbIndex = lookup.get(item.name);
    const state = !dbIndex
      ? "missing"
      : !dbIndex.valid
        ? "invalid"
        : dbIndex.ddl?.replace(/\s+/g, " ").trim() === ddl
          ? "verified"
          : "different";
    return { ...item, state, ...(state === "verified" && { scans: dbIndex.scans }) };
  });
}

// Mirror the bounded equality key in templates/core/db/indexKey.js for
// document indexes. This is not an ordering or prefix-search expression.
const encode = (v) => "(left(" + v + ",52)||md5(" + v + "))";
const documentKey = (field) => encode("coalesce((payload::jsonb -> " + field + ")::text,'null')");

// Sort IDs before projecting keys. Otherwise PostgreSQL can postpone the
// projection until after sorting full payloads, spilling private document
// data to a temporary file. Both generated stores use (scope, ID) as their
// primary key. One extra ID detects truncation. Only totals leave the DB.
async function combinations(db, go, collection, columns) {
  const names = columns.map((_, i) => "k" + i);
  const keys = columns.map((_, i) => {
    const field = "$" + (i + 2) + "::text";
    return (go ? "data ->> " + field : documentKey(field)) + " AS k" + i;
  });
  const incomplete = names
    .map((key) => key + (go ? " IS NULL" : " = " + encode("'null'::text")))
    .join(" OR ");
  const clash = go ? "n>1 AND NOT incomplete" : "n>1";
  const order = go ? "id" : "record";
  const source = go ? "public.kp_records WHERE module=$1" : "public.kp_documents WHERE collection=$1";
  const sql =
    "WITH sample AS MATERIALIZED (SELECT " +
    order +
    " FROM " +
    source +
    " ORDER BY " +
    order +
    " LIMIT 10001)," +
    " keyed AS (SELECT " +
    keys.join(",") +
    " FROM " +
    source +
    " AND " +
    order +
    " IN (SELECT " +
    order +
    " FROM sample ORDER BY " +
    order +
    " LIMIT 10000) LIMIT 10000)," +
    " grouped AS (SELECT COUNT(*) AS n, (" +
    incomplete +
    ") AS incomplete FROM keyed GROUP BY " +
    names.join(",") +
    ")" +
    " SELECT (SELECT COUNT(*)<=10000 FROM sample) AS complete, COALESCE(SUM(n),0)::int AS checked," +
    " COALESCE(SUM(n) FILTER (WHERE incomplete),0)::int AS missing," +
    " COUNT(*) FILTER (WHERE " +
    clash +
    ')::int AS "duplicateGroups",' +
    " COALESCE(SUM(n) FILTER (WHERE " +
    clash +
    "),0)::int AS duplicates FROM grouped";
  const {
    rows: [totals],
  } = await db.query(sql, [collection, ...columns.map((c) => c.field)]);
  return totals;
}

function lookup(go, collection, columns) {
  const values = [collection];
  const terms = columns.map(({ field }) => {
    const key = "$" + values.push(field) + "::text";
    const sample = "$" + values.push(go ? "kp-sample" : '"kp-sample"') + "::text";
    if (go) return "(data ->> " + key + ")=" + sample;
    return "(CASE WHEN collection=$1 THEN " + documentKey(key) + " END)=" + encode(sample);
  });
  const query =
    (go
      ? "SELECT version FROM public.kp_records WHERE module=$1"
      : "SELECT record FROM public.kp_documents WHERE collection=$1") +
    " AND " +
    terms.join(" AND ") +
    " ORDER BY " +
    (go ? "id" : "record") +
    " LIMIT 25";
  return { query, values };
}

module.exports = async function review({ db, design, selected, fields, table, body, explain, statistics }) {
  const candidates = saved(design, selected, fields);
  const indexes = candidates.slice(0, limit);
  const module = selected.owner.name;
  if (body.operation === "indexes") {
    const verified = await inventory(db, table.oid, indexes);
    return {
      module,
      table: table.name,
      stats: await statistics(db),
      indexes: verified,
      limited: candidates.length > limit,
    };
  }
  const current = indexes.find((i) => i.name === body.index);
  if (!current) throw denied();
  const [candidate] = await inventory(db, table.oid, [current]);
  const go = design.runtime === "go";
  const counts = await combinations(db, go, selected.collection, current.columns);
  const estimate = await explain(
    db,
    design.runtime,
    module,
    selected.collection,
    lookup(go, selected.collection, current.columns),
  );
  return { ...estimate, candidate, ...counts };
};
