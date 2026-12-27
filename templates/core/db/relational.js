// The envelope remains portable for audited writes, backups and maintenance.
// Database triggers keep the public typed projection in the same transaction,
// including writes made by backfill tools outside the HTTP repository.
const { digest } = require("./revisions");

function id(name) {
  if (!/^[a-zA-Z][a-zA-Z0-9_]{0,62}$/.test(name)) throw Error("Invalid relational identifier.");
  return '"' + name + '"';
}
function enumValue(text, pg) {
  const hex = Buffer.from(text).toString("hex");
  return pg ? "convert_from(decode('" + hex + "','hex'),'UTF8')" : "CAST(X'" + hex + "' AS TEXT)";
}
function kind(type, pg) {
  switch (type) {
    case "integer":
      return pg ? "BIGINT" : "INTEGER";
    case "number":
      return pg ? "DOUBLE PRECISION" : "REAL";
    case "boolean":
      return pg ? "BOOLEAN" : "INTEGER";
    // SQLite numeric affinity would round exact decimals.
    case "percentage":
    case "decimal":
      return pg ? "NUMERIC" : "TEXT";
    case "timestamp":
      return pg ? "TIMESTAMPTZ" : "TEXT";
    case "dateOnly":
      return pg ? "DATE" : "TEXT";
    default:
      return "TEXT";
  }
}
function source(plan) {
  return "kp_read_" + plan.collection.toLowerCase();
}

function statements(plan, pg) {
  const { collection, columns, table, indexes } = plan;
  id(collection);
  const name = id(table);
  const owner = "'" + collection + "'";
  const defs = [
    "kp_collection TEXT NOT NULL CHECK (kp_collection=" + owner + ")",
    "kp_record TEXT PRIMARY KEY NOT NULL",
  ];
  const keys = [];
  const extras = [];
  function addIndex(fields, unique) {
    const cols = Object.entries(fields).map(([key, dir]) => id(key) + (dir === 1 ? " ASC" : " DESC"));
    const key = id("kp_ix_" + digest(table + ":" + extras.length).slice(0, 32));
    extras.push(
      "CREATE " + (unique ? "UNIQUE " : "") + "INDEX " + key + " ON " + name + "(" + cols.join(",") + ")",
    );
  }
  for (const f of columns) {
    const col = id(f.name);
    keys.push(col);
    let def = col + " " + kind(f.type, pg);
    if (f.required) def += " NOT NULL";
    if (f.unique) def += " UNIQUE";
    if (f.type === "integer") def += " CHECK(" + col + " BETWEEN -9007199254740991 AND 9007199254740991)";
    if (!pg && f.type === "boolean") def += " CHECK(" + col + " IN (0,1))";
    if (f.type === "enum")
      def += " CHECK(" + col + " IN (" + f.values.map((v) => enumValue(v, pg)).join(",") + "))";
    if (f.foreign) def += " REFERENCES " + id(f.foreign.table) + "(" + id(f.foreign.key) + ")";
    if (f.index) addIndex({ [f.name]: 1 }, false);
    defs.push(def);
  }
  for (const index of indexes) addIndex(index.fields, index.unique);
  defs.push(
    "FOREIGN KEY(kp_collection,kp_record) REFERENCES kp_documents(collection,record) ON DELETE CASCADE",
  );
  const ddl = ["CREATE TABLE " + name + "(" + defs.join(",") + ")" + (pg ? "" : " STRICT"), ...extras];
  const value = (f, row) =>
    pg
      ? "CAST((" + row + ".payload::jsonb->>'" + f.name + "') AS " + kind(f.type, pg) + ")"
      : "json_extract(" + row + ".payload,'$." + f.name + "')";
  const insert = "INSERT INTO " + name + "(kp_collection,kp_record," + keys.join(",") + ") ";
  const values = (row) =>
    row + ".collection," + row + ".record," + columns.map((f) => value(f, row)).join(",");
  ddl.push(insert + "SELECT " + values("d") + " FROM kp_documents d WHERE d.collection=" + owner);
  const save =
    insert +
    "VALUES (" +
    values("NEW") +
    ") ON CONFLICT(kp_record) DO UPDATE SET " +
    keys.map((k) => k + "=excluded." + k).join(",");
  const when = " WHEN (NEW.collection=" + owner + ") ";
  if (pg) {
    const fn = id("kp_sync_" + collection.toLowerCase());
    ddl.push(
      "CREATE FUNCTION " +
        fn +
        "() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $kp$ BEGIN " +
        save +
        "; RETURN NEW; END; $kp$",
    );
    ddl.push(
      "CREATE TRIGGER " +
        fn +
        " AFTER INSERT OR UPDATE OF payload ON kp_documents FOR EACH ROW" +
        when +
        "EXECUTE FUNCTION " +
        fn +
        "()",
    );
  } else {
    for (const [suffix, event] of [
      ["i", "INSERT"],
      ["u", "UPDATE OF payload"],
    ])
      ddl.push(
        "CREATE TRIGGER " +
          id(table + "_" + suffix) +
          " AFTER " +
          event +
          " ON kp_documents" +
          when +
          "BEGIN " +
          save +
          "; END",
      );
  }
  // Keep the original wire representation of exact amounts, dates, missing
  // values and explicit nulls. Every projected value must agree with its owner.
  const matches = columns.map(
    (f, i) => "(n." + keys[i] + (pg ? " IS NOT DISTINCT FROM " : " IS ") + value(f, "d") + ")",
  );
  ddl.push(
    "CREATE VIEW " +
      id(source(plan)) +
      " AS SELECT n.*,d.payload AS kp_payload,(" +
      matches.join(" AND ") +
      ") AS kp_matches FROM kp_documents d JOIN " +
      name +
      " n ON d.collection=n.kp_collection AND d.record=n.kp_record",
  );
  return ddl;
}

