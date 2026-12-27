// Append-only register. Allocations are unique by reference and by owner.
// The state history, counter and business record share one database transaction.
const { AuthorizationError, BusinessRuleError, ConflictError, SystemError } = require("../builders/errors/types");
const { numberKey, tracked, transition, reasonFor } = require("../utils/numbering");
const sql = require("./sql");

function bindRegister(model, spec) {
  const fields = spec.fields.filter(f => tracked(f.numbering));
  if (!fields.length) return null;

  async function append(kind, field, key, entry, session) {
    const parts = [spec.module, field, kind, key];
    const id = numberKey(parts);
    const record = { kind, module:spec.module, field, ...entry };
    if (sql.ready()) return sql.appendNumber(id, record, session);
    await model.db.collection("_kp_number_register").insertOne({ _id:id, ...record }, { session });
  }

  async function atomic(session, work) {
    if (sql.ready()) return sql.transaction(work);
    if (session) {
      if (!session.inTransaction()) throw new SystemError("Tracked numbers require an active transaction.");
      return work(session);
    }
    const db = model.db;
    const { withTransaction } = require("./withTransaction");
    return withTransaction({ connection:db, startSession:() => db.startSession() }, work, {requireTransaction:true});
  }

  async function apply(row, recordId, previous, session, reason, actor = row.createdBy) {
    const states = {};
    const creating = !previous;
    const status = row.status ?? previous?.status;
    for (const { name, numbering } of fields) {
      const prior = previous?.metadata?.numberStates?.[name];
      const state = transition(numbering, prior, status, reason, row.isArchived, creating);
      states[name] = state;
      if (!creating && state === prior) continue;
      if (!actor?.userId) throw new AuthorizationError("A number change requires an actor.");
      const reference = creating ? row[name] : previous[name];
      if (!recordId || !reference) throw new BusinessRuleError("Missing number registration.");
      const version = row.version ?? (creating ? 1 : previous.version + 1);
      const entry = { recordId, reference, state, version, status, reason:reason || null,
        actorId:actor?.userId, occurredAt:new Date().toISOString() };
      if (creating) {
        await append("allocation",name,reference,entry,session);
        await append("owner",name,recordId,{ recordId, reference },session);
      } else {
        await append("transition",name,[recordId,version],entry,session);
      }
    }
    row.metadata = { ...previous?.metadata, ...row.metadata, numberStates:states };
  }

  async function update(store, filter, id, changes, set, session) {
    if (!sql.ready() && !session?.inTransaction()) throw new SystemError("Tracked numbers require an active transaction.");
    const previous = await store.findOne(filter).session(session).lean().exec();
    if (!previous) return; // Preserve the repository's usual missing/stale result.
    if (changes.version != null && changes.version !== previous.version + 1)
      throw new ConflictError("The numbered record has changed.");
    filter.version = previous.version;
    set.version = previous.version + 1;
    await apply(set,id,previous,session,reasonFor(changes.metadata),changes.lastModifiedBy);
  }

  function denyDelete() { throw new BusinessRuleError("Numbered records must be retained."); }
  return { atomic, apply, update, denyDelete };
}
module.exports = { bindRegister };
