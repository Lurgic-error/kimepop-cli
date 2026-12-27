/* kimepop:generated — do not edit.
   Derived from milestone.spec.js. Re-run `kimepop generate` after changing it. */

const { ValidationError } = require("../../../../core/builders/errors");

const milestoneFields = ["title","amount"];
const REQUIRED_ON_CREATE = ["title"];
const SORTABLE = ["createdAt","lastModifiedAt","title","amount"];
const KNOWN_FIELD_NAMES = ["title","amount"];
const STATUSES = ["planned","done","archived"];

/**
 * Request validators (§13). These shape and coerce untrusted input; domain
 * invariants are re-checked by the entity, which is the authority (§13.1).
 *
 * Internal fields are excluded from milestoneFields and SORTABLE because
 * they are never part of a request, and sorting by a secret field is an ordering oracle.
 * inputOnly fields are excluded from both for a different reason: nothing persists them,
 * so after creation they are not a field at all — see validateCreateMilestone below for where
 * they *are* accepted.
 * SORTABLE itself is not exported for widening — it is exported read-only so a wrapper
 * can inspect it, but the real escape hatch is the second argument accepted by
 * validateListMilestones: a project that deliberately wants an internal field to be sortable
 * passes it as extraSortable, per call, from its own validators/index.js wrapper:
 *
 *   const { validateListMilestones } = generated;
 *   module.exports = {
 *     ...generated,
 *     validateListMilestones: (query) => validateListMilestones(query, { extraSortable: ["lockedAt"] }),
 *   };
 */

function pickFields(input = {}) {
  const picked = {
    title: typeof input.title === "string" ? input.title.trim() : input.title,
    amount: input.amount === undefined ? undefined : Number(input.amount),
  };
  // Unknown keys are dropped, not rejected — clients may send extras. Used
  // by validateUpdateMilestone and by validateCreateMilestone — this
  // module declares no inputOnly field, so create and update accept the
  // same field set.
  return Object.fromEntries(
    Object.entries(picked).filter(([, value]) => value !== undefined)
  );
}

function requireId(value, label = "milestoneId") {
  if (!value || typeof value !== "string") {
    throw new ValidationError(`${label} is required.`, [label]);
  }
  return value;
}

function validateFindMilestone({ milestoneId } = {}) {
  return { milestoneId: requireId(milestoneId) };
}

/**
 * §8.5 — page/limit normalised and capped here as well as in the repository.
 *
 * @param {object} [options]
 * @param {string[]} [options.extraSortable] - internal field names a project has
 *   deliberately decided to allow sorting on, in this call only (see the module
 *   comment above for the wrapper pattern). Unknown names are rejected.
 */
function validateListMilestones(query = {}, { extraSortable = [] } = {}) {
  const filter = {};
  if (query.title !== undefined) filter.title = String(query.title);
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

function validateCreateMilestone(input = {}) {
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

function validateCreateMilestones({ items } = {}) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new ValidationError("items must be a non-empty array.", ["items"]);
  }
  if (items.length > 100) {
    throw new ValidationError("At most 100 items per bulk request.", ["items"]);
  }
  return { items: items.map(validateCreateMilestone) };
}

function validateUpdateMilestone({ milestoneId, ...input } = {}) {
  const changes = pickFields(input);
  if (input.status !== undefined) {
    if (!STATUSES.includes(input.status)) {
      throw new ValidationError(
        `status must be one of: ${STATUSES.join(", ")}.`,
        ["status"]
      );
    }
    changes.status = input.status;
  }
  if (Object.keys(changes).length === 0) {
    throw new ValidationError("No updatable fields supplied.");
  }
  return { milestoneId: requireId(milestoneId), ...changes };
}

function validateUpdateMilestones({ items } = {}) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new ValidationError("items must be a non-empty array.", ["items"]);
  }
  return { items: items.map(validateUpdateMilestone) };
}

function validateArchiveMilestone({ milestoneId, reason } = {}) {
  // §6.5 — archiving is an audited action, so a reason is mandatory.
  if (!reason || typeof reason !== "string" || !reason.trim()) {
    throw new ValidationError("An archive reason is required.", ["reason"]);
  }
  return { milestoneId: requireId(milestoneId), reason: reason.trim() };
}

function validateArchiveMilestones({ ids, reason } = {}) {
  if (!Array.isArray(ids) || ids.length === 0) {
    throw new ValidationError("ids must be a non-empty array.", ["ids"]);
  }
  if (!reason || !String(reason).trim()) {
    throw new ValidationError("An archive reason is required.", ["reason"]);
  }
  return { ids: ids.map((id) => requireId(id, "id")), reason: String(reason).trim() };
}

function validateRestoreMilestone({ milestoneId } = {}) {
  return { milestoneId: requireId(milestoneId) };
}

function validateRestoreMilestones({ ids } = {}) {
  if (!Array.isArray(ids) || ids.length === 0) {
    throw new ValidationError("ids must be a non-empty array.", ["ids"]);
  }
  return { ids: ids.map((id) => requireId(id, "id")) };
}

/** §15.5 — hard delete is restricted; a reason is recorded for the audit log. */
function validateDeleteMilestone({ milestoneId, reason } = {}) {
  if (!reason || !String(reason).trim()) {
    throw new ValidationError(
      "A reason is required to permanently delete a record.",
      ["reason"]
    );
  }
  return { milestoneId: requireId(milestoneId), reason: String(reason).trim() };
}

function validateDeleteMilestones({ ids, reason } = {}) {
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
  validateFindMilestone,
  validateListMilestones,
  validateCreateMilestone,
  validateCreateMilestones,
  validateUpdateMilestone,
  validateUpdateMilestones,
  validateArchiveMilestone,
  validateArchiveMilestones,
  validateRestoreMilestone,
  validateRestoreMilestones,
  validateDeleteMilestone,
  validateDeleteMilestones,
  pickFields,
  milestoneFields,
  SORTABLE,
};
