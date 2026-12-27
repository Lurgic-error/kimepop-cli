// Read-only summary for a reviewed snapshot. Matching revision files do not
// establish that the stored data, physical schema or running code are valid.
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const ledger = require("../templates/core/db/revisions");

const sha = /^[a-f0-9]{64}$/;
const maxRevisions = 512;
const maxEvents = 1024;
const mib = 1024 * 1024;

class Inconclusive extends Error {}
function stop(reason) {
  throw new Inconclusive(reason);
}

// Go's document contract is a digest of ordered, HTML-escaped JSON strings.
// Keep this separate from the checksum of the exact revision file itself.
function documentContract(fields) {
  const goJSON = (value) =>
    JSON.stringify(value).replace(
      /[<>&\u2028\u2029]/g,
      (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"),
    );
  const names = Object.keys(fields).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  if (names.some((name) => typeof fields[name] !== "string")) stop("invalid-source");
  const canonical = "{" + names.map((name) => goJSON(name) + ":" + goJSON(fields[name])).join(",") + "}";
  return createHash("sha256")
    .update(goJSON(["schema", canonical]))
    .digest("hex");
}

// Never load a project module, read a supplied path or send revision contents
// (which may include field names or SQL) back to the browser.
function sourceChain(root, design, driver, bindings) {
  const go = design.runtime === "go";
  const documents = go && ["mysql", "mongodb"].includes(driver);
  let folder = root;
  for (const part of go ? ["migrations"] : ["migrations", "kimepop"]) {
    folder = path.join(folder, part);
    if (!fs.lstatSync(folder).isDirectory()) return;
  }
  const files = fs
    .readdirSync(folder)
    .filter((name) => name.endsWith(".json"))
    .sort();
  if (!files.length) stop("no-source");
  if (files.length > maxRevisions) stop("limit");
  const chain = [];
  let budget = 16 * mib;
  for (const file of files) {
    if (!/^\d{6}-[a-z][a-z0-9-]{0,63}\.json$/.test(file)) return;
    const fd = fs.openSync(
      path.join(folder, file),
      fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0),
    );
    let raw;
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1 || !stat.size) return;
      if (stat.size > 4 * mib || stat.size > budget) stop("limit");
      budget -= stat.size;
      raw = Buffer.alloc(stat.size);
      if (fs.readSync(fd, raw, 0, raw.length, 0) !== raw.length) return;
    } finally {
      fs.closeSync(fd);
    }
    const revision = JSON.parse(raw.toString("utf8"));
    const layout = go ? revision.schema : revision;
    if (
      revision.version !== chain.length + 1 ||
      revision.parent !== (chain.at(-1)?.checksum || "") ||
      String(revision.version).padStart(6, "0") + "-" + revision.name + ".json" !== file ||
      layout?.project !== design.name ||
      layout.driver !== driver ||
      !layout.fields ||
      typeof layout.fields !== "object" ||
      Array.isArray(layout.fields) ||
      (go
        ? layout.enterprise !== false ||
          (documents ? layout.statements !== null : !Array.isArray(layout.statements))
        : !sha.test(layout.contract))
    )
      return;
    if (bindings && file === files.at(-1)) {
      for (const mod of design.modules) {
        const base = layout.fields["module:" + mod.name]?.base;
        if (typeof base === "string" && sha.test(base)) bindings.set(mod.name, base);
      }
    }
    chain.push({
      checksum: createHash("sha256").update(raw).digest("hex"),
      contract: documents ? documentContract(layout.fields) : layout.contract,
    });
  }
  return chain;
}

// The Go operator checks the canonical source using its own compiler. Bind
// that check to the same bounded on-disk chain our live comparison reads.
function documentHead(root, name, driver, expected) {
  if (!["mysql", "mongodb"].includes(driver) || !sha.test(expected)) return;
  try {
    const chain = sourceChain(root, { runtime: "go", name }, driver);
    if (chain?.at(-1)?.checksum === expected) return { revision: chain.length, hash: expected };
  } catch {
    // A missing or malformed revision cannot authorize a copy.
  }
}

function snapshotChain(file, design) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 64 * mib) return;
  const db = new (require("node:sqlite").DatabaseSync)(file, { readOnly: true, timeout: 250 });
  try {
    db.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF");
    const go = design.runtime === "go";
    const table = go ? "kp_migrations" : "kp_documents";
    const def = db
      .prepare("SELECT substr(sql,1,50) AS prefix FROM sqlite_schema WHERE name=? AND type='table'")
      .get(table);
    if (!def) stop("no-history");
    if (!/^CREATE TABLE\s/i.test(def.prefix)) return;
    if (go) {
      const rows = db
        .prepare(
          "SELECT version,substr(checksum,1,65) AS checksum,project=? AND tenant='' AND service='' AS local " +
            "FROM kp_migrations ORDER BY version LIMIT ?",
        )
        .all(design.name, maxRevisions + 1);
      if (rows.length > maxRevisions) stop("limit");
      if (rows.some((r, i) => r.local !== 1 || r.version !== i + 1 || !sha.test(r.checksum))) return;
      return rows;
    }
    const rows = db
      .prepare(
        "SELECT substr(record,1,13) AS id,substr(payload,1,2049) AS body FROM kp_documents " +
          "WHERE collection=? ORDER BY record LIMIT ?",
      )
      .all(ledger.sqlBucket, maxEvents + 1);
    if (rows.length > maxEvents) stop("limit");
    const events = [];
    for (const row of rows) {
      if (typeof row.body !== "string") return;
      if (row.body.length > 2048) stop("limit");
      const event = JSON.parse(row.body);
      if (event._id !== row.id) return;
      events.push(event);
    }
    return ledger.read(events, design.name, "sqlite");
  } finally {
    db.close();
  }
}

