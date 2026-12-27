const { ValidationError, AuthorizationError } = require("./errors/types");

/**
 * The built-in lookup query every module exposes at `GET /lookup` (3.3.0).
 *
 * A client that shows a reference — a client picker, the name beside an id —
 * asks for `{ id, label, status?, isArchived }` either by ids (archived
 * included, so an old record still renders) or by a prefix of the first
 * display field (non-archived, at most 20). Every record passes the module
 * policy; a record the actor may not see is left out rather than failing the
 * whole request, so a lookup never reveals more than a find would.
 */
const { MAX_IDS, MAX_Q, SEARCH_LIMIT } = require("../utils/lookupLimits");

function parseIds(ids) {
  const list = Array.isArray(ids) ? ids : String(ids).split(",");
  return list
    .filter((id) => typeof id === "string" || typeof id === "number")
    .map((id) => String(id).trim())
    .filter(Boolean);
}

module.exports = function buildMakeLookup({
  repository,
  idField,
  display,
  hasStatus = false,
  policy,
  enforcePolicy,
}) {
  if (!repository) throw new Error("buildMakeLookup requires a repository");
  if (!idField) throw new Error("buildMakeLookup requires idField");
  if (!Array.isArray(display) || !display.length) {
    throw new Error("buildMakeLookup requires at least one display field");
  }
  if (typeof policy !== "function") throw new Error("buildMakeLookup requires a policy");
  if (typeof enforcePolicy !== "function") {
    throw new Error("buildMakeLookup requires enforcePolicy");
  }

  return async function lookup({ actor, input = {} } = {}) {
    const hasIds = input?.ids != null;
    const hasQ = input?.q != null;
    if (hasIds === hasQ) {
      throw new ValidationError("lookup takes exactly one of ids or q.");
    }

    let records;
    let order = null;
    if (hasIds) {
      const ids = [...new Set(parseIds(input.ids))];
      if (ids.length < 1 || ids.length > MAX_IDS) {
        throw new ValidationError(`ids must list 1 to ${MAX_IDS} ids.`);
      }
      // Full records (default projection): the policy may read any field,
      // and a narrowed record could make an ownership check pass or fail
      // for the wrong reason.
      records = await repository.findByIds(ids, { includeArchived: true });
      order = ids;
    } else {
      const q = typeof input.q === "string" ? input.q : String(input.q);
      if (q.length < 1 || q.length > MAX_Q) {
        throw new ValidationError(`q must be 1 to ${MAX_Q} characters.`);
      }
      // Limit visible results, not candidates. The repository streams small
      // batches under a database time limit; denied rows do not consume slots.
      records = await repository.searchPrefix(display[0], q, { limit: SEARCH_LIMIT, stream: true });
    }

    records = records || [];
    if (order) {
      const byId = new Map(records.map((record) => [String(record[idField]), record]));
      records = order.map((id) => byId.get(id)).filter(Boolean);
    }

    const data = [];
    for await (const record of records) {
      try {
        await enforcePolicy(policy(actor, record), "");
      } catch (error) {
        if (error instanceof AuthorizationError) continue;
        throw error;
      }
      const item = {
        id: record[idField],
        label: display
          .map((field) => record[field])
          .filter((value) => value != null && value !== "")
          .join(" "),
      };
      if (hasStatus) item.status = record.status;
      item.isArchived = Boolean(record.isArchived);
      data.push(item);
      if (hasQ && data.length === SEARCH_LIMIT) break;
    }
    return { data };
  };
};

module.exports.MAX_IDS = MAX_IDS;
module.exports.MAX_Q = MAX_Q;
module.exports.SEARCH_LIMIT = SEARCH_LIMIT;
