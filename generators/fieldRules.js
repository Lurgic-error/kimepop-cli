/** Emits the entity-level field validation derived from the spec (§6.3). */

/**
 * @param {object} field - a normalised spec field.
 * @param {string} singular - the entity's singular name (unused directly
 *   here, kept for call-site symmetry with other per-field generators).
 * @param {string} [varName="props"] - the object the generated check reads
 *   from. fieldRules.js itself always uses the default: the entity's own
 *   props. generators/validators.js reuses this same function, unmodified,
 *   to validate `inputOnly` fields against `data` instead — those fields
 *   never reach the entity (see generators/useCases.js), so fieldRules
 *   never runs on them and the create validator is the only place their
 *   shape can be checked. Sharing this function is what keeps the two from
 *   ever describing the same field differently (CLAUDE.md — one
 *   derivation, one place).
 */
const advanced = require("../utils/advancedFields");

// Both the request picker and the entity have to check the original day.
// JavaScript otherwise turns e.g. 2025-02-29 into March 1 before validation.
// Emit a standalone expression so older cores and nested rules work too.
function fieldDate(value) {
  if (Object.prototype.toString.call(value) === "[object Date]") return value;
  if (typeof value !== "string" ||
      !/^\d{4}-\d\d-\d\d(?:T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d))?$/.test(value))
    return new Date(NaN);
  const day = value.slice(0, 10);
  const date = new Date(day);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== day) return new Date(NaN);
  return new Date(value);
}
const dateExpression = (ref) => `(${fieldDate})(${ref})`;

function ruleFor(field, singular, varName = "props", depth = 0, corePath = "../../../core") {
  const lines = [];
  const v = `${varName}.${field.name}`;
  const label = JSON.stringify(field.name);
  const msg = (text) => JSON.stringify(`${field.name} ${text}`);

  const requiredCheck = field.array
    ? `!Array.isArray(${v}) || ${v}.length === 0`
    : `${v} === undefined || ${v} === null || ${v} === ""`;

  if (field.required) {
    lines.push(`  if (${requiredCheck}) {
    throw new ValidationError(${msg(`is required.`)}, [${label}]);
  }`);
  }

  const guard = field.required ? "" : `${v} !== undefined && ${v} !== null && `;
  const each = field.array ? `${v}` : `[${v}]`;

  // Check the array shape before Mongoose can cast a scalar, even for JSON.
  // References have their own shape and ID validation below.
  if (field.array && !field.required && field.type !== "ref") {
    lines.push(`  if (${guard}!Array.isArray(${v})) {
    throw new ValidationError(${msg(`must be a list.`)}, [${label}]);
  }`);
  }

  switch (field.type) {
    case "string":
    case "text":
    case "email":
      lines.push(`  if (${guard}${each}.some((value) => typeof value !== "string")) {
    throw new ValidationError(${msg(`must be a string.`)}, [${label}]);
  }`);
      if (field.type === "email") {
        lines.push(`  if (${guard}${each}.some((value) => !/^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$/.test(value))) {
    throw new ValidationError(${msg(`must be a valid email address.`)}, [${label}]);
  }`);
      }
      if (field.minLength !== undefined) {
        lines.push(`  if (${guard}${each}.some((value) => Array.from(value.trim()).length < ${field.minLength})) {
    throw new ValidationError(${msg(`must be at least ${field.minLength} characters.`)}, [${label}]);
  }`);
      }
      if (field.maxLength !== undefined) {
        lines.push(`  if (${guard}${each}.some((value) => Array.from(value).length > ${field.maxLength})) {
    throw new ValidationError(${msg(`must be at most ${field.maxLength} characters.`)}, [${label}]);
  }`);
      }
      if (field.pattern) {
        const matcher=field.pattern instanceof RegExp ? field.pattern.toString() : `new RegExp(${JSON.stringify(field.pattern)})`;
        lines.push(`  if (${guard}${each}.some((value) => !${matcher}.test(value))) {
    throw new ValidationError(${msg(`is not in the expected format.`)}, [${label}]);
  }`);
      }
      break;

    case "number":
    case "integer":
      lines.push(`  if (${guard}${each}.some((value) => !Number.isFinite(value))) {
    throw new ValidationError(${msg(`must be a number.`)}, [${label}]);
  }`);
      if (field.type === "integer") {
        lines.push(`  if (${guard}${each}.some((value) => !Number.isSafeInteger(value))) {
    throw new ValidationError(${msg(`must be a whole number.`)}, [${label}]);
  }`);
      }
      if (field.min !== undefined) {
        lines.push(`  if (${guard}${each}.some((value) => value < ${field.min})) {
    throw new ValidationError(${msg(`must be ${field.min} or more.`)}, [${label}]);
  }`);
      }
      if (field.max !== undefined) {
        lines.push(`  if (${guard}${each}.some((value) => value > ${field.max})) {
    throw new ValidationError(${msg(`must be ${field.max} or less.`)}, [${label}]);
  }`);
      }
      break;

    case "boolean":
      lines.push(`  if (${guard}${each}.some((value) => typeof value !== "boolean")) {
    throw new ValidationError(${msg(`must be true or false.`)}, [${label}]);
  }`);
      break;

    case "date":
      lines.push(`  if (${guard}${each}.some((value) => Number.isNaN(${dateExpression("value")}.getTime()))) {
    throw new ValidationError(${msg(`must be a valid date.`)}, [${label}]);
  }`);
      break;

    case "enum":
      lines.push(`  if (${guard}${each}.some((value) => !${JSON.stringify(field.values)}.includes(value))) {
    throw new ValidationError(
      ${msg(`must be one of: ${field.values.join(", ")}.`)},
      [${label}]
    );
  }`);
      break;

    // design §2 — a ref holds another module's id: a string, or a list of
    // them. Without this the only check a ref ever got was `required`, so a
    // custom action's ref input, and a hook writing `changes.client = 123`,
    // reached `_generated/references.js` unchecked — where a non-string read
    // as "the reference was cleared" rather than as the mistake it is.
    case "ref": {
      const shape = field.array
        ? `!Array.isArray(${v}) || ${v}.some((value) => typeof value !== "string" || value === "")`
        : `typeof ${v} !== "string" || ${v} === ""`;
      lines.push(`  if (${guard}(${shape})) {
    throw new ValidationError(${msg(`must be a string id.`)}, [${label}]);
  }`);
      break;
    }

    case "object": {
      const child = `nested${depth}`;
      const allowed = JSON.stringify(field.children.map(c => c.name));
      const rules = field.children.map(c => ruleFor(c, singular, child, depth + 1, corePath)).join("\n");
      lines.push(`  if (${v} != null) {
    for (const ${child} of ${each}) {
      if (!${child} || typeof ${child} !== "object" || Array.isArray(${child}) ||
          Object.keys(${child}).some(key => !${allowed}.includes(key))) {
        throw new ValidationError(${msg("must contain only declared properties.")}, [${label}]);
      }
${rules}
    }
  }`);
      break;
    }
    case "json":
    case "actor":
    case "attachment": {
      const invalid = ['!value || typeof value !== "object" || Array.isArray(value)'];
      if (field.type === "actor")
        invalid.push('typeof value.userId !== "string" || !value.userId.trim()');
      if (field.type === "attachment") {
        invalid.push('["attachmentId", "originalName", "storedName", "mimeType", "url"].some(key => typeof value[key] !== "string" || !value[key])');
        invalid.push('!Number.isInteger(value.size) || value.size < 0');
      }
      lines.push(`  if (${guard}${each}.some((value) => ${invalid.join(" ||\n      ")})) {
    throw new ValidationError(${msg("must be a valid " + field.type + " object.")}, [${label}]);
  }`);
      break;
    }
    case "objectId":
      // Hydrated records may already contain BSON IDs. Random arrays or
      // objects must never become identifiers through String(value).
      lines.push(`  if (${guard}${each}.some((value) => {
    const bson = value?._bsontype === "ObjectId" || value?._bsontype === "ObjectID";
    const id = bson && typeof value.toHexString === "function" ? value.toHexString() : value;
    return typeof id !== "string" || !/^[0-9a-fA-F]{24}$/.test(id);
  })) {
    throw new ValidationError(${msg(`must be a valid identifier.`)}, [${label}]);
  }`);
      break;

    default:
      if (Object.hasOwn(advanced.types, field.type)) {
        const definition = JSON.stringify(advanced.descriptor(field));
        lines.push(`  if (${guard}${each}.some(value => !require("${corePath}/utils/fieldValues").valid(${definition}, value))) {
    throw new ValidationError(${msg("is not a valid " + field.type + ".")}, [${label}]);
  }`);
      }
      break;
  }

  return lines.join("\n\n");
}

