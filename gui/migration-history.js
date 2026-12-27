// One receipt per reviewed action. A restart must never turn an interrupted
// apply into a new request. Keep record values and approval tokens out of it.
const fs = require("node:fs"),
  path = require("node:path");
const { readJSON, writeJSON } = require("./settings");
const { UserError } = require("../utils/project");
const active = new Map();
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const unavailable = () =>
  new UserError("No matching migration receipt. Check the database before continuing.");
module.exports = function migrationHistory(directory) {
  const dir = path.join(directory, "migrations");
  function check() {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const stat = fs.lstatSync(dir);
    if (!stat.isDirectory() || (process.platform !== "win32" && stat.mode & 0o077))
      throw new UserError("Use a private directory for migration receipts.");
  }
  function file(id) {
    if (typeof id !== "string" || !uuid.test(id)) throw unavailable();
    return path.join(dir, id + ".json");
  }
  function lookup(id) {
    check();
    const saved = readJSON(file(id), null);
    if (!saved || saved.id !== id) throw unavailable();
    if (saved.status === "pending" && active.get(dir) !== id) {
      saved.status = "unconfirmed";
      saved.message =
        "The previous host did not confirm the result. Inspect the database and audit history before continuing.";
    }
    return saved;
  }
  function begin({ id, kind, target, revision, settings, plan }) {
    check();
    if (active.has(dir)) throw new UserError("A migration is already running. Check its status.");
    const backup = readJSON(path.join(directory, "backups.json"), []).find(
      (b) =>
        b.operation === "backup" &&
        b.status === "complete" &&
        settings &&
        b.revision === settings &&
        b.sha256 &&
        uuid.test(b.id),
    );
    const event = {
      id,
      kind,
      target,
      revision,
      time: new Date().toISOString(),
      status: "pending",
      backup: backup?.id,
      file: plan?.file,
      checksum: plan?.checksum,
      count: plan?.count,
    };
    try {
      fs.writeFileSync(file(id), JSON.stringify(event), { flag: "wx", mode: 0o600, flush: true });
    } catch {
      throw new UserError("Migration already submitted or receipt unavailable. Check status.");
    }
    active.set(dir, id);
  }
  function finish({ id, status, applied, skipped, managed, completedAt, database }) {
    if (active.get(dir) !== id) throw unavailable();
    try {
      const saved = lookup(id);
      if (saved.status !== "pending") throw unavailable();
      writeJSON(file(id), {
        ...saved,
        applied,
        skipped,
        managed,
        ...(status === "complete" && Number.isFinite(Date.parse(completedAt)) && { completedAt }),
        // PostgreSQL preflight returns current_database()/current_schema().
        // Keep that scope intact on restart. Never persist a URI or path here.
        ...(["revision", "rollback"].includes(saved.kind) && typeof database === "string" &&
          /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}(?:\/[A-Za-z0-9_][A-Za-z0-9_-]{0,62})?$/.test(database) &&
          { database }),
        status: ["complete", "rejected"].includes(status) ? status : "unconfirmed",
      });
    } finally {
      active.delete(dir);
    }
  }
  function list() {
    check();
    return fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".json") && uuid.test(f.slice(0, -5)))
      .map((f) => lookup(f.slice(0, -5)))
      .sort((a, b) => b.time.localeCompare(a.time))
      .slice(0, 100);
  }
  // Only the tenant coordinator can supply the original matching attempt
  // after authenticating the archive and the transaction-local evidence.
  function reconcileTransfer({ id, kind, target, revision, checksum }) {
    const saved = lookup(id);
    if (active.has(dir) || !["tenant-export", "tenant-import"].includes(kind) ||
        saved.kind !== kind || saved.target !== target || saved.revision !== revision ||
        !checksum || saved.checksum !== checksum ||
        !["unconfirmed", "complete"].includes(saved.status)) throw unavailable();
    if (saved.status === "unconfirmed") {
      delete saved.message;
      writeJSON(file(id), { ...saved, status: "complete", reconciledAt: new Date().toISOString() });
    }
  }
  return {
    begin,
    finish,
    reconcileTransfer,
    lookup,
    list,
    busy: () => active.has(dir),
    owns: (id) => !!id && active.get(dir) === id,
  };
};