function compare(snapshot, project, source) {
  if (!snapshot) stop("invalid-history");
  if (!snapshot.length) stop("no-history");
  if (snapshot.length > maxRevisions) stop("limit");
  const counts = { project: project.length, snapshot: snapshot.length, source };
  for (let i = 0; i < Math.min(project.length, snapshot.length); i++) {
    if (project[i].checksum !== snapshot[i].checksum || project[i].contract !== snapshot[i].contract)
      return { ...counts, state: "diverged", first: i + 1 };
  }
  return {
    ...counts,
    state: counts.snapshot === counts.project ? "match" : counts.snapshot < counts.project ? "behind" : "ahead",
  };
}

function sourceChange(saved, current) {
  return !sha.test(saved) || !sha.test(current) ? "unknown" : saved === current ? "same" : "changed";
}

module.exports = function restoreVersions({ root, file, design, driver, scoped, saved, current }) {
  const source = sourceChange(saved, current);
  const unknown = { state: "unknown", source };
  if (scoped || driver !== "sqlite" || !design.name || !["go", "node"].includes(design.runtime)) return unknown;
  try {
    const project = sourceChain(root, design, driver);
    if (!project) return unknown;
    return compare(snapshotChain(file, design), project, source);
  } catch {
    // A legacy, incomplete or unreadable history is never evidence of a match.
    return unknown;
  }
};

module.exports.documentHead = documentHead;

// Verify ownership before inspecting physical document indexes. A catalog
// mismatch can prevent the Go document driver from opening at all, so an
// independent comparison of the applied prefix is needed on this path.
// The bindings stay inside the host and identify generated Node collections.
module.exports.liveHistory = async function liveHistory({ root, design, database, db, driver }) {
  const bindings = new Map();
  try {
    const project = sourceChain(root, design, driver, bindings);
    if (!project) stop("invalid-source");
    const applied = await require("./restore-ledger")(db, {
      database, design, driver, maxRevisions, maxEvents, stop,
    });
    return { ...compare(applied, project), bindings };
  } catch (error) {
    if (error instanceof Inconclusive) return { state: error.message };
    throw error;
  }
};

// A live copy is mutable. Never reuse the at-review result, or compare the
// main file to a backup while a separate journal could contain newer data.
function copyStamp(file) {
  const stat = fs.lstatSync(file, { bigint: true });
  if (!stat.isFile() || stat.nlink !== 1n || !stat.size) stop("unavailable");
  if (stat.size > 64 * mib) stop("limit");
  for (const suffix of ["-wal", "-journal"]) {
    const sidecar = fs.lstatSync(file + suffix, { throwIfNoEntry: false });
    if (sidecar && (!sidecar.isFile() || sidecar.size)) stop("in-use");
  }
  return [stat.dev, stat.ino, stat.size, stat.ctimeNs, stat.mtimeNs].join(":");
}

async function copyHash(file) {
  const hash = createHash("sha256");
  const stream = fs.createReadStream(file, {
    flags: fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0),
    end: 64 * mib,
  });
  for await (const chunk of stream) hash.update(chunk);
  return hash.digest("hex");
}

module.exports.checkCopy = async function checkCopy({ root, design, driver, job, saved, current, target, open }) {
  let bytes = "unavailable",
    stamp,
    phase = "file";
  const source = sourceChange(saved, current);
  const result = (state) => ({ bytes, versionCheck: { state, source } });
  try {
    if (driver === "sqlite") {
      stamp = copyStamp(target.file);
      const match = (await copyHash(target.file)) === job.sha256;
      if (stamp !== copyStamp(target.file)) stop("in-use");
      bytes = match ? "match" : "changed";
    }
    phase = "source";
    const project = sourceChain(root, design, driver);
    if (!project) stop("invalid-source");
    phase = "history";
    const copy =
      driver === "sqlite"
        ? snapshotChain(target.file, design)
        : await open((db) =>
            require("./restore-ledger")(db, {
              design,
              driver,
              database: target.database,
              maxRevisions,
              maxEvents,
              stop,
            }),
          );
    if (driver === "sqlite" && stamp !== copyStamp(target.file)) {
      bytes = "unavailable";
      stop("in-use");
    }
    return { bytes, versionCheck: compare(copy, project, source) };
  } catch (error) {
    if (error instanceof Inconclusive) return result(error.message);
    if (phase === "source") return result(error.code === "ENOENT" ? "no-source" : "invalid-source");
    if (
      [
        "EACCES",
        "EPERM",
        "42501",
        "28P01",
        "28000",
        "ER_DBACCESS_DENIED_ERROR",
        "ER_TABLEACCESS_DENIED_ERROR",
        "ER_ACCESS_DENIED_ERROR",
        13,
        18,
      ].includes(error.code)
    )
      return result("denied");
    if (phase === "history" && (error instanceof SyntaxError || (!error.code && driver === "sqlite")))
      return result("invalid-history");
    return result("unavailable");
  }
};
