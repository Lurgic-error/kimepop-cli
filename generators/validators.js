const { FIELD_TYPES } = require("../utils/spec");
const { usesClaims, reviewActions } = require("../utils/reviewProtection");
const { ruleFor, dateExpression } = require("./fieldRules");
const { routePathOf } = require("../utils/modulePaths");
const { actionRoutePath } = require("../templates/core/utils/actionRoutes");

/** Emits request validators derived from the spec (§13.2, §13.3). */

/** Coerces one value (`ref`) of a field's type; shared by scalars and array elements. */
function coerceValue(field, ref) {
  switch (field.type) {
    case "number":
    case "integer":
      // Keep supported numeric text while leaving invalid shapes intact for
      // the field rule. Number(false), Number([]) and Number("") all yield 0.
      return `typeof ${ref} === "string" && ${ref}.trim() ? Number(${ref}) : ${ref}`;
    case "boolean":
      return `${ref} === "true" ? true : ${ref} === "false" ? false : ${ref}`;
    case "date":
      return `${ref} == null ? ${ref} : ${dateExpression(ref)}`;
    case "string":
    case "text":
    case "email":
      return field.trim ? `typeof ${ref} === "string" ? ${ref}.trim() : ${ref}` : ref;
    // A ref carries the target's id, which is a string like any other — it is
    // trimmed here and refused, as a whole, by assertRefIds below.
    case "ref":
      return `typeof ${ref} === "string" ? ${ref}.trim() : ${ref}`;
    default:
      return ref;
  }
}

function coercion(field) {
  const v = `input.${field.name}`;
  switch (field.type) {
    case "number":
    case "integer":
    case "boolean":
    case "date":
      // Element by element for an array: Number([1]) is 1 and Number([1, 2])
      // is NaN. A value that is not an array is left as sent, for the
      // entity's own rule to refuse.
      return field.array
        ? `${v} === undefined ? undefined : Array.isArray(${v}) ? ${v}.map((value) => ${coerceValue(field, "value")}) : ${v}`
        : `${v} === undefined ? undefined : ${coerceValue(field, v)}`;
    case "ref":
      return field.array
        ? `Array.isArray(${v}) ? ${v}.map((id) => (typeof id === "string" ? id.trim() : id)) : ${v}`
        : coerceValue(field, v);
    case "string":
    case "text":
    case "email":
      // `field.trim` (utils/spec.js — defaulted true, `trim: false` opts
      // out) is the same flag §7's schema-level `trim: true` reads. It must
      // gate the request-layer coercion too: trimming here and not at the
      // schema (or the reverse) still silently rewrites the value, and for
      // a field where whitespace is meaningful — a password — that rewrite
      // is the whole bug. A field that wants schema-level trimming wants
      // request-level trimming for the same reason, so one flag controls
      // both rather than the schema and the validator each deciding this
      // for themselves (CLAUDE.md — one derivation, one place).
      if (!field.trim) return v;
      return field.array
        ? `Array.isArray(${v}) ? ${v}.map((s) => typeof s === "string" ? s.trim() : s) : ${v}`
        : coerceValue(field, v);
    default:
      return v;
  }
}

/**
 * Action input coercion. A query string carries one `?tags=a` as a plain
 * string, so an array field takes a single value as a one-element list before
 * each element is coerced; a scalar field refuses an array (see
 * pick<Key>Input), so `?sale=a&sale=b` is a 400 rather than a 500.
 */
function actionCoercion(field) {
  if (!field.array) return coercion(field);
  const v = `input.${field.name}`;
  return `${v} === undefined ? undefined : [].concat(${v}).map((value) => ${coerceValue(field, "value")})`;
}