// Verify live definitions, including trigger enablement, against the catalogue
// captured when the reviewed migration installed this table.
async function fingerprint(db, plan, pg) {
  const name = plan.table;
  const view = source(plan);
  const rows = pg
    ? (
        await db.raw(
          `
    SELECT 'column' AS kind, attname AS name, format_type(atttypid,atttypmod)||attnotnull::text AS definition
      FROM pg_attribute WHERE attrelid=?::regclass AND attnum>0 AND NOT attisdropped
    UNION ALL SELECT 'constraint',conname,pg_get_constraintdef(oid)||convalidated::text
      FROM pg_constraint WHERE conrelid=?::regclass
    UNION ALL SELECT 'index',indexrelid::regclass::text,pg_get_indexdef(indexrelid)||indisvalid::text
      FROM pg_index WHERE indrelid=?::regclass
    UNION ALL SELECT 'view',?,pg_get_viewdef(?::regclass)
    UNION ALL SELECT 'trigger',tgname,pg_get_triggerdef(oid)||tgenabled::text||pg_get_functiondef(tgfoid)
      FROM pg_trigger WHERE tgrelid='kp_documents'::regclass AND tgname=?
    ORDER BY 1,2`,
          [name, name, name, view, view, "kp_sync_" + plan.collection.toLowerCase()],
        )
      ).rows
    : await db("sqlite_schema")
        .select("type", "name", "sql")
        .where("tbl_name", name)
        .orWhereIn("name", [view, name + "_i", name + "_u"])
        .orderBy(["type", "name"]);
  return digest(JSON.stringify([plan, rows]));
}

async function reconcile(db, driver, plans, install = new Set()) {
  if (!["sqlite", "postgres"].includes(driver)) throw Error("Unsupported relational driver.");
  const pg = driver === "postgres";
  const pending = new Map(plans.map((p) => [p.table, p]));
  if (plans.length !== pending.size) throw Error("Conflicting native table names.");
  // A stale marker can mean an old trigger is still writing a removed or
  // newly protected column. Do not accept foreign or previously lost layouts.
  const markers = await db("kp_documents")
    .select("record", "payload")
    .where({ collection: "_native_schema" })
    .limit(plans.length + 1);
  if (markers.some((m) => !pending.has(m.record) || install.has(m.record)))
    throw Error("Relational schema changed. Check the installed modules.");
  const installed = new Map(markers.map((m) => [m.record, m.payload]));
  while (pending.size) {
    const plan = [...pending.values()].find((p) =>
      p.columns.every((c) => !c.foreign || c.foreign.table === p.table || !pending.has(c.foreign.table)),
    );
    if (!plan) throw Error("Cyclic native table dependencies.");
    pending.delete(plan.table);
    const key = { collection: "_native_schema", record: plan.table };
    if (!installed.has(plan.table)) {
      if (!install.has(plan.table)) throw Error("Apply the reviewed relational migration before startup.");
      for (const statement of statements(plan, pg)) await db.raw(statement);
      await db("kp_documents").insert({ ...key, payload: await fingerprint(db, plan, pg) });
    } else if (installed.get(plan.table) !== (await fingerprint(db, plan, pg))) {
      throw Error("Relational schema changed. Verify the matching migration and database.");
    }
    const mismatch = await db({ d: "kp_documents" })
      .leftJoin({ n: source(plan) }, "d.record", "n.kp_record")
      .where("d.collection", plan.collection)
      .andWhere((q) => q.whereNull("n.kp_record").orWhere("n.kp_matches", false))
      .select("d.record")
      .first();
    if (mismatch) throw Error("Inconsistent native projection.");
  }
}

