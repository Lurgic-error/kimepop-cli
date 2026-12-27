// Generated row policy. Only the authenticated request supplies the subject
// and grants. Neither a controller argument nor a record can supply a grant.
const { AuthorizationError, BusinessRuleError, SystemError, ValidationError } = require("../builders/errors/types");
const { hasPermission } = require("../utils/authorize");

function denied() {
  throw new AuthorizationError("Record unavailable.");
}

function checkInput(input) {
  const reserved = ["createdBy", "assignedTo", "assignment", "assigneeId", "ownerId"];
  if (input && Object.keys(input).some(key => reserved.includes(key.split(".")[0])))
    throw new AuthorizationError("Creation identity and assignments cannot be changed in a record.");
}

// Integrity must include hidden referrers. The caller receives only a generic
// refusal. Never reveal their IDs, module, details or count to a target user.
async function assertDetached(store, link, ids, archive, session) {
  if ((archive ? link.onArchive : link.onDelete) !== "restrict") return;
  const filter = { [link.field]: { $in: ids } };
  if (archive) filter.isArchived = { $ne: true };
  if (await store.exists(filter).session(session ?? null).exec())
    throw new BusinessRuleError("Record still has dependent references.");
}

function bindScope(source, store, idField, principals) {
  const { mode, module: name, read, authorize, links, policy, entity } = source.schema.$kimepopRecordScope;
  const assigned = mode === "assigned";
  if (!source.schema.$kimepopJournal || !name || typeof authorize !== "function" ||
      (assigned ? !source.schema.$kimepopWorkflow : mode !== "creator" && !(mode === "context" && policy)))
    throw new SystemError("Record access requires a current, audited business model.");

  function identity() {
    const request = principals.getStore();
    const p = request?.workflowPrincipal;
    if (typeof p?.id !== "string" || !p.id.trim() || p.id !== request.actor?.userId || !Array.isArray(p.grants))
      denied();
    // A human write can stage an outgoing delivery. Only incoming service
    // identities occupy the reserved service: namespace.
    if (!assigned) {
      if (policy && request.recordAuthority !== undefined)
        return { ...p, assignments: request.recordAuthority?.(name, p.id) || [] };
      return p;
    }
    if (p.id.startsWith("service:") || (p.type != null && p.type !== "human")) denied();
    if (request.recordAuthority !== undefined) {
      const assignments = request.recordAuthority?.(name, p.id);
      if (!assignments) denied();
      return { ...p, assignments };
    }
    if (!p.grants.includes("workflow:human")) denied();
    return { ...p, assignments: p.grants };
  }

  // Both document stores evaluate the same filter before projection,
  // pagination, aggregation and optimistic writes. Type checks exclude legacy
  // arrays which could otherwise satisfy MongoDB scalar membership tests.
  function context(p, write) {
    const op = principals.getStore()?.recordOperation;
    if (!op || !entity) denied();
    const local = op.entity === entity && op.idField === idField;
    if (write && (!local || op.action === "find")) denied();
    // A reference reads its target under that module's Find policy. Never
    // inherit an Update, Create or command grant from the referring module.
    return require("./contextPolicy").plan(policy, p, name, idField, local ? op.action : "find");
  }
  function restrict(filter, write) {
    const p = identity();
    const checks = policy ? [context(p, write).filter] : [];
    if (mode === "context") return { ...filter, $and: [...(filter.$and || []), ...checks] };
    const owner = "createdBy.userId";
    const allowed = [{ [owner]: p.id }];
    if (assigned) {
      const prefix = name + ":assigned:";
      const ids = p.assignments.filter(g => typeof g === "string" && g.startsWith(prefix))
        .map(g => g.slice(prefix.length)).filter(id => id && id !== "*");
      if (ids.length) allowed.push({ [idField]: { $in: ids } });
    }
    const conditions = [
      { $or: allowed },
      { [owner]: { $regex: "\\S" }, [idField]: { $regex: "\\S" } },
      { $expr: { $and: [owner, idField].map(key => ({ $eq: [{ $type: "$" + key }, "string"] })) } },
    ];
    return { ...filter, $and: [...(filter.$and || []), ...conditions, ...checks] };
  }

  // Only expose the operations this repository uses. A future store method
  // cannot accidentally fall through to an unscoped model.
  const model = { modelName: store.modelName };
  for (const method of ["create", "insertMany"]) {
    model[method] = (rows, options) => {
      const p = identity();
      if (rows.some(row => row.createdBy?.userId !== p.id || !row[idField])) denied();
      if (policy) {
        const decision = context(p, true);
        if (principals.getStore().recordOperation.action !== "create" || !rows.every(decision.accepts)) denied();
      }
      return store[method](rows, options);
    };
  }
  for (const method of ["findOne", "find", "exists", "countDocuments", "deleteOne", "deleteMany"])
    model[method] = (filter, ...args) => store[method](restrict(filter, method.startsWith("delete")), ...args);
  for (const method of ["findOneAndUpdate", "updateMany"]) {
    model[method] = (filter, changes, options) => {
      if (Object.keys(changes).some(key => key !== "$set") || !changes.$set) denied();
      checkInput(changes.$set);
      return store[method](restrict(filter, true), changes, options);
    };
  }

  async function canLink(row) {
    const p = identity();
    if (!read || !(p.type === "service" ? p.grants.includes(read) : hasPermission(p.grants, read))) return false;
    try {
      return await authorize(principals.getStore().actor, structuredClone(row)) === true;
    } catch {
      return false;
    }
  }
  function guard(filter, includeArchived, session) {
    const [key] = Object.keys(filter);
    const link = links.find(ref => ref.field === key);
    if (!link || Object.keys(filter).length !== 1 || typeof filter[key] !== "string" || !filter[key]) denied();
    return assertDetached(store, link, [filter[key]], !includeArchived, session);
  }

  // Preflight the whole selection inside the first audited write. Every
  // individual write still applies its own policy and version check.
  const approved = new WeakSet();
  async function preflight(id, session, projection, publicRow) {
    const request = principals.getStore();
    const batch = request?.recordBatch;
    if (!batch || batch.idField !== idField) return;
    const { ids, action } = batch;
    if (!ids.length || ids.length > 100 || ids.some(value => !value) || new Set(ids).size !== ids.length)
      throw new ValidationError("Choose 1–100 distinct record IDs.");
    if (!ids.includes(id)) denied();
    if (approved.has(batch)) return;
    const filter = { [idField]: { $in: ids } };
    if (action !== "delete") filter.isArchived = action === "restore" ? true : { $ne: true };
    const rows = await model.find(filter, projection).session(session ?? null).lean().exec();
    if (rows.length !== ids.length) denied();
    for (const row of rows) {
      if (await authorize(request.actor, publicRow(row)) === false) denied();
    }
    approved.add(batch);
  }
  return { model: Object.freeze(model), denied, canLink, guard, preflight };
}

module.exports = { bindScope, checkInput, assertDetached };
