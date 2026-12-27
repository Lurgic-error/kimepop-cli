// Invoked only by postgres-catalog, inside its scoped, read-only snapshot.
// No caller-provided target, SQL, lookup value or predicate is accepted.
const { UserError } = require("../utils/project");
const identity = /^(?:iam|users?|(?:user)?roles?|permissions?|sessions?|accounts?|credentials?|auth(?:entication)?|authorization)$/i;
const privateName = /password|passphrase|credential|token|secret|key|authorization|encrypted|sensitive|recoverycode|^otp$|cookie|verifier/i;
const denied = () => new UserError("Choose a checked public reference in the saved service.");

function eligible({ owner, collection }, design, native) {
  return Array.isArray(owner.inspectReferences) && !identity.test(owner.name) && !identity.test(collection) &&
    !privateName.test(owner.name) && !privateName.test(collection) && owner.domain !== "iam" &&
    (!owner.service || owner.service === design.name) && !owner.lockedViews?.includes("permissions") &&
    !owner.behavior?.existingTable &&
    (owner.behavior?.storage !== "relational" ||
      (native && design.runtime === "go" && design.database === "postgres" && owner.name.length <= 48));
}

// Go's native table stores a composite key. The first field is a generated
// constant naming the target module. The second is the public reference.
// Never return object names, expressions or trigger definitions. The only
// result is a status for one approved field in the same read-only snapshot.
async function foreignKey(db, owner, ref, tables) {
  const records = tables.find(t => t.name === "kp_records");
  if (!records?.oid) return "unknown";
  const { rows: [table] } = await db.query(
    `SELECT c.oid, c.relkind='r' AND NOT c.relrowsecurity AND c.relpersistence='p'
         AND NOT c.relispartition AND has_table_privilege(c.oid,'SELECT') AS readable
       FROM pg_class c JOIN pg_namespace n ON c.relnamespace=n.oid
       WHERE n.nspname='public' AND c.relname=$1::name LIMIT 1`,
    ["kp_native_" + owner.name.toLowerCase()],
  );
  if (!table?.readable) return "unknown";
  // A second FK on this column makes the declaration ambiguous. Avoid
  // claiming success because one of several constraints happens to match.
  const { rows } = await db.query(
    `SELECT c.oid IS NOT NULL AS present,
       a.atttypid='text'::regtype AND a.attnotnull=$4::boolean AS column_matches,
       c.confrelid=$2::oid AND cardinality(c.conkey)=2 AND c.conkey[2]=a.attnum
        AND cardinality(c.confkey)=2 AND m.attname='module' AND i.attname='id'
        AND g.attname ~ '^kp_target_[0-9]{1,2}$' AND g.attgenerated='s' AND g.atttypid='text'::regtype
        AND pg_get_expr(d.adbin,d.adrelid)=quote_literal($5::text)||'::text'
        AND c.confdeltype='a' AND c.confupdtype='a' AND c.confmatchtype='s'
        AND NOT c.condeferrable AND NOT c.condeferred AS definition_matches,
       c.convalidated AS validated,
       COALESCE((to_jsonb(c)->>'conenforced')::boolean,true) AND
        (SELECT count(*)=4 AND bool_and(t.tgenabled IN ('O','A') AND t.tgisinternal)
           FROM pg_trigger t WHERE t.tgconstraint=c.oid AND t.tgrelid IN ($1::oid,$2::oid)) AS active
     FROM pg_attribute a
     LEFT JOIN pg_constraint c ON c.conrelid=a.attrelid AND c.contype='f' AND a.attnum=ANY(c.conkey)
     LEFT JOIN pg_attribute g ON g.attrelid=a.attrelid AND g.attnum=c.conkey[1] AND NOT g.attisdropped
     LEFT JOIN pg_attrdef d ON d.adrelid=g.attrelid AND d.adnum=g.attnum
     LEFT JOIN pg_attribute m ON m.attrelid=$2::oid AND m.attnum=c.confkey[1] AND NOT m.attisdropped
     LEFT JOIN pg_attribute i ON i.attrelid=$2::oid AND i.attnum=c.confkey[2] AND NOT i.attisdropped
     WHERE a.attrelid=$1::oid AND a.attname=$3::name AND a.attnum>0 AND NOT a.attisdropped LIMIT 2`,
    [table.oid, records.oid, ref.field, ref.required, ref.target],
  );
  if (rows.length !== 1) return "unknown";
  const [key] = rows;
  if (!key.column_matches) return "different";
  if (!key.present) return "missing";
  if (!key.definition_matches) return "different";
  if (!key.validated) return "unvalidated";
  return key.active ? "matched" : "inactive";
}

