// The CLI and generated application verify the same append-only schema ledger.
// No spec is executed at startup. Only the generated schema and field checks
// are fingerprinted, so edits to authored handlers never require a migration.
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const sqlBucket = "_schema_revisions";
const mongoBucket = "_kp_schema_revisions";
const digest = (text) => createHash("sha256").update(text).digest("hex");
const key = (n) => String(n).padStart(12, "0");
function signature(modulesDir, native) {
  const files = [];
  function visit(dir, prefix) {
    for (const child of fs
      .readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      if (!child.isDirectory()) continue;
      const folder = path.join(dir, child.name);
      if (!fs.readdirSync(folder).some((name) => name.endsWith(".spec.js"))) continue;
      const module = prefix + child.name;
      for (const file of ["schema.js", "fieldRules.js"]) {
        const text = fs.readFileSync(path.join(folder, "_generated", file), "utf8").replace(/\r\n/g, "\n");
        if (native && file === "schema.js") {
          const layout = /^  schema\.\$kimepopRelational = ([^\r\n]+);$/m.exec(text);
          if (layout) native.push(JSON.parse(layout[1]));
        }
        files.push([module, file, digest(text)]);
      }
      visit(folder, module + "/");
    }
  }
  visit(modulesDir, "");
  return digest(JSON.stringify(files));
}

function revision(entry, operation, spec) {
  return {
    _id: key(entry),
    operation,
    project: spec.project,
    driver: spec.driver,
    version: spec.version,
    checksum: spec.hash,
    contract: spec.contract,
    at: new Date().toISOString(),
  };
}

function read(events, project, driver) {
  const versions = [];
  for (const [i, event] of events.entries()) {
    const head = versions.at(-1);
    if (
      !event ||
      event._id !== key(i + 1) ||
      event.project !== project ||
      event.driver !== driver ||
      !/^[a-f0-9]{64}$/.test(event.checksum) ||
      !/^[a-f0-9]{64}$/.test(event.contract) ||
      typeof event.at !== "string" ||
      !Number.isFinite(Date.parse(event.at))
    )
      throw Error("Invalid schema revision history.");
    if (event.operation === "apply" && event.version === versions.length + 1) versions.push(event);
    else if (
      event.operation === "rollback" &&
      versions.length > 1 &&
      event.version === versions.length &&
      head.checksum === event.checksum &&
      head.contract === event.contract
    )
      versions.pop();
    else throw Error("Invalid schema revision order.");
  }
  return versions;
}

async function historySQL(db) {
  return (
    await db("kp_documents").where({ collection: sqlBucket }).select("record", "payload").orderBy("record")
  ).map(({ record, payload }) => {
    const row = JSON.parse(payload);
    if (row._id !== record) throw Error("Invalid schema revision key.");
    return row;
  });
}
function historyMongo(db, session) {
  return db.collection(mongoBucket).find({}, { session }).sort({ _id: 1 }).toArray();
}
async function verify(database, driver) {
  const events = await (driver === "mongodb" ? historyMongo(database) : historySQL(database));
  const native = [];
  if (!events.length && !["postgres","sqlite"].includes(driver)) return;
  const contract = signature(path.resolve(__dirname, "../../modules"), native);
  if (!events.length && !native.length)
    return require("./relational").reconcile(database, driver, native);
  const project = require("../../../package.json").name;
  const head = read(events, project, driver).at(-1);
  if (!head || head.contract !== contract)
    throw Error("Schema revision differs from this service. Run kimepop migrate verify.");
  if (native.length || ["sqlite", "postgres"].includes(driver))
    await require("./relational").reconcile(database, driver, native);
}

module.exports = {
  signature,
  digest,
  revision,
  read,
  historySQL,
  historyMongo,
  verify,
  sqlBucket,
  mongoBucket,
};
