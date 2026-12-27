/* kimepop:generated — do not edit.
   Derived from invoice.spec.js. Re-run `kimepop generate` after changing it. */

const { ValidationError, BusinessRuleError } = require("../../../core/builders/errors");

const invoiceFields = ["number","total","issuedOn","cancelReason"];
const REQUIRED_ON_CREATE = ["number","total"];
const SORTABLE = ["createdAt","lastModifiedAt","number","total","issuedOn","cancelReason"];
const KNOWN_FIELD_NAMES = ["number","total","issuedOn","cancelReason"];
const NON_UPDATABLE = [];
const STATUSES = ["draft","issued","paid","cancelled","archived"];
const MANAGED_STATUSES = [];

/**
 * Request validators (§13). These shape and coerce untrusted input; domain
 * invariants are re-checked by the entity, which is the authority (§13.1).
 *
 * Internal fields are excluded from invoiceFields and SORTABLE because
 * they are never part of a request, and sorting by a secret field is an ordering oracle.
 * inputOnly fields are excluded from both for a different reason: nothing persists them,
 * so after creation they are not a field at all — see validateCreateInvoice below for where
 * they *are* accepted.
 * SORTABLE itself is not exported for widening — it is exported read-only so a wrapper
 * can inspect it, but the real escape hatch is the second argument accepted by
 * validateListInvoices: a project that deliberately wants an internal field to be sortable
 * passes it as extraSortable, per call, from its own validators/index.js wrapper:
 *
 *   const { validateListInvoices } = generated;
 *   module.exports = {
 *     ...generated,
 *     validateListInvoices: (query) => validateListInvoices(query, { extraSortable: ["lockedAt"] }),
 *   };
 */

function pickFields(input = {}) {
  const picked = {
    number: typeof input.number === "string" ? input.number.trim() : input.number,
    total: input.total === undefined ? undefined : Number(input.total),
    issuedOn: input.issuedOn === undefined ? undefined : new Date(input.issuedOn),
    cancelReason: typeof input.cancelReason === "string" ? input.cancelReason.trim() : input.cancelReason,
  };
  // Unknown keys are dropped, not rejected — clients may send extras. Used
  // by validateUpdateInvoice and by validateCreateInvoice — this
  // module declares no inputOnly field and no updatable:false field, so
  // create and update accept the same field set.
  return Object.fromEntries(
    Object.entries(picked).filter(([, value]) => value !== undefined)
  );
}

function requireId(value, label = "invoiceId") {
  if (!value || typeof value !== "string") {
    throw new ValidationError(`${label} is required.`, [label]);
  }
  return value;
}

function validateFindInvoice({ invoiceId } = {}) {
  return { invoiceId: requireId(invoiceId) };
}

/**
 * §8.5 — page/limit normalised and capped here as well as in the repository.
 *
 * @param {object} [options]
 * @param {string[]} [options.extraSortable] - internal field names a project has
 *   deliberately decided to allow sorting on, in this call only (see the module
 *   comment above for the wrapper pattern). Unknown names are rejected.
 */
function validateListInvoices(query = {}, { extraSortable = [] } = {}) {
  const filter = {};
  if (query.number !== undefined) filter.number = String(query.number);
  if (query.cancelReason !== undefined) filter.cancelReason = String(query.cancelReason);
  if (query.status !== undefined) {
    if (!STATUSES.includes(query.status)) {
      throw new ValidationError(
        `status must be one of: ${STATUSES.join(", ")}.`,
        ["status"]
      );
    }
    filter.status = query.status;
  }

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

function validateCreateInvoice(input = {}) {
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

function validateCreateInvoices({ items } = {}) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new ValidationError("items must be a non-empty array.", ["items"]);
  }
  if (items.length > 100) {
    throw new ValidationError("At most 100 items per bulk request.", ["items"]);
  }
  return { items: items.map(validateCreateInvoice) };
}