function generateValidators(spec) {
  const {
    naming,
    settableFields,
    updatableFields,
    persistedFields,
    queryableFields,
    sortableFields,
    inputOnlyFields: specInputOnlyFields,
    actions,
    statuses,
    managedStatuses,
    bulk,
  } = spec;
  const customActions = spec.customActions || [];
  const statusOwners = spec.statusOwners || {};
  const hasStatusOwners = Object.keys(statusOwners).length > 0;
  const S = naming.singular;
  const P = naming.plural;
  const idField = naming.idField;
  const routePath = routePathOf(spec);

  // Whether create and update accept a different field set. When there is
  // no inputOnly field, createFields and updateFields below are the same
  // fields (settableFields === updatableFields — see utils/spec.js), which
  // made pickCreateFields a byte-identical copy of pickFields in every
  // module without one: dead code shipped, with three paragraphs of
  // commentary, into every generated project. Emitted only when it would
  // actually differ.
  //
  // This used to be gated on "has an inputOnly field" alone, but a field
  // marked `updatable: false` also makes createFields (settableFields) and
  // updateFields (updatableFields) diverge — create must still accept it,
  // update must not — so the picker split is needed even with no inputOnly
  // field at all (see the invoice example in generators/validators tests).

  // §13 — a field the server owns must not be settable through a request.
  // createFields also includes `inputOnly` fields: they are not internal,
  // and they are settable — just only at creation. updateFields excludes
  // them: nothing persists an inputOnly field, so update, sort, filter and
  // the exported field list must all treat it as if it did not exist,
  // exactly like an internal field. Both lists are derived once in
  // utils/spec.js#normalizeSpec so every generator agrees.
  const createFields = settableFields;
  const updateFields = updatableFields;

  const separateCreatePicker = createFields.length !== updateFields.length;

  // Preserve the ordinary decimal text contract without turning null,
  // booleans or arrays into valid counts before the entity sees them.
  const counts = new Set(spec.calculations?.filter(c => c.op === "countShare").flatMap(c => c.args));
  const requestValue = f => counts.has(f.name) ? "countOperand(input." + f.name + ")" : coercion(f);
  const normalizeCounts = counts.size ? `
function countOperand(value) {
  if (typeof value === "string" && /^[+-]?([0-9]+([.][0-9]*)?|[.][0-9]+)([eE][+-]?[0-9]+)?$/.test(value.trim()))
    return Number(value);
  return value;
}
` : "";
  const pickCreate = createFields
    .map((f) => `    ${f.name}: ${requestValue(f)},`)
    .join("\n");
  const pickUpdate = updateFields
    .map((f) => `    ${f.name}: ${requestValue(f)},`)
    .join("\n");

  const defaults = createFields.filter(f=>f.dynamicDefault || f.default!==undefined && !f.inputOnly);
  const initDefaults = (defaults.some(f=>["now","today"].includes(f.dynamicDefault)) ? "  const at = new Date().toISOString();\n" : "") +
    defaults.map(f=>{
      const value = f.dynamicDefault ? {uuid:'require("node:crypto").randomUUID()',today:"at.slice(0,10)",now:"at"}[f.dynamicDefault] : JSON.stringify(f.default);
      return `  if (data.${f.name} === undefined) data.${f.name} = ${value};\n`;
    }).join("");
  const requiredOnCreate = createFields.filter((f) => f.required).map((f) => f.name);

  // Filtering and sorting read queryableFields, not updateFields: a parent
  // reference or an `updatable: false` field cannot be changed by PATCH but
  // is still a field clients list by (utils/spec.js#normalizeSpec).
  const filterable = queryableFields.filter((f) => f.filterable);
  const filterLines = filterable
    .map(
      (f) =>
        `  if (query.${f.name} !== undefined) filter.${f.name} = String(query.${f.name});`
    )
    .join("\n");

  // §13 — exclude internal (and inputOnly) fields: they are never part of an
  // update, never settable after creation, and never sortable by default.
  // Sorting by a secret is an ordering oracle and must not be exposed. The
  // real escape hatch is the `extraSortable` option accepted by the
  // generated validateList<Plural> below — SORTABLE itself is a module-local
  // const that a wrapper cannot reach, so widening it directly is not
  // possible.
  const sortable = sortableFields;

  // KNOWN_FIELD_NAMES bounds the extraSortable escape hatch to fields that
  // are actually persisted: internal fields are included (lastLoginAt,
  // lockedUntil, even a sensitively-named one such as passwordHash) so a
  // project can deliberately opt one into sorting per call — whether that is
  // ever a good idea is the project's call, not this generator's, since a
  // field's *name* is not a security boundary, only the `internal` flag is.
  // `inputOnly` fields are excluded even here: there is no document field to
  // widen sorting into, so allowing one through the hatch would not be a
  // policy choice, it would just be wrong. persistedFields is exactly
  // "every field minus inputOnly ones" (utils/spec.js#normalizeSpec), so
  // this reads that shared list instead of re-deriving the same filter.
  const knownFieldNames = persistedFields.filter(f => !f.classification && !f.visibleWhen && !["secret","encrypted"].includes(f.type)).map((f) => f.name);

  // `inputOnly` fields never reach the entity (generators/useCases.js strips
  // them before the entity is constructed), so fieldRules — which only ever
  // validates what the entity actually carries — never checks them. The
  // create validator is therefore the only place their required/minLength/
  // maxLength/type/enum rules can be enforced, and it reuses fieldRules.js's
  // own rule generator (aimed at `data.<field>` instead of `props.<field>`)
  // so the two can never say something different about the same field
  // (CLAUDE.md — one derivation, one place).
  //
  // `required` is passed through unchanged rather than forced off. Forcing
  // it off silently disabled ruleFor's own required check — the one that
  // treats `null` and (for an array field) "not an array"/"empty array" as
  // missing. REQUIRED_ON_CREATE below only ever tests `undefined` and `""`,
  // so `{ password: null }` walked straight past it; ruleFor's own check is
  // what actually catches that (and an empty or non-array value for a
  // required array field) before the shape checks below it ever run.
  const inputOnlyChecks = specInputOnlyFields
    .map((f) => ruleFor(f, naming.singular, "data", 0, spec.corePath))
    .filter(Boolean)
    .join("\n\n");

  // §13 — fields the generic PATCH must never touch: server-owned via
  // `updatable: false` (which also covers the `parent: true` field — see
  // utils/spec.js#normalizeField). Kept separate from KNOWN_FIELD_NAMES,
  // which is about sorting, not writability.
  const nonUpdatable = settableFields.filter((f) => !f.updatable).map((f) => f.name);

  // §13 — reference fields carry the target's id and nothing else. Checking
  // the shape here keeps a number, an object or a query operator out of the
  // reference lookups (design §2) entirely.
  const refFields = settableFields
    .filter((f) => f.type === "ref")
    .map((f) => ({ name: f.name, array: Boolean(f.array) }));

  const serverFields = persistedFields.filter(f => f.type === "sequence" || f.computed).map(f => f.name);
  const grants = createFields.filter(f => f.classification).map(f => [f.name, f.writePermission]);
  const permissions = grants.length
    ? `  require("${spec.corePath || '../../../core'}/db/fieldPersistence").checkRequestFields(input, ${JSON.stringify(Object.fromEntries(grants))});\n`
    : "";
  const ownership = spec.recordScope || spec.contextPolicy
    ? `  require("${spec.corePath || '../../../core'}/db/recordScope").checkInput(input);\n`
    : "";
  const guard = ownership + permissions + (serverFields.length ? `  for (const key of ${JSON.stringify(serverFields)}) {
    if (input[key] !== undefined) throw new ValidationError(key + " is generated.", [key]);
  }\n` : "");
  const out = [];

  out.push(`const { ValidationError, BusinessRuleError } = require("${spec.corePath || '../../../core'}/builders/errors");

const ${naming.camelSingular}Fields = ${JSON.stringify(updateFields.map((f) => f.name))};
const REQUIRED_ON_CREATE = ${JSON.stringify(requiredOnCreate)};
const SORTABLE = ${JSON.stringify(sortable)};
const KNOWN_FIELD_NAMES = ${JSON.stringify(knownFieldNames)};
const NON_UPDATABLE = ${JSON.stringify(nonUpdatable)};${normalizeCounts}
${statuses ? `const STATUSES = ${JSON.stringify(statuses)};\n` : ""}${statuses ? `const MANAGED_STATUSES = ${JSON.stringify(managedStatuses)};\n` : ""}${hasStatusOwners ? `const STATUS_OWNERS = ${JSON.stringify(statusOwners)};\n` : ""}
/**
 * Request validators (§13). These shape and coerce untrusted input; domain
 * invariants are re-checked by the entity, which is the authority (§13.1).
 *
 * Internal fields are excluded from ${naming.camelSingular}Fields and SORTABLE because
 * they are never part of a request, and sorting by a secret field is an ordering oracle.
 * inputOnly fields are excluded from both for a different reason: nothing persists them,
 * so after creation they are not a field at all — see validateCreate${S} below for where
 * they *are* accepted.
 * SORTABLE itself is not exported for widening — it is exported read-only so a wrapper
 * can inspect it, but the real escape hatch is the second argument accepted by
 * validateList${P}: a project that deliberately wants an internal field to be sortable
 * passes it as extraSortable, per call, from its own validators/index.js wrapper:
 *
 *   const { validateList${P} } = generated;
 *   module.exports = {
 *     ...generated,
 *     validateList${P}: (query) => validateList${P}(query, { extraSortable: ["lockedAt"] }),
 *   };
 */

function pickFields(input = {}) {
  const picked = {
${pickUpdate || "    // no domain fields declared"}
  };
  // Unknown keys are dropped, not rejected — clients may send extras. Used
  // by validateUpdate${S}${separateCreatePicker ? `: it excludes inputOnly and updatable:false
  // fields, which is deliberate (see validateCreate${S}'s pickCreateFields below)` : ` and by validateCreate${S} — this
  // module declares no inputOnly field and no updatable:false field, so
  // create and update accept the same field set`}.
  return Object.fromEntries(
    Object.entries(picked).filter(([, value]) => value !== undefined)
  );
}
${separateCreatePicker ? `
/**
 * Create-only variant of pickFields: also accepts inputOnly and
 * updatable:false fields. Nothing persists an inputOnly field (it is
 * dropped by pickFields/validateUpdate${S} like any other unknown key); an
 * updatable:false field *is* persisted, but only here, at creation — the
 * generic PATCH refuses it (see validateUpdate${S} below and NON_UPDATABLE
 * above). Both are validated here — see validateCreate${S}.
 */
function pickCreateFields(input = {}) {
  const picked = {
${pickCreate || "    // no domain fields declared"}
  };
  return Object.fromEntries(
    Object.entries(picked).filter(([, value]) => value !== undefined)
  );
}
` : ""}
function requireId(value, label = ${JSON.stringify(idField)}) {
  if (!value || typeof value !== "string") {
    throw new ValidationError(\`\${label} is required.\`, [label]);
  }
  return value;
}${
    refFields.length
      ? `

const REF_FIELDS = ${JSON.stringify(refFields)};

/**
 * §13 — a reference is the target's id: a string, or a list of them. An
 * empty value clears the reference (the caller's right); anything else that
 * is not an id is refused here, before it can reach the reference checks in
 * _generated/references.js as something other than an id.
 */
function assertRefIds(data = {}) {
  for (const { name, array } of REF_FIELDS) {
    const value = data[name];
    if (value === undefined || value === null || value === "") continue;
    const ids = array ? value : [value];
    if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string")) {
      throw new ValidationError(\`\${name} must be a string id.\`, [name]);
    }
  }
}`
      : ""
  }`);

  if (actions.includes("find")) {
    out.push(`
function validateFind${S}({ ${idField} } = {}) {
  return { ${idField}: requireId(${idField}) };
}`);
  }

  if (actions.includes("list")) {
    out.push(`
/**
 * §8.5 — page/limit normalised and capped here as well as in the repository.
 *
 * @param {object} [options]
 * @param {string[]} [options.extraSortable] - internal field names a project has
 *   deliberately decided to allow sorting on, in this call only (see the module
 *   comment above for the wrapper pattern). Unknown names are rejected.
 */
function validateList${P}(query = {}, { extraSortable = [] } = {}) {
  const filter = {};
${filterLines || "  // no filterable fields declared"}
${statuses ? `  if (query.status !== undefined) {
    if (!STATUSES.includes(query.status)) {
      throw new ValidationError(
        \`status must be one of: \${STATUSES.join(", ")}.\`,
        ["status"]
      );
    }
    filter.status = query.status;
  }` : ""}

  const unknownExtraSortable = extraSortable.filter(
    (name) => !KNOWN_FIELD_NAMES.includes(name)
  );
  if (unknownExtraSortable.length) {
    throw new ValidationError(
      \`extraSortable contains unknown field(s): \${unknownExtraSortable.join(", ")}.\`,
      ["extraSortable"]
    );
  }
  const allowedSort = extraSortable.length ? [...SORTABLE, ...extraSortable] : SORTABLE;

  const sort = typeof query.sort === "string" ? query.sort : "-createdAt";
  for (const token of sort.split(/[\\s,]+/).filter(Boolean)) {
    const key = token.replace(/^-/, "");
    if (!allowedSort.includes(key)) {
      throw new ValidationError(\`Cannot sort by "\${key}".\`, ["sort"]);
    }
  }

  return {
    filter,
    page: Math.max(1, Number(query.page) || 1),
    limit: Math.min(100, Math.max(1, Number(query.limit) || 25)),
    sort,
    includeArchived: query.includeArchived === "true" || query.includeArchived === true,
  };
}`);
  }

  if (actions.includes("create")) {
    out.push(`
function validateCreate${S}(input = {}) {
${guard}  const data = ${separateCreatePicker ? "pickCreateFields" : "pickFields"}(input);
${initDefaults}  const missing = REQUIRED_ON_CREATE.filter(
    (name) => data[name] === undefined || data[name] === ""
  );
  if (missing.length) {
    throw new ValidationError(
      \`Missing required field(s): \${missing.join(", ")}.\`,
      missing
    );
  }
${refFields.length ? "  assertRefIds(data);\n" : ""}${inputOnlyChecks ? `${inputOnlyChecks}\n` : ""}  return data;
}`);
    if (bulk) {
      out.push(`
function validateCreate${P}({ items } = {}) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new ValidationError("items must be a non-empty array.", ["items"]);
  }
  if (items.length > 100) {
    throw new ValidationError("At most 100 items per bulk request.", ["items"]);
  }
  return { items: items.map(validateCreate${S}) };
}`);
    }
  }

  if (actions.includes("update")) {
    const statusMessage = actions.includes("changeStatus")
      ? `status cannot be changed here; use PATCH /${routePath}/:${idField}/status.`
      : "status cannot be changed here; it is set by the module's use cases.";
    out.push(`
function validateUpdate${S}({ ${idField}, ...input } = {}) {
  requireId(${idField});
  // The generic PATCH is for plain edits. Status moves go through
  // /status (or a use case) so transitions and managed statuses hold, and
  // non-updatable fields stay as created — see the module spec.
${guard}  const locked = NON_UPDATABLE.find((name) => input[name] !== undefined);
  if (locked) {
    throw new ValidationError(\`\${locked} cannot be changed after creation.\`, [locked]);
  }
${statuses ? `  if (input.status !== undefined) {
    throw new ValidationError(${JSON.stringify(statusMessage)}, ["status"]);
  }
` : ""}  const changes = pickFields(input);
  if (Object.keys(changes).length === 0) {
    throw new ValidationError("No updatable fields supplied.");
  }
${refFields.length ? "  assertRefIds(changes);\n" : ""}  return { ${idField}: requireId(${idField}), ...changes };
}`);
    if (bulk) {
      out.push(`
function validateUpdate${P}({ items } = {}) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new ValidationError("items must be a non-empty array.", ["items"]);
  }
  return { items: items.map(validateUpdate${S}) };
}`);
    }
  }

  if (actions.includes("changeStatus")) {
    const claims = usesClaims(spec.workflowPolicy);
    const parameters = claims ? "request" : `{ ${idField}, status, reason }`;
    const routing = claims ? `  const { ${idField}, status: requested, reason, version: claimVersion, reviewTask } = request;
  if (Object.hasOwn(request, "reviewTask")) {
    if (!reviewTask || typeof reviewTask !== "object" || Array.isArray(reviewTask) ||
        Object.keys(reviewTask).length !== 2 ||
        ![${reviewActions(spec.workflowPolicy).map(a => JSON.stringify(a)).join(", ")}].includes(reviewTask.action) ||
        !${JSON.stringify(spec.workflowPolicy.guards.filter(g => g.claimMinutes).map(g => g.to))}.includes(reviewTask.to) ||
        Object.keys(request).some(k => !["${idField}", "reviewTask", "version", "reason"].includes(k)) ||
        !Number.isSafeInteger(claimVersion) || claimVersion < 1)
      throw new ValidationError("Choose a valid review task, omit status and include the record version.", ["reviewTask"]);
    if (typeof reason !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_./-]{2,79}$/.test(reason.trim()))
      throw new ValidationError("Enter a case reference of 3 to 80 characters.", ["reason"]);
  }
  const status = reviewTask?.to ?? requested;
` : "";
    out.push(`
function validateChange${S}Status(${parameters} = {}) {
${routing}  if (typeof status !== "string" || !STATUSES.includes(status)) {
    throw new ValidationError(\`status must be one of: \${STATUSES.join(", ")}.\`, ["status"]);
  }
${hasStatusOwners ? `  if (STATUS_OWNERS[status]) {
    throw new BusinessRuleError(\`\${status} is set by the \${STATUS_OWNERS[status]} action, not directly.\`, ["status"]);
  }
` : ""}  if (MANAGED_STATUSES.includes(status)) {
    throw new BusinessRuleError(\`\${status} is set by a business action, not directly.\`, ["status"]);
  }
${actions.includes("archive") ? `  if (status === "archived") {
    throw new BusinessRuleError("archived is set by PATCH /${routePath}/:${idField}/archive, not directly.", ["status"]);
  }
` : ""}  const trimmed = typeof reason === "string" ? reason.trim() : "";
  return { ${idField}: requireId(${idField}), ${claims ? "status: requested, reviewTask, claimVersion" : "status"}, reason: trimmed || null };
}`);
  }

  if (actions.includes("archive")) {
    const removal = spec.softDelete ? `input = {}) {
  const { ${idField}, reason } = input;
  if (Object.hasOwn(input, "trashReason")) {
    const id = requireId(${idField});
    return { ${idField}: id, reason: require("${spec.corePath || '../../../core'}/utils/removal").intent(input, ${JSON.stringify(idField)}, id) };
  }` : `{ ${idField}, reason } = {}) {`;
    out.push(`
function validateArchive${S}(${removal}
  // §6.5 — archiving is an audited action, so a reason is mandatory.
  if (!reason || typeof reason !== "string" || !reason.trim()) {
    throw new ValidationError("An archive reason is required.", ["reason"]);
  }
  return { ${idField}: requireId(${idField}), reason: reason.trim() };
}`);
    if (bulk) {
      out.push(`
function validateArchive${P}({ ids, reason } = {}) {
  if (!Array.isArray(ids) || ids.length === 0) {
    throw new ValidationError("ids must be a non-empty array.", ["ids"]);
  }
  if (!reason || !String(reason).trim()) {
    throw new ValidationError("An archive reason is required.", ["reason"]);
  }
  return { ids: ids.map((id) => requireId(id, "id")), reason: String(reason).trim() };
}`);
    }
  }

  if (actions.includes("restore")) {
    out.push(`
function validateRestore${S}({ ${idField} } = {}) {
  return { ${idField}: requireId(${idField}) };
}`);
    if (bulk) {
      out.push(`
function validateRestore${P}({ ids } = {}) {
  if (!Array.isArray(ids) || ids.length === 0) {
    throw new ValidationError("ids must be a non-empty array.", ["ids"]);
  }
  return { ids: ids.map((id) => requireId(id, "id")) };
}`);
    }
  }

  if (actions.includes("delete")) {
    out.push(`
/** §15.5 — hard delete is restricted; a reason is recorded for the audit log. */
function validateDelete${S}({ ${idField}, reason } = {}) {
  if (!reason || !String(reason).trim()) {
    throw new ValidationError(
      "A reason is required to permanently delete a record.",
      ["reason"]
    );
  }
  return { ${idField}: requireId(${idField}), reason: String(reason).trim() };
}`);
    if (bulk) {
      out.push(`
function validateDelete${P}({ ids, reason } = {}) {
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
}`);
    }
  }

  // Custom actions (design §2): one validator per action, shaped for its
  // target. Input fields reuse the same coercion and ruleFor checks as the
  // module's own fields (one derivation, one place); unknown keys are
  // dropped. inputOnly/internal carry no meaning on action input.
  for (const action of customActions) {
    const K = action.key.charAt(0).toUpperCase() + action.key.slice(1);
    const picks = action.input.map((f) => `    ${f.name}: ${actionCoercion(f)},`).join("\n");
    const scalars = action.input.filter((f) => !f.array).map((f) => f.name);
    const required = action.input.filter((f) => f.required).map((f) => f.name);
    const checks = action.input
      .map((f) => ruleFor({ ...f, inputOnly: false, internal: false }, naming.singular, "input", 0, spec.corePath))
      .filter(Boolean)
      .join("\n\n");
    const record = action.target === "record";
    const source = action.target === "query" ? "query" : "body";
    out.push(`
function pick${K}Input(input = {}) {
${action.builtin === "records" ? `  if (Object.keys(input).some(key => !${JSON.stringify(scalars)}.includes(key) || typeof input[key] !== "string")) {
    throw new ValidationError("Use each declared query parameter exactly once.");
  }
` : ""}${scalars.length ? `  const listed = ${JSON.stringify(scalars)}.find((name) => Array.isArray(input[name]));
  if (listed) {
    throw new ValidationError(\`\${listed} must be a single value.\`, [listed]);
  }
` : ""}  const picked = {
${picks || "    // no input declared"}
  };
  return Object.fromEntries(
    Object.entries(picked).filter(([, value]) => value !== undefined)
  );
}

/** ${action.name} (${action.target}) — ${action.method.toUpperCase()} ${actionRoutePath(action, `:${idField}`)} */
function validate${K}(${record ? `{ ${idField}, ...${source} } = {}` : `${source} = {}`}) {
${record ? `  requireId(${idField});
` : ""}  const input = pick${K}Input(${source});
${required.length ? `  const missing = ${JSON.stringify(required)}.filter(
    (name) => input[name] === undefined || input[name] === ""
  );
  if (missing.length) {
    throw new ValidationError(
      \`Missing required field(s): \${missing.join(", ")}.\`,
      missing
    );
  }
` : ""}${checks ? `${checks}\n` : ""}  return { ${record ? `${idField}, ` : ""}input };
}`);
  }

  const exported = [];
  const add = (name) => exported.push(name);
  if (actions.includes("find")) add(`validateFind${S}`);
  if (actions.includes("list")) add(`validateList${P}`);
  for (const [action, Verb] of [
    ["create", "Create"],
    ["update", "Update"],
    ["archive", "Archive"],
    ["restore", "Restore"],
    ["delete", "Delete"],
  ]) {
    if (!actions.includes(action)) continue;
    add(`validate${Verb}${S}`);
    if (bulk) add(`validate${Verb}${P}`);
  }
  if (actions.includes("changeStatus")) add(`validateChange${S}Status`);
  for (const action of customActions) {
    add(`validate${action.key.charAt(0).toUpperCase()}${action.key.slice(1)}`);
  }

  out.push(`
module.exports = {
${exported.map((n) => `  ${n},`).join("\n")}
  pickFields,
${separateCreatePicker ? "  pickCreateFields,\n" : ""}  ${naming.camelSingular}Fields,
  SORTABLE,
};
`);

  return out.join("\n");
}

module.exports = { generateValidators };
