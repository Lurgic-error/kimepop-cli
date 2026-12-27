// Read only the service's generated revision journal on a restored copy.
// No record, raw revision payload or connection detail reaches the browser.
const ledger = require("../templates/core/db/revisions");
const { digest } = require("./settings");

async function mysql(db, { database, design, maxEvents, stop }, bucket) {
  const query = async (sql, values) => (await db.query({ sql, timeout: 3500 }, values))[0];
  await query("START TRANSACTION READ ONLY");
  try {
    const [layout] = await query(
      "SELECT DATABASE() AS db, (SELECT table_type FROM information_schema.tables " +
        "WHERE table_schema=DATABASE() AND table_name='kp_documents') AS kind",
    );
    if (layout?.db !== database) stop("unavailable");
    if (!layout.kind) stop("no-history");
    if (layout.kind !== "BASE TABLE") stop("denied");
    const go = design.runtime === "go";
    const fields = go ? "left(doc_key,65) AS id, revision" : "left(record,13) AS id";
    const column = go ? "bucket" : "collection";
    return await query(
      "SELECT /*+ MAX_EXECUTION_TIME(2500) */ " +
        fields +
        ", CASE WHEN OCTET_LENGTH(payload)<=4096 THEN payload END AS payload " +
        "FROM kp_documents WHERE " +
        column +
        "=? AND BINARY " +
        column +
        "=BINARY ? LIMIT ?",
      [bucket, bucket, maxEvents + 1],
    );
  } finally {
    await query("ROLLBACK");
  }
}

async function mongo(db, { database, design, maxEvents, stop }, bucket) {
  if (db.databaseName !== database) stop("unavailable");
  const go = design.runtime === "go";
  const name = go ? "kp_documents" : ledger.mongoBucket;
  const [layout] = await db.listCollections({ name }, { nameOnly: true, maxTimeMS: 2500 }).toArray();
  if (!layout) stop("no-history");
  if (layout.type !== "collection") stop("denied");
  const rows = await db
    .collection(name)
    .aggregate(
      [
        ...(go ? [{ $match: { bucket } }] : []),
        { $limit: maxEvents + 1 },
        { $project: { _id: 0, event: { $cond: [{ $lte: [{ $bsonSize: "$$ROOT" }, 4096] }, "$$ROOT", null] } } },
      ],
      { maxTimeMS: 2500, allowDiskUse: false },
    )
    .toArray();
  return rows.map(({ event }) => {
    if (!event) stop("limit");
    return event;
  });
}

function events(rows, { design, driver, stop }, bucket) {
  const go = design.runtime === "go";
  const mongo = driver === "mongodb";
  const entries = rows.map((row) => {
    if (!mongo && row.payload === null) stop("limit");
    if (!go) {
      if (mongo) return row;
      const event = JSON.parse(row.payload);
      if (event?._id !== row.id) stop("invalid-history");
      return event;
    }
    // MySQL wraps the Go document as JSON. MongoDB uses its BSON tags.
    const doc = mongo ? row.data : JSON.parse(row.payload);
    const id = mongo ? doc?.id : doc?.ID;
    const revision = mongo ? doc?.revision : doc?.Revision;
    if (
      revision !== 1 ||
      typeof id !== "string" ||
      !/^\d{12}$/.test(id) ||
      (mongo ? row.bucket !== bucket : row.revision !== revision) ||
      (mongo ? row._id : row.id) !== digest([bucket, id])
    )
      stop("invalid-history");
    const entry = JSON.parse(mongo ? doc.payload : doc.Payload);
    if (entry?.entry !== id) stop("invalid-history");
    return {
      _id: id,
      operation: entry.operation,
      project: design.name,
      driver,
      version: entry.revision,
      checksum: entry.checksum,
      contract: entry.contract,
      at: entry.time,
    };
  });
  if (
    entries.some(
      (item) =>
        typeof item?._id !== "string" || typeof item.checksum !== "string" || typeof item.contract !== "string",
    )
  )
    stop("invalid-history");
  entries.sort((a, b) => (a._id < b._id ? -1 : a._id > b._id ? 1 : 0));
  try {
    return ledger.read(entries, design.name, driver);
  } catch {
    stop("invalid-history");
  }
}

module.exports = async function copyLedger(db, options) {
  const { driver, design, maxRevisions, maxEvents, stop } = options;
  const go = design.runtime === "go";
  const bucket = go ? digest(["record", design.name, "!schema-revisions"]) : ledger.sqlBucket;
  const rows =
    driver === "postgres"
      ? await require("./postgres-catalog").recoveryHistory(db, options)
      : driver === "mysql"
        ? await mysql(db, options, bucket)
        : driver === "mongodb"
          ? await mongo(db, options, bucket)
          : stop("unavailable");
  if (go && driver === "postgres") {
    if (rows.length > maxRevisions) stop("limit");
    if (rows.some((row, i) => row.owned !== true || row.version !== i + 1 || !/^[a-f0-9]{64}$/.test(row.checksum)))
      stop("invalid-history");
    return rows;
  }
  if (rows.length > maxEvents) stop("limit");
  const chain = events(rows, options, bucket);
  if (chain.length > maxRevisions) stop("limit");
  return chain;
};