async function rows(db, plan, filter) {
  const query = db(source(plan)).select("kp_payload", "kp_matches");
  // Keep the full application predicate and permission checks. Bind only
  // comparisons with identical semantics on the native scalar column.
  const ranges = { $lt: "<", $lte: "<=", $gt: ">", $gte: ">=" };
  let remaining = 500; // Reserve space for other predicates on SQLite.
  for (const { name, type } of plan.columns) {
    if (!filter || !Object.hasOwn(filter, name)) continue;
    const v = filter[name];
    const matchesType = (value) =>
      (typeof value === "string" &&
        ["ref", "string", "text", "enum", "uuid", "ulid", "country", "currency"].includes(type)) ||
      (typeof value === "boolean" && type === "boolean") ||
      (Number.isSafeInteger(value) && type === "integer");
    if (matchesType(v)) query.where(name, v);
    else if (v && typeof v === "object" && !Array.isArray(v)) {
      if (
        Object.hasOwn(v, "$in") &&
        Array.isArray(v.$in) &&
        v.$in.length <= remaining &&
        Array.from(v.$in).every(matchesType)
      ) {
        query.whereIn(name, v.$in);
        remaining -= v.$in.length;
      }
      if (type === "integer") {
        for (const [op, operator] of Object.entries(ranges)) {
          if (Object.hasOwn(v, op) && Number.isSafeInteger(v[op])) query.where(name, operator, v[op]);
        }
      }
    }
  }
  return (await query).map((row) => {
    if (!row.kp_matches) throw Error("Inconsistent native projection.");
    return JSON.parse(row.kp_payload);
  });
}

// Internal service API. Callers authorize BOTH projections in the same
// request before joining. Never use request-supplied rows or model names.
// Return only the approved objects, without mixing in private SQL fields.
async function joinRelated({ from, to, via, sources, targets }) {
  const sourcePlan = from?.schema?.$kimepopRelational;
  const targetPlan = to?.schema?.$kimepopRelational;
  const link = sourcePlan?.columns.find((c) => c.name === via)?.foreign;
  if (!link || !targetPlan || link.table !== targetPlan.table || link.key !== targetPlan.columns[0].name)
    throw Error("Choose a checked native reference to the target model.");
  const sourceKey = sourcePlan.columns[0].name;
  function index(rows, key) {
    if (!Array.isArray(rows) || rows.length > 250)
      throw Error("Supply at most 250 approved records per side.");
    const records = new Map();
    for (const row of rows) {
      const value = row?.[key];
      if (
        typeof value !== "string" ||
        !value ||
        value.length > 256 ||
        records.has(value) ||
        !Number.isSafeInteger(row.version) ||
        row.version < 1
      )
        throw Error("Supply distinct public IDs and versions.");
      records.set(value, row);
    }
    return records;
  }
  const left = index(sources, sourceKey),
    right = index(targets, link.key);
  if (!left.size || !right.size) return [];
  const sql = require("./sql");
  return sql.transaction(async (db) => {
    const pg = db.client.config.client === "pg";
    const fact = (side, field) =>
      db.raw(pg ? "(??::jsonb ->> ?)" : "json_extract(??, ?)", [
        side + ".kp_payload",
        pg ? field : "$." + field,
      ]);
    const matches = await db({ s: source(sourcePlan) })
      .join({ t: source(targetPlan) }, "s." + via, "t." + link.key)
      .whereIn("s." + sourceKey, [...left.keys()])
      .whereIn("t." + link.key, [...right.keys()])
      .select({
        a: "s." + sourceKey,
        b: "t." + link.key,
        sourceOK: "s.kp_matches",
        targetOK: "t.kp_matches",
        sourceVersion: fact("s", "version"),
        targetVersion: fact("t", "version"),
        sourceArchived: fact("s", "isArchived"),
        targetArchived: fact("t", "isArchived"),
      });
    const joined = new Map();
    for (const r of matches) {
      if (!r.sourceOK || !r.targetOK) throw Error("Inconsistent native projection.");
      if (r.sourceArchived !== (pg ? "false" : 0) || r.targetArchived !== (pg ? "false" : 0)) continue;
      const a = left.get(r.a),
        b = right.get(r.b);
      if (a?.[via] !== r.b || a.version !== Number(r.sourceVersion) || b?.version !== Number(r.targetVersion))
        continue;
      joined.set(r.a, b);
    }
    return [...left].flatMap(([key, source]) =>
      joined.has(key) ? [{ source, target: joined.get(key) }] : [],
    );
  });
}

module.exports = { rows, reconcile, joinRelated };
