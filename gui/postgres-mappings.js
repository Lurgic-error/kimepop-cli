// Only the mappings saved for this service participate. Never return source
// text, check expressions, default literals or the values of any rows.
const action = { a: "no action", c: "cascade", r: "restrict", n: "set null", d: "set default" };
module.exports = async function mappings(db, design) {
  if (design.runtime !== "go") return [];
  const results = [];
  for (const m of design.modules.filter((m) => m.behavior?.existingTable).slice(0, 40)) {
    const t = m.behavior.existingTable;
    const names = [t.id, t.version, ...Object.values(t.columns)];
    const { rows: columns } = await db.query(
      `SELECT a.attname AS name,format_type(a.atttypid,a.atttypmod) AS type,
 a.attnotnull AS required,a.atthasdef AS "hasDefault", c.oid AS oid
 FROM pg_class c JOIN pg_namespace n ON c.relnamespace=n.oid
 JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
 WHERE n.nspname=$1 AND c.relname=$2 AND c.relkind='r' AND a.attname=ANY($3::text[])
 AND has_schema_privilege(n.oid,'USAGE') AND has_column_privilege(c.oid,a.attnum,'SELECT')
 ORDER BY a.attnum`,
      [t.schema, t.table, names],
    );
    const result = {
      module: m.name,
      source: t.schema + "." + t.table,
      columns: columns.map(({ oid, ...column }) => column),
      keys: [],
      missing: names.filter((n) => !columns.some((c) => c.name === n)),
    };
    results.push(result);
    if (!columns.length) continue;
    const id = columns[0].oid;
    const { rows: keys } = await db.query(
      `SELECT CASE WHEN i.indisprimary THEN 'primary' WHEN i.indisunique THEN 'unique' ELSE 'index' END AS kind,
 ARRAY(SELECT a.attname::text FROM unnest(i.indkey) WITH ORDINALITY k(num,pos) JOIN pg_attribute a ON a.attnum=k.num AND a.attrelid=i.indrelid WHERE pos<=i.indnkeyatts ORDER BY pos) AS columns,
 i.indpred IS NOT NULL AS partial
 FROM pg_index i WHERE i.indrelid=$1 AND i.indisvalid AND i.indexprs IS NULL ORDER BY i.indexrelid LIMIT 100`,
      [id],
    );
    result.keys = keys.filter((k) => k.columns.length && k.columns.every((c) => names.includes(c)));
    const { rows: constraints } = await db.query(
      `SELECT CASE c.contype WHEN 'f' THEN 'foreign' ELSE 'check' END AS kind,
 ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY k(num,pos) JOIN pg_attribute a ON a.attnum=k.num AND a.attrelid=c.conrelid ORDER BY pos) AS columns,
 CASE WHEN c.contype='f' AND has_schema_privilege(n.oid,'USAGE') AND has_table_privilege(r.oid,'SELECT') THEN n.nspname||'.'||r.relname END AS target,
 c.confdeltype AS del,c.confupdtype AS upd,c.convalidated AS valid
 FROM pg_constraint c LEFT JOIN pg_class r ON c.confrelid=r.oid LEFT JOIN pg_namespace n ON n.oid=r.relnamespace
 WHERE c.conrelid=$1 AND c.contype IN ('f','c') ORDER BY c.oid LIMIT 100`,
      [id],
    );
    for (const { del, upd, ...key } of constraints) {
      if (!key.columns.length || !key.columns.every((c) => names.includes(c))) continue;
      if (key.kind === "foreign") {
        key.onDelete = action[del];
        key.onUpdate = action[upd];
        key.relation = result.keys.some(
          (k) =>
            ["unique", "primary"].includes(k.kind) &&
            !k.partial &&
            k.columns.length === key.columns.length &&
            k.columns.every((c) => key.columns.includes(c)),
        )
          ? "one to one"
          : "many to one";
      }
      result.keys.push(key);
    }
    const refs = result.keys.filter((k) => k.kind === "foreign");
    result.join =
      refs.length === 2 &&
      result.keys.some(
        (k) =>
          !k.partial &&
          ["unique", "primary"].includes(k.kind) &&
          refs.every((f) => f.columns.every((c) => k.columns.includes(c))) &&
          k.columns.every((c) => refs.some((f) => f.columns.includes(c))),
      );
  }
  return results;
};