function validateUpdateInvoice({ invoiceId, ...input } = {}) {
  requireId(invoiceId);
  // The generic PATCH is for plain edits. Status moves go through
  // /status (or a use case) so transitions and managed statuses hold, and
  // non-updatable fields stay as created — see the module spec.
  const locked = NON_UPDATABLE.find((name) => input[name] !== undefined);
  if (locked) {
    throw new ValidationError(`${locked} cannot be changed after creation.`, [locked]);
  }
  if (input.status !== undefined) {
    throw new ValidationError("status cannot be changed here; use PATCH /invoices/:invoiceId/status.", ["status"]);
  }
  const changes = pickFields(input);
  if (Object.keys(changes).length === 0) {
    throw new ValidationError("No updatable fields supplied.");
  }
  return { invoiceId: requireId(invoiceId), ...changes };
}

function validateUpdateInvoices({ items } = {}) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new ValidationError("items must be a non-empty array.", ["items"]);
  }
  return { items: items.map(validateUpdateInvoice) };
}

function validateChangeInvoiceStatus({ invoiceId, status, reason } = {}) {
  if (typeof status !== "string" || !STATUSES.includes(status)) {
    throw new ValidationError(`status must be one of: ${STATUSES.join(", ")}.`, ["status"]);
  }
  if (MANAGED_STATUSES.includes(status)) {
    throw new BusinessRuleError(`${status} is set by a business action, not directly.`, ["status"]);
  }
  if (status === "archived") {
    throw new BusinessRuleError("archived is set by PATCH /invoices/:invoiceId/archive, not directly.", ["status"]);
  }
  const trimmed = typeof reason === "string" ? reason.trim() : "";
  return { invoiceId: requireId(invoiceId), status, reason: trimmed || null };
}

function validateArchiveInvoice({ invoiceId, reason } = {}) {
  // §6.5 — archiving is an audited action, so a reason is mandatory.
  if (!reason || typeof reason !== "string" || !reason.trim()) {
    throw new ValidationError("An archive reason is required.", ["reason"]);
  }
  return { invoiceId: requireId(invoiceId), reason: reason.trim() };
}

function validateArchiveInvoices({ ids, reason } = {}) {
  if (!Array.isArray(ids) || ids.length === 0) {
    throw new ValidationError("ids must be a non-empty array.", ["ids"]);
  }
  if (!reason || !String(reason).trim()) {
    throw new ValidationError("An archive reason is required.", ["reason"]);
  }
  return { ids: ids.map((id) => requireId(id, "id")), reason: String(reason).trim() };
}

function validateRestoreInvoice({ invoiceId } = {}) {
  return { invoiceId: requireId(invoiceId) };
}

function validateRestoreInvoices({ ids } = {}) {
  if (!Array.isArray(ids) || ids.length === 0) {
    throw new ValidationError("ids must be a non-empty array.", ["ids"]);
  }
  return { ids: ids.map((id) => requireId(id, "id")) };
}

/** §15.5 — hard delete is restricted; a reason is recorded for the audit log. */
function validateDeleteInvoice({ invoiceId, reason } = {}) {
  if (!reason || !String(reason).trim()) {
    throw new ValidationError(
      "A reason is required to permanently delete a record.",
      ["reason"]
    );
  }
  return { invoiceId: requireId(invoiceId), reason: String(reason).trim() };
}

function validateDeleteInvoices({ ids, reason } = {}) {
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
  validateFindInvoice,
  validateListInvoices,
  validateCreateInvoice,
  validateCreateInvoices,
  validateUpdateInvoice,
  validateUpdateInvoices,
  validateArchiveInvoice,
  validateArchiveInvoices,
  validateRestoreInvoice,
  validateRestoreInvoices,
  validateDeleteInvoice,
  validateDeleteInvoices,
  validateChangeInvoiceStatus,
  pickFields,
  invoiceFields,
  SORTABLE,
};
