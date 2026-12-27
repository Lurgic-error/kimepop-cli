// A bounded parent is authorized and inspected inside the same transaction
// as the record and its audit. Ordinary references never install this guard.
const { AuthorizationError, BusinessRuleError, SystemError } = require("../builders/errors/types");
const { principals } = require("./fieldPersistence");
const { hasPermission } = require("../utils/authorize");
const sql = require("./sql");

const maxEdges = 100000;
function deny() {
  // Missing, archived and out-of-scope parents have the same public outcome.
  throw new AuthorizationError("Parent record is unavailable.");
}
function invalid() {
  throw new BusinessRuleError("This move would create a cycle or exceed the hierarchy depth.");
}

function bindHierarchy(source, store, idField) {
  const { parents, read, authorize } = source.schema.$kimepopHierarchy;
  if (
    !source.schema.$kimepopJournal ||
    !read ||
    typeof authorize !== "function" ||
    !parents?.length ||
    parents.some(
      (p) =>
        !Number.isInteger(p.depth) ||
        p.depth < 1 ||
        p.depth > 64 ||
        source.schema.paths[p.field]?.instance !== "String" ||
        source.schema.paths[p.field].options.select === false,
    )
  )
    throw new SystemError("Hierarchy checks require a current, audited application model.");

  // SQL takes its existing write lock before reading. Mongo snapshot
  // isolation alone allows opposing moves to commit on distinct rows.
  // Make the writers contend on one document per owning collection so a
  // retry evaluates the whole graph again in a fresh transaction.
  async function serialize(session) {
    if (sql.ready()) {
      return sql.transaction((tx) => {
        if (tx !== session) throw new SystemError("Hierarchy transaction required.");
      });
    }
    if (!session?.inTransaction?.() || session.client !== source.db.getClient())
      throw new SystemError("Hierarchy transaction required.");
    await source.db
      .collection("_kp_hierarchy_locks")
      .updateOne({ _id: source.collection.name }, { $inc: { revision: 1 } }, { upsert: true, session });
  }

  async function descendantsFit(field, id, remaining, session) {
    const edges = await store
      .find({ [field]: { $ne: null } }, { [idField]: 1, [field]: 1 })
      .session(session)
      .limit(maxEdges + 1)
      .lean()
      .exec();
    if (edges.length > maxEdges) throw new BusinessRuleError("Hierarchy exceeds traversal limit.");
    const children = new Map();
    for (const row of edges) {
      const parent = row[field];
      if (!parent) continue;
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(row[idField]);
    }
    let level = [id];
    const seen = new Set();
    while (level.length) {
      if (remaining-- < 0) invalid();
      const next = [];
      for (const key of level) {
        if (seen.has(key)) invalid();
        seen.add(key);
        for (const child of children.get(key) || []) next.push(child);
      }
      level = next;
    }
  }

  async function checkParent({ field, depth }, id, parent, creating, session) {
    if (parent == null) return;
    const principal = principals.getStore();
    if (!principal?.actor?.userId || !hasPermission(principal.permissions, read)) deny();
    const seen = new Set([id]);
    let remaining = depth;
    while (parent != null) {
      if (typeof parent !== "string" || !parent) deny();
      if (seen.has(parent) || --remaining < 0) invalid();
      seen.add(parent);
      const row = await store
        .findOne({ [idField]: parent, isArchived: { $ne: true } })
        .session(session)
        .lean()
        .exec();
      if (!row) deny();
      const ancestor = row[field];
      // Never return an authored policy error containing row data.
      try {
        if ((await authorize(principal.actor, row)) !== true) deny();
      } catch {
        deny();
      }
      parent = ancestor;
    }
    if (!creating) await descendantsFit(field, id, remaining, session);
  }

  async function guardReferences(ids, archiving, session) {
    for (const { field, restrictArchive } of parents) {
      if (archiving && !restrictArchive) continue;
      if (
        await store
          .exists({ [field]: { $in: ids } })
          .session(session)
          .exec()
      )
        throw new BusinessRuleError("Record still has dependent references.");
    }
  }

  return {
    async write(row, id, creating, session) {
      await serialize(session);
      if (row.isArchived) await guardReferences([id], true, session);
      for (const config of parents) {
        if (Object.hasOwn(row, config.field))
          await checkParent(config, id, row[config.field], creating, session);
      }
    },
    async remove(ids, session) {
      await serialize(session);
      await guardReferences(ids, false, session);
    },
    guardCopies(set) {
      if (Object.keys(set || {}).some((key) => parents.some((p) => key.split(".")[0] === p.field)))
        throw new BusinessRuleError("Copy synchronization cannot move hierarchy links.");
    },
  };
}

module.exports = { bindHierarchy };