// Compare only short string IDs under a deterministic collation. The
// 5,001st row is a sentinel on each side. An incomplete scan, duplicate
// logical target ID or malformed target never establishes an orphan.
const queries = {
  go: `WITH src AS MATERIALIZED (
         SELECT CASE WHEN jsonb_typeof(data) = 'object' THEN data -> $2::text ELSE 'false'::jsonb END AS value
           FROM public.kp_records WHERE module = $1 ORDER BY id LIMIT 5001
       ), targets AS MATERIALIZED (
         SELECT CASE WHEN octet_length(id) BETWEEN 1 AND 256 THEN id END COLLATE "C" AS key
           FROM public.kp_records WHERE module = $3 ORDER BY id LIMIT 5001
       )`,
  node: `WITH src AS MATERIALIZED (
           SELECT CASE WHEN jsonb_typeof(payload::jsonb) = 'object' THEN payload::jsonb -> $2::text ELSE 'false'::jsonb END AS value
             FROM public.kp_documents WHERE collection = $1 ORDER BY record LIMIT 5001
         ), target_ids AS MATERIALIZED (
           SELECT payload::jsonb -> $4::text AS value
             FROM public.kp_documents WHERE collection = $3 ORDER BY record LIMIT 5001
         ), targets AS MATERIALIZED (
           SELECT CASE WHEN jsonb_typeof(value) = 'string' AND octet_length(value #>> '{}') BETWEEN 1 AND 256
                       THEN value #>> '{}' END COLLATE "C" AS key FROM target_ids
         )`,
};
const totals = `, links AS (
    SELECT value IS NULL OR value = 'null'::jsonb AS unset,
           CASE WHEN jsonb_typeof(value) = 'string' AND octet_length(value #>> '{}') BETWEEN 1 AND 256
                THEN value #>> '{}' END COLLATE "C" AS key FROM src
  )
  SELECT count(*)::int AS checked,
         (SELECT count(*)::int FROM targets) AS total,
         (SELECT count(*) = count(DISTINCT key) FROM targets) AS distinct_ids,
         count(*) FILTER (WHERE unset)::int AS missing,
         count(*) FILTER (WHERE NOT unset AND key IS NULL)::int AS invalid,
         count(*) FILTER (WHERE key IS NOT NULL AND NOT EXISTS
           (SELECT 1 FROM targets WHERE targets.key = links.key))::int AS orphans
    FROM links`;

module.exports = async function references({ db, design, selected, tables, body, applicationModule, publicFields }) {
  const native = selected.owner.behavior?.storage === "relational";
  if (!eligible(selected, design, native)) throw denied();
  const go = design.runtime === "go";
  if (go && (!tables.some(t => t.name === "kp_scope") ||
      (await db.query("SELECT 1 FROM public.kp_scope LIMIT 1")).rowCount))
    throw new UserError("Reference checks require a verified non-tenant scope.");

  const { owner } = selected;
  const approved = new Set(owner.inspectReferences);
  const references = new Map();
  for (const f of publicFields(owner)) {
    if (!approved.has(f.name) || f.array || f.type !== "ref" || privateName.test(f.name) ||
        !/^[A-Za-z][A-Za-z0-9_]{0,62}$/.test(f.name) || owner.lockedColumns?.includes(f.name)) continue;
    let target;
    try { target = applicationModule(design, f.arg); }
    catch (error) {
      if (error instanceof UserError) continue;
      throw error;
    }
    if (native && f.options?.onDelete === "allow") continue;
    if (!eligible(target, design, native) || !publicFields(target.owner).length ||
        (!go && !/^[a-zA-Z][a-zA-Z0-9]{0,69}Id$/.test(target.owner.inspectRecordId || ""))) continue;
    const ref = { field:f.name, target:target.owner.name, required:!!f.required };
    references.set(f.name, { ref, target });
    if (references.size > 128) break;
  }
  if (body.operation === "references")
    return { module:owner.name, ...(native && {kind:"foreign-key"}),
      references:[...references.values()].slice(0,128).map(item => item.ref), limited:references.size > 128 };
  const item = references.get(body.field);
  if (!item || [...references.keys()].indexOf(body.field) >= 128) throw denied();
  const { target, ref } = item;
  if (native) return { module:owner.name, ...ref, kind:"foreign-key", state:await foreignKey(db,owner,ref,tables) };
  const args = [selected.collection, ref.field, target.collection];
  if (!go) args.push(target.owner.inspectRecordId);
  const { rows:[result] } = await db.query(queries[design.runtime] + totals, args).catch(error => {
    // Malformed JSON aborts the read transaction. PostgreSQL's native
    // diagnostic can contain a fragment of a private stored document.
    if (error?.code === "22P02")
      throw new UserError("The reference check could not read a stored document. Review the records with a database administrator.");
    throw error;
  });
  const base = { module:owner.name, ...ref };
  const { checked, total, distinct_ids, missing, invalid, orphans } = result;
  if (checked > 5000 || total > 5000) return { ...base, complete:false, reason:"limit" };
  if (!distinct_ids) return { ...base, complete:false, reason:"identity" };
  return { ...base, complete:true, checked, matched:checked - missing - invalid - orphans, missing, invalid, orphans };
};
