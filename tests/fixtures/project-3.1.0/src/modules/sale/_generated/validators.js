/* kimepop:generated — do not edit.
   Derived from sale.spec.js. Re-run `kimepop generate` after changing it. */

const { ValidationError, BusinessRuleError } = require("../../../core/builders/errors");

const saleFields = ["amount","invoice"];
const REQUIRED_ON_CREATE = ["amount"];
const SORTABLE = ["createdAt","lastModifiedAt","amount","invoice"];
const KNOWN_FIELD_NAMES = ["amount","invoice"];
const NON_UPDATABLE = [];

/**
 * Request validators (§13). These shape and coerce untrusted input; domain
 * invariants are re-checked by the entity, which is the authority (§13.1).
 *
 * Internal fields are excluded from saleFields and SORTABLE because
 * they are never part of a request, and sorting by a secret field is an ordering oracle.
 * inputOnly fields are excluded from both for a different reason: nothing persists them,
 * so after creation they are not a field at all — see validateCreateSale below for where
 * they *are* accepted.
 * SORTABLE itself is not exported for widening — it is exported read-only so a wrapper
 * can inspect it, but the real escape hatch is the second argument accepted by
 * validateListSales: a project that deliberately wants an internal field to be sortable
 * passes it as extraSortable, per call, from its own validators/index.js wrapper:
 *
 *   const { validateListSales } = generated;
 *   module.exports = {
 *     ...generated,
 *     validateListSales: (query) => validateListSales(query, { extraSortable: ["lockedAt"] }),
 *   };
 */

function pickFields(input = {}) {
  const picked = {
    amount: input.amount === undefined ? undefined : Number(input.amount),
    invoice: typeof input.invoice === "string" ? input.invoice.trim() : input.invoice,
  };
  // Unknown keys are dropped, not rejected — clients may send extras. Used
  // by validateUpdateSale and by validateCreateSale — this
  // module declares no inputOnly field and no updatable:false field, so
  // create and update accept the same field set.
  return Object.fromEntries(
    Object.entries(picked).filter(([, value]) => value !== undefined)
  );
}

function requireId(value, label = "saleId") {
  if (!value || typeof value !== "string") {
    throw new ValidationError(`${label} is required.`, [label]);
  }
  return value;
}

function validateFindSale({ saleId } = {}) {
  return { saleId: requireId(saleId) };
}

/**
 * §8.5 — page/limit normalised and capped here as well as in the repository.
 *
 * @param {object} [options]
 * @param {string[]} [options.extraSortable] - internal field names a project has
 *   deliberately decided to allow sorting on, in this call only (see the module
 *   comment above for the wrapper pattern). Unknown names are rejected.
 */
function validateListSales(query = {}, { extraSortable = [] } = {}) {
  const filter = {};
  if (query.invoice !== undefined) filter.invoice = String(query.invoice);


  const unknownExtraSortable = extraSortable.filter(
    (name) => !KNOWN_FIELD_NAMES.includes(name)
  );
  if (unknownExtraSortable.length) {
    throw new ValidationError(
      `extraSortable contains unknown field(s): ${unknownExtraSortable.join(", ")}.`,
      ["extraSortable"]
    );
  }
  const allowedSort = extraSortable.length ? [...SORTABLE, ...extraSortable] : SORTABLE;

  const sort = typeof query.sort === "string" ? query.sort : "-createdAt";
  for (const token of sort.split(/[\s,]+/).filter(Boolean)) {
    const key = token.replace(/^-/, "");
    if (!allowedSort.includes(key)) {
      throw new ValidationError(`Cannot sort by "${key}".`, ["sort"]);
    }
  }

  return {
    filter,
    page: Math.max(1, Number(query.page) || 1),
    limit: Math.min(100, Math.max(1, Number(query.limit) || 25)),
    sort,
    includeArchived: query.includeArchived === "true" || query.includeArchived === true,
  };
}

function validateCreateSale(input = {}) {
  const data = pickFields(input);
  const missing = REQUIRED_ON_CREATE.filter(
    (name) => data[name] === undefined || data[name] === ""
  );
  if (missing.length) {
    throw new ValidationError(
      `Missing required field(s): ${missing.join(", ")}.`,
      missing
    );
  }
  return data;
}

function validateCreateSales({ items } = {}) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new ValidationError("items must be a non-empty array.", ["items"]);
  }
  if (items.length > 100) {
    throw new ValidationError("At most 100 items per bulk request.", ["items"]);
  }
  return { items: items.map(validateCreateSale) };
}

function validateUpdateSale({ saleId, ...input } = {}) {
  requireId(saleId);
  // The generic PATCH is for plain edits. Status moves go through
  // /status (or a use case) so transitions and managed statuses hold, and
  // non-updatable fields stay as created — see the module spec.
  const locked = NON_UPDATABLE.find((name) => input[name] !== undefined);
  if (locked) {
    throw new ValidationError(`${locked} cannot be changed after creation.`, [locked]);
  }
  const changes = pickFields(input);
  if (Object.keys(changes).length === 0) {
    throw new ValidationError("No updatable fields supplied.");
  }
  return { saleId: requireId(saleId), ...changes };
}

function validateUpdateSales({ items } = {}) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new ValidationError("items must be a non-empty array.", ["items"]);
  }
  return { items: items.map(validateUpdateSale) };
}

function validateArchiveSale({ saleId, reason } = {}) {
  // §6.5 — archiving is an audited action, so a reason is mandatory.
  if (!reason || typeof reason !== "string" || !reason.trim()) {
    throw new ValidationError("An archive reason is required.", ["reason"]);
  }
  return { saleId: requireId(saleId), reason: reason.trim() };
}

function validateArchiveSales({ ids, reason } = {}) {
  if (!Array.isArray(ids) || ids.length === 0) {
    throw new ValidationError("ids must be a non-empty array.", ["ids"]);
  }
  if (!reason || !String(reason).trim()) {
    throw new ValidationError("An archive reason is required.", ["reason"]);
  }
  return { ids: ids.map((id) => requireId(id, "id")), reason: String(reason).trim() };
}

function validateRestoreSale({ saleId } = {}) {
  return { saleId: requireId(saleId) };
}

function validateRestoreSales({ ids } = {}) {
  if (!Array.isArray(ids) || ids.length === 0) {
    throw new ValidationError("ids must be a non-empty array.", ["ids"]);
  }
  return { ids: ids.map((id) => requireId(id, "id")) };
}

/** §15.5 — hard delete is restricted; a reason is recorded for the audit log. */
function validateDeleteSale({ saleId, reason } = {}) {
  if (!reason || !String(reason).trim()) {
    throw new ValidationError(
      "A reason is required to permanently delete a record.",
      ["reason"]
    );
  }
  return { saleId: requireId(saleId), reason: String(reason).trim() };
}

function validateDeleteSales({ ids, reason } = {}) {
  if (!Array.isArray(ids) || ids.length === 0) {
    throw new ValidationError("ids must be a non-empty array.", ["ids"]);
  }
  if (!reason || !String(reason).trim()) {
    throw new ValidationError(
      "A reason is required to permanently delete records.",
      ["reason"]
    );
  }
  return { ids: ids.map((id) => requireId(id, "id")), reason: String(reason).trim() };
}

module.exports = {
  validateFindSale,
  validateListSales,
  validateCreateSale,
  validateCreateSales,
  validateUpdateSale,
  validateUpdateSales,
  validateArchiveSale,
  validateArchiveSales,
  validateRestoreSale,
  validateRestoreSales,
  validateDeleteSale,
  validateDeleteSales,
  pickFields,
  saleFields,
  SORTABLE,
};
