// Read-only checks for generated storage. Names, SQL and ownership proofs stay
// on the local host. This path cannot install an index or issue an approval.
const { digest } = require("./settings");
const { impactIndexes, publicIndexField } = require("./web/domain.mjs");
const { indexIdentity } = require("../commands/indexes");
const { liveHistory } = require("./restore-versions");
const maxModules = 64;
const maxIndexes = 256;
const maxKeys = 1024;
const options = { maxTimeMS: 2500 };

class Incomplete extends Error {}
function stop(reason = "unknown") {
  throw new Incomplete(reason);
}

function eligible(design, env) {
  // A connection and its backup history can exist before the service has a
  // module catalogue. Incomplete scope metadata must not hide that history.
  return (
    !!design?.name &&
    Array.isArray(design.modules) &&
    !design.enterprise &&
    !env.TENANT_ID &&
    !env.KIMEPOP_TENANT_MODE &&
    !env.SERVICE_PURPOSE &&
    !design.modules.some(
      (m) =>
        !Array.isArray(m?.fields) ||
        m.behavior?.recordScope ||
        m.behavior?.contextPolicy ||
        m.accessRules?.length ||
        m.iam ||
        m.domain === "iam" ||
        (m.service && m.service !== design.name) ||
        m.fields.some((f) => typeof f?.name !== "string" || !f.name || /^(?:tenant_?id|tenant|kpTenant)$/i.test(f.name)),
    )
  );
}

// Only saved, public scalar keys supported by the existing index designer.
function declarations(design, history) {
  const wanted = new Map();
  let partial = false;
  for (const mod of design.modules) {
    const items = impactIndexes(mod);
    const visible = mod.behavior?.indexes?.length || 0;
    if (
      visible > items.filter((i) => i.origin === "index").length ||
      mod.lockedViews?.includes("indexes") ||
      mod.lockedIndexes?.length ||
      mod.fields.filter((f) => f.options?.index || f.options?.unique).length >
        items.filter((i) => i.origin === "field").length
    )
      partial = true;
    if (!items.length) continue;
    if (
      history &&
      design.runtime === "node" &&
      history.bindings.get(mod.name) !== digest([mod.inspectRecordId, mod.collection])
    ) {
      partial = true;
      continue;
    }
    const { declaration } = indexIdentity(design.runtime, design.name, mod.name, mod.collection);
    for (const item of items) {
      const key = declaration(item.fields, item.unique);
      wanted.set(key.name, { ...key, module: mod.name });
      if (wanted.size > maxIndexes) stop();
    }
  }
  return { wanted, partial };
}

function counts(partial = false) {
  return { layout: "matched", matched: 0, missing: 0, different: 0, pending: 0, partial };
}
function observation(result, state, owner) {
  result[state]++;
  if (state === "matched") return;
  if (result.module === undefined) result.module = owner;
  else if (result.module !== owner) result.module = null;
}

function managed({ wanted, partial }, actual, registry) {
  const result = counts(partial);
  for (const item of wanted.values()) {
    const value = actual.get(item.name);
    const saved = registry.get(item.name);
    if (saved === undefined && !value) {
      observation(result, "pending", item.module);
      continue;
    }
    // Physical objects without trusted ownership are never repair targets.
    if (
      !saved ||
      saved.name !== item.name ||
      saved.unique !== item.unique ||
      JSON.stringify(saved.fields) !== JSON.stringify(item.fields) ||
      !/^[a-f0-9]{64}$/.test(saved.fingerprint || "")
    ) {
      result.partial = true;
      continue;
    }
    observation(
      result,
      !value ? "missing" : digest(value) === saved.fingerprint ? "matched" : "different",
      item.module,
    );
  }
  return result;
}

// Keep the aliases and field order identical to documentIndexSQL.physical().
// The saved fingerprint covers direction, visibility and the actual expression.
function grouped(rows) {
  if (rows.length > maxKeys) stop();
  const actual = new Map();
  for (const row of rows) {
    if (!actual.has(row.name)) actual.set(row.name, []);
    actual.get(row.name).push(row);
  }
  return actual;
}
function entries(rows) {
  if (rows.length > maxIndexes) stop();
  return new Map(rows.map(({ name, entry }) => [name, JSON.parse(entry)]));
}

