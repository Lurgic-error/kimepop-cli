// The migration command and SQL repository must use the same expression.
// Identifiers are declarations, never query values. Other modules yield NULL.
// Keep at most eight keys under engine limits, including long UTF-8 strings.
// Bounded prefixes plus digests are equality candidates. The application
// still checks full values and applies its own ordering.
function expression(driver, collection, name, go = false) {
  if (!/^[a-zA-Z0-9_]{1,128}$/.test(collection) || !/^[a-zA-Z][a-zA-Z0-9_]{0,62}$/.test(name))
    throw Error("Invalid index identifier");
  const column = go ? "bucket" : "collection";
  const when = "CASE WHEN " + column + "='" + collection + "' THEN ";
  if (driver === "sqlite") return when + "json_quote(json_extract(payload,'$." + name + "')) END";
  if (driver === "postgres") {
    const text = "coalesce((payload::jsonb->'" + name + "')::text,'null')";
    return when + "left(" + text + ",52)||md5(" + text + ") END";
  }
  if (driver !== "mysql") throw Error("Unsupported SQL index");
  const doc = go ? "JSON_UNQUOTE(JSON_EXTRACT(payload,'$.Payload'))" : "payload";
  const json = "JSON_EXTRACT(" + doc + ",'$." + name + "')";
  const text = "JSON_UNQUOTE(" + json + ")";
  const value =
    "IF(JSON_TYPE(" +
    json +
    ")='NULL' OR " +
    json +
    " IS NULL," +
    (go ? "NULL" : "'N'") +
    ",CONCAT('V',LEFT(HEX(" +
    text +
    "),286),'!',SHA2(" +
    text +
    ",256)))";
  // MySQL stores functional key literals with introducers. Omitting one
  // from the predicate prevents substitution by the indexed expression.
  const key = "CAST((" + when + value + " END) AS CHAR(352) CHARACTER SET ascii) COLLATE ascii_bin";
  return key.replace(/'([^']+)'/g, "_utf8mb4'$1'");
}

// Restrict candidate reduction to direct string equalities. The generated
// repository applies its full predicates (including access filters) afterwards.
function narrow(builder, driver, collection, keys, filter) {
  if (!filter || !/^[a-zA-Z][a-zA-Z0-9_]{0,127}$/.test(collection)) return builder;
  for (const key of keys) {
    const value = filter[key];
    if (typeof value !== "string" || !Object.hasOwn(filter, key)) break;
    const left = expression(driver, collection, key);
    if (driver === "mysql")
      builder.whereRaw(
        left + "=CONCAT('V',LEFT(HEX(CONVERT(? USING utf8mb4)),286),'!',SHA2(CONVERT(? USING utf8mb4),256))",
        [value, value],
      );
    else {
      const text = JSON.stringify(value);
      if (driver === "postgres") builder.whereRaw(left + "=left(?::text,52)||md5(?::text)", [text, text]);
      else builder.whereRaw(left + "=?", [text]);
    }
  }
  return builder;
}
module.exports = { expression, narrow };