function generateFieldRules(spec) {
  const { naming, persistedFields } = spec;
  // `inputOnly` fields never reach the entity (generators/useCases.js strips
  // them before construction), so a field rule here — which only ever runs
  // on what the entity actually carries — would be dead code at best and
  // misleading at worst. Their shape is validated where they are actually
  // used instead: the create request validator (generators/validators.js),
  // which reuses `ruleFor` unmodified.
  const fields = persistedFields;

  const compute = spec.calculations?.length
    ? `  require("${spec.corePath || "../../../core"}/utils/formulas").calculate(props, ${JSON.stringify(spec.calculations)}, ValidationError);\n`
    : "";
  const render = fields => fields
        .map((f) => `  /* ---------- ${f.name} ---------- */\n${ruleFor(f.classification || advanced.protectedTypes.includes(f.type) || f.type === "sequence" ? { ...f, required: false } : f, naming.singular, "props", 0, spec.corePath)}`)
        .filter(Boolean)
        .join("\n\n");
  const body = fields.length
    ? [render(fields.filter(f=>!f.computed)), compute, render(fields.filter(f=>f.computed))].filter(Boolean).join("\n\n")
    : "  // No domain fields declared yet — add them to the spec.";

  return `const { ValidationError } = require("${spec.corePath || '../../../core'}/builders/errors");

/**
 * Field-level invariants for ${naming.singular}, derived from the spec.
 *
 * Cross-field rules and business invariants that cannot be expressed as a
 * field constraint belong in the authored \`validate\` hook in
 * entities/${naming.camelSingular}.js — not here.
 */
function ${naming.camelSingular}FieldRules(props) {
${body}
}

module.exports = { ${naming.camelSingular}FieldRules };
`;
}

module.exports = { generateFieldRules, ruleFor, dateExpression, fieldDate };