async function mysql(db, design, history) {
  const go = design.runtime === "go";
  const query = async (sql, values) => (await db.query({ sql, timeout: 3500 }, values))[0];
  const expected = declarations(design, history);
  const names = [...expected.wanted.keys()];
  await query("START TRANSACTION READ ONLY");
  try {
    const [table] = await query(
      "SELECT ENGINE AS engine FROM information_schema.tables " +
        "WHERE table_schema=database() AND table_name='kp_documents' AND table_type='BASE TABLE'",
    );
    if (!table) stop("restricted");
    // A column-level grant can hide parts of information_schema. Confirm all
    // required columns are readable before reporting a missing key.
    await query(
      go
        ? "SELECT doc_key,bucket,revision,payload FROM kp_documents LIMIT 0"
        : "SELECT collection,record,payload FROM kp_documents LIMIT 0",
    );
    const columns = await query(
      "SELECT column_name AS col, data_type AS type, character_maximum_length AS len " +
        "FROM information_schema.columns WHERE table_schema=database() AND table_name='kp_documents' " +
        "AND is_nullable='NO' AND column_name IN ('doc_key','bucket','revision','payload','collection','record')",
    );
    const column = (name, type, len) =>
      columns.some((c) => c.col === name && c.type === type && (!len || c.len === len));
    const rows = await query(
      "SELECT /*+ MAX_EXECUTION_TIME(2500) */ INDEX_NAME AS name, NON_UNIQUE AS unq, SEQ_IN_INDEX AS seq, " +
        "COLLATION AS direction, CASE WHEN OCTET_LENGTH(EXPRESSION)<=8192 THEN EXPRESSION END AS expr, " +
        "COLUMN_NAME AS col, IS_VISIBLE AS visible FROM information_schema.statistics " +
        "WHERE table_schema=database() AND table_name='kp_documents' ORDER BY INDEX_NAME,SEQ_IN_INDEX LIMIT 1025",
    );
    if (rows.some((r) => r.expr == null && r.col == null)) stop();
    const physical = grouped(rows);
    const core = (name, unique, keys) => {
      const parts = physical.get(name);
      return (
        parts?.length === keys.length &&
        parts.every(
          (part, i) =>
            part.col === keys[i] &&
            part.visible === "YES" &&
            part.direction === "A" &&
            part.unq === Number(!unique),
        )
      );
    };
    const valid = go
      ? column("doc_key", "varchar", 64) &&
        column("bucket", "varchar", 64) &&
        column("revision", "int") &&
        core("PRIMARY", true, ["doc_key"]) &&
        core("kp_documents_bucket", false, ["bucket"])
      : column("collection", "varchar", 128) &&
        column("record", "varchar", 64) &&
        core("PRIMARY", true, ["collection", "record"]);
    if (table.engine !== "InnoDB" || !column("payload", "longtext") || !valid) return { layout: "different" };
    const [registry] = await query(
      "SELECT table_type AS kind FROM information_schema.tables " +
        "WHERE table_schema=database() AND table_name='kp_index_registry'",
    );
    if (registry && registry.kind !== "BASE TABLE") stop();
    let saved = [];
    if (names.length) {
      if (!registry) {
        // Missing catalog visibility can mean a denied grant. Only a confirmed
        // absent table means there are no installation receipts to compare.
        try {
          await query("SELECT 1 FROM kp_index_registry LIMIT 0");
          stop();
        } catch (e) {
          if (e.code !== "ER_NO_SUCH_TABLE") throw e;
        }
      } else
        saved = await query(
          "SELECT name, CASE WHEN OCTET_LENGTH(entry)<=8192 THEN entry END AS entry " +
            "FROM kp_index_registry WHERE name IN (?) LIMIT 257",
          [names],
        );
    }
    return managed(expected, physical, entries(saved));
  } finally {
    await query("ROLLBACK");
  }
}

function sqlite(db, design) {
  db.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; BEGIN");
  try {
    const go = design.runtime === "go";
    const table = db
      .prepare("SELECT type FROM sqlite_schema WHERE name=?")
      .get(go ? "kp_migrations" : "kp_documents");
    if (!table) stop("uninitialized");
    if (table.type !== "table") stop();
    // Go's own migration preflight verifies the native SQLite catalog digest.
    if (go) return { layout: "native" };
    const cols = db.prepare("PRAGMA table_info(kp_documents)").all();
    const valid = (name, type, key) =>
      cols.some((c) => c.name === name && type.test(c.type) && c.pk === key && c.notnull);
    if (
      !valid("collection", /^varchar\(128\)$/i, 1) ||
      !valid("record", /^varchar\(64\)$/i, 2) ||
      !valid("payload", /^text$/i, 0)
    )
      return { layout: "different" };
    const expected = declarations(design);
    const registry = db.prepare("SELECT type FROM sqlite_schema WHERE name='kp_index_registry'").get();
    if (registry && registry.type !== "table") stop();
    const rows = registry
      ? db
          .prepare(
            "SELECT name,substr(entry,1,8193) AS entry FROM kp_index_registry " +
              "WHERE name IN (SELECT value FROM json_each(?)) LIMIT 257",
          )
          .all(JSON.stringify([...expected.wanted.keys()]))
      : [];
    const physical = db
      .prepare(
        "SELECT name,substr(sql,1,8193) AS ddl FROM sqlite_schema " +
          "WHERE type='index' AND tbl_name='kp_documents' ORDER BY name LIMIT 1025",
      )
      .all();
    if (physical.some((row) => row.ddl?.length > 8192)) stop();
    return managed(expected, grouped(physical), entries(rows));
  } finally {
    db.exec("ROLLBACK");
  }
}

async function collection(db, name) {
  const [layout] = await db.listCollections({ name }, { ...options, nameOnly: true }).toArray();
  if (!layout) return;
  if (layout.type !== "collection") stop("restricted");
  return db.collection(name);
}
async function indexes(table) {
  const out = new Map();
  for await (const item of table.listIndexes({ ...options, batchSize: 32 })) {
    if (out.size >= 128 || Buffer.byteLength(JSON.stringify(item)) > 8192) stop();
    out.set(item.name, item);
  }
  return out;
}
function equalKeys(physical, expected, unique) {
  return (
    physical &&
    !physical.hidden &&
    !physical.sparse &&
    !physical.partialFilterExpression &&
    !physical.collation &&
    physical.expireAfterSeconds == null &&
    !!physical.unique === unique &&
    JSON.stringify(physical.key) === JSON.stringify(expected)
  );
}

async function goMongo(db, design) {
  const table = await collection(db, "kp_documents");
  if (!table) stop("uninitialized");
  const physical = await indexes(table);
  if (!equalKeys(physical.get("kp_documents_bucket"), { bucket: 1 }, false)) return { layout: "different" };
  const expected = declarations(design);
  const registry = await collection(db, "kp_index_registry");
  const rows =
    registry && expected.wanted.size
      ? await registry
          .aggregate(
            [
              { $match: { _id: { $in: [...expected.wanted.keys()] } } },
              { $limit: maxIndexes + 1 },
              { $project: { entry: { $cond: [{ $lte: [{ $bsonSize: "$$ROOT" }, 8192] }, "$$ROOT", null] } } },
            ],
            { ...options, allowDiskUse: false },
          )
          .toArray()
      : [];
  return managed(expected, physical, new Map(rows.map((r) => [r._id, r.entry])));
}

async function nodeMongo(db, root, design, history) {
  const { modelIndexes, indexName } = require("../generators/schema");
  const { normalizeSpec } = require("../utils/spec");
  const { sources } = require("./project").describeSource(root);
  const result = counts();
  let total = 0;
  for (const mod of design.modules) {
    const source = sources.get(mod.name);
    if (!source || mod.lockedViews?.includes("indexes")) {
      result.partial = true;
      result.layout = "unverified";
      continue;
    }
    const spec = normalizeSpec(source.spec);
    const name = spec.naming.camelPlural.toLowerCase();
    // Verify the actual collection identity recorded by the generated model.
    // Never inspect a guessed path for a custom plural or a pending module.
    if (
      !/^[a-z][a-z0-9_]{0,126}$/.test(name) ||
      history.bindings.get(mod.name) !== digest([mod.inspectRecordId, name])
    ) {
      result.partial = true;
      result.layout = "unverified";
      continue;
    }
    const table = await collection(db, name);
    if (!table) {
      result.partial = true;
      result.layout = "unverified";
      continue;
    }
    const actual = await indexes(table);
    const allowed = new Set(mod.fields.filter((f) => publicIndexField(f, mod)).map((f) => f.name));
    for (const f of [mod.inspectRecordId, "isArchived", "createdAt", "createdBy.userId", "status"])
      allowed.add(f);
    const expected = new Map(modelIndexes(spec).map((i) => [indexName(i), i]));
    for (const [key, item] of expected) {
      if (++total > maxIndexes) stop();
      if (
        Object.entries(item.fields).some(([name, dir]) => !allowed.has(name) || ![1, -1].includes(dir)) ||
        Object.keys(item.options || {}).some((k) => !["unique", "name"].includes(k))
      ) {
        result.partial = true;
        continue;
      }
      const value = actual.get(key);
      observation(
        result,
        !value ? "missing" : equalKeys(value, item.fields, !!item.options?.unique) ? "matched" : "different",
        mod.name,
      );
    }
  }
  return result;
}

async function inspect(root, design, driver, uri, env) {
  if (!eligible(design, env) || design.modules.some((m) => !Array.isArray(m.inspectReferences)))
    return { finding: "restricted" };
  if (design.modules.length > maxModules) return { finding: "unknown" };
  const { details, connect } = require("./database");
  try {
    const profile = details(driver, uri, root, design.runtime);
    const database = profile.database;
    const result = await connect(driver, profile, env, async (db) => {
      if (driver === "sqlite") return { physical: sqlite(db, design) };
      const history = await liveHistory({ root, design, driver, database, db });
      if (["ahead", "diverged"].includes(history.state)) stop("history");
      if (history.state === "denied") stop("restricted");
      if (["no-history", "no-source"].includes(history.state)) stop("uninitialized");
      if (!["match", "behind"].includes(history.state)) stop();
      const physical =
        driver === "mysql"
          ? await mysql(db, design, history)
          : design.runtime === "go"
            ? await goMongo(db, design)
            : await nodeMongo(db, root, design, history);
      return { physical, applied: history.snapshot };
    });
    return { database, ...result };
  } catch (error) {
    if (error instanceof Incomplete) return { finding: error.message };
    const reason = require("./connection-evidence").failure(error)[0];
    if (
      reason === "restricted" ||
      ["ER_TABLEACCESS_DENIED_ERROR", "ER_COLUMNACCESS_DENIED_ERROR", "EACCES"].includes(error.code)
    )
      return { finding: "restricted" };
    return { finding: ["authentication", "missing", "unreachable"].includes(reason) ? "connection" : "unknown" };
  }
}
module.exports = { eligible, inspect };
