const { normalizeEntityName } = require("../templates/core/utils/inflection");

/**
 * The module spec is the single source of truth for a domain (CLAUDE.md §25).
 *
 * One spec file drives the mongoose schema, the entity's field rules, the
 * request validators, the OpenAPI document, the event constants, the
 * permission set, the README route table and the derived tests. Change the
 * spec, re-run `kimepop generate`, and all eight stay in step.
 */

const advanced = require("./advancedFields");
const { conditionKinds, checkConditions } = require("../gui/web/field-options.mjs");
const FIELD_TYPES = Object.freeze({
  ...advanced.types,
  string: { mongoose: "String", openapi: { type: "string" }, js: "string" },
  text: { mongoose: "String", openapi: { type: "string" }, js: "string" },
  email: {
    mongoose: "String",
    openapi: { type: "string", format: "email" },
    js: "string",
  },
  number: { mongoose: "Number", openapi: { type: "number" }, js: "number" },
  integer: {
    mongoose: "Number",
    openapi: { type: "integer" },
    js: "number",
  },
  boolean: { mongoose: "Boolean", openapi: { type: "boolean" }, js: "boolean" },
  date: {
    mongoose: "Date",
    openapi: { type: "string", format: "date-time" },
    js: "date",
  },
  enum: { mongoose: "String", openapi: { type: "string" }, js: "enum" },
  objectId: {
    mongoose: "Schema.Types.ObjectId",
    openapi: { type: "string" },
    js: "string",
  },
  object: { mongoose: "Schema", openapi: { type: "object" }, js: "object" },
  json: {
    mongoose: "Schema.Types.Mixed",
    openapi: { type: "object" },
    js: "object",
  },
  attachment: {
    mongoose: "attachmentSchema",
    openapi: { $ref: "#/components/schemas/Attachment" },
    js: "attachment",
  },
  actor: {
    mongoose: "actorSnapshotSchema",
    openapi: { $ref: "#/components/schemas/ActorSnapshot" },
    js: "actor",
  },
  // Another kimepop module's entity id (relations design §1). kimepop ids
  // are strings, so a ref is stored and documented as one.
  ref: { mongoose: "String", openapi: { type: "string" }, js: "string" },
});

// Options only a `ref` field may carry, by their raw spec name.
const REF_OPTIONS = Object.freeze(["to", "status", "within", "copy", "mode", "onDelete", "onArchive", "check", "hierarchyDepth", "authorizeLink"]);
const MODULE_PATH = /^[a-zA-Z][a-zA-Z0-9]*(\/[a-zA-Z][a-zA-Z0-9]*)*$/;
const { FIELD_NAME } = require("../templates/core/utils/fieldNames");
// The placeholder `to` of a `parent: true` field; resolveSpec substitutes the
// parent's module path.
const { PARENT_REF, refTargetPath } = require("./references");
const FILTERABLE_TYPES = Object.freeze(["enum", "boolean", "objectId", "string", "email", "ref"]);
const DISPLAY_TYPES = Object.freeze(["string", "text", "email"]);

const ALL_ACTIONS = Object.freeze([
  "find",
  "list",
  "create",
  "update",
  "archive",
  "restore",
  "delete",
  "changeStatus",
]);

const ACTION_TO_PERMISSION = Object.freeze({
  find: "read",
  list: "read",
  create: "create",
  update: "update",
  archive: "archive",
  restore: "restore",
  delete: "delete",
  changeStatus: "changeStatus",
});

// Field names the framework owns. A spec may not redefine them.
const RESERVED_FIELDS = new Set([
  "_id",
  "__v",
  "id",
  "status",
  "isArchived",
  "archivedAt",
  "archivedBy",
  "archiveReason",
  "createdAt",
  "createdBy",
  "lastModifiedAt",
  "lastModifiedBy",
  "version",
  "metadata",
  "_copyVersions",
]);

const { SpecError } = require("./specError");
const { normalizeCustomActions, serializeCustomActions } = require("./customActions");

/* ---------- --fields shorthand ---------- */

/**
 * Parses the CLI shorthand into spec fields:
 *
 *   "name:string!,category:enum(ICT,Furniture)!,tags:string[],office:objectId(office)"
 *
 *   !         required
 *   []        array
 *   enum(...) allowed values
 *   type(ref) reference target for objectId
 *   ref(path) another module's id: client:ref(client)!, milestone:ref(project/milestone)
 */
function parseFieldsFlag(input = "") {
  if (!input || !String(input).trim()) return {};

  const fields = {};
  const parts = [];
  let depth = 0, start = 0;
  const list = String(input) + ",";
  for (let index = 0; index < list.length; index++) {
    const char = list[index];
    if (char === "(") depth++;
    if (char === ")") depth--;
    if (depth < 0 || depth > 10) throw new SpecError("Invalid nesting in field list.");
    if (!depth && char === ",") {
      parts.push(list.slice(start, index));
      start = index + 1;
    }
  }
  if (depth) throw new SpecError("Unbalanced parentheses in field list.");

  for (const rawPart of parts) {
    const part = rawPart.trim();
    if (!part) continue;

    const match = part.match(
      /^([A-Za-z][A-Za-z0-9_]*)\s*:\s*([A-Za-z]+)(?:\((.*)\))?(\[\])?(!)?$/
    );
    if (!match) {
      throw new SpecError(
        `Cannot parse field "${part}". Expected name:type, e.g. name:string! or category:enum(A,B)!`
      );
    }

    const [, name, type, args, array, required] = match;

    if (Object.hasOwn(fields, name)) throw new SpecError(`Duplicate field "${name}".`);
    if (!Object.hasOwn(FIELD_TYPES, type)) {
      throw new SpecError(
        `Unknown field type "${type}" on "${name}". Known types: ${Object.keys(FIELD_TYPES).join(", ")}`
      );
    }

    const field = { type, required: Boolean(required) };
    if (array) field.array = true;

    if (Object.hasOwn(advanced.types, type)) advanced.shorthand(field, args);
    else if (type === "object") {
      field.properties = parseFieldsFlag(args);
      if (!Object.keys(field.properties).length) throw new SpecError("Objects require properties.");
    } else if (args) {
      if (/[()]/.test(args)) throw new SpecError("Only objects can contain nested fields.");
      const values = args.split(",").map((v) => v.trim()).filter(Boolean);
      if (type === "enum") field.values = values;
      else if (type === "objectId") field.ref = values[0];
      else if (type === "ref") field.to = values[0];
    }

    if (type === "enum" && !field.values?.length) {
      throw new SpecError(
        `Field "${name}" is an enum but lists no values. Use ${name}:enum(A,B).`
      );
    }

    fields[name] = field;
  }

  return fields;
}

/* ---------- normalisation ---------- */

function exampleFor(name, field) {
  if (field.example !== undefined) return field.example;
  switch (field.type) {
    case "number":
    case "integer":
      return Math.max(field.min ?? -Infinity, Math.min(1, field.max ?? Infinity));
    case "boolean":
      return true;
    case "date":
      return "2026-04-27T00:00:00.000Z";
    case "enum":
      return field.values?.[0] ?? "value";
    case "email":
      return "person@example.org";
    case "objectId":
      return "665f1c2e9a4b1c0012ab34cd";
    case "json":
      return {};
    case "actor":
      return { userId: "example-actor" };
    case "attachment":
      return {
        attachmentId: "example-file", originalName: "guide.pdf", storedName: "guide.pdf",
        mimeType: "application/pdf", size: 1024, url: "/files/guide.pdf",
      };
    default: {
      // A short field name with a large minLength (a `pin`, say) produces a
      // fixture shorter than the rule it must satisfy — "Example pin" is 11
      // characters, which fails a minLength: 12 field for reasons that have
      // nothing to do with the spec under test. This same example feeds two
      // derived tests (the validator fixture here, and the entity fixture in
      // generators/tests.js for a persisted field), so padding it here fixes
      // both call sites at once (CLAUDE.md — one derivation, one place).
      // The guided validators and immutable scope codes must also work
      // with the generated example, including short constrained fields.
      const sample = new Map([
        ["^[A-Z0-9_-]+$", "HQ"],
        ["^[a-z0-9_-]+$", "hq"],
        ["^[0-9]+$", "12"],
        ["^[A-Za-z]+$", "Example"],
        ["^[A-Za-z0-9]+$", "Example1"],
      ]).get(field.pattern) || (field.immutable && field.required && field.type === "string" ? "HQ" : "");
      if (sample) return sample.slice(0, field.maxLength).padEnd(field.minLength || 0, sample[0]);
      const base = `Example ${name}`;
      return field.minLength && base.length < field.minLength
        ? base.padEnd(field.minLength, "x")
        : base.slice(0, field.maxLength).trimEnd().padEnd(field.minLength || 0, "x");
    }
  }
}

function normalizeField(name, raw, depth = 0, policyField) {
  if (RESERVED_FIELDS.has(name)) {
    throw new SpecError(
      `Field "${name}" is provided by the framework and cannot be declared in a spec.`
    );
  }
  if (!FIELD_NAME.test(name)) {
    throw new SpecError(`Invalid field name "${name}".`);
  }
  // Generated code reads fields as `input.<name>` on plain objects; a name
  // Object.prototype already carries (constructor, toString) reads an
  // inherited value when the client omits it.
  if (name in Object.prototype) {
    throw new SpecError(
      `Field "${name}" collides with a built-in object property; choose another name.`
    );
  }

  // A string is either a bare type ("date") or the --fields shorthand for
  // one field ("enum(cash,bank)!", "string[]"), so a spec file can use the
  // same compact form the CLI accepts.
  let field;
  if (typeof raw === "string" && /[!([]/.test(raw)) {
    const parsed = parseFieldsFlag(`${name}:${raw}`);
    if (Object.keys(parsed).length !== 1) {
      throw new SpecError(`field "${name}" shorthand "${raw}" declares more than one field.`);
    }
    field = parsed[name];
  } else {
    field = typeof raw === "string" ? { type: raw } : { ...raw };
  }
  // The stored field is also marked restricted so record forms, catalogues
  // and offline readers can enforce field privacy without running a policy.
  if (policyField) {
    const expected = { classification:"restricted", writePermission:policyField.write,
      readPermission:policyField.read, mask:policyField.mask };
    const keys=Object.keys(expected);
    if (keys.some(k => Object.hasOwn(field,k)) && keys.some(k => field[k] !== expected[k]))
      throw new SpecError("Match the field and contextual policy grants for " + name + ".");
    Object.assign(field, expected);
  }
  // Do not silently turn a partially declared protected field into a public
  // one. Nested properties, automatic writes and derived values have no
  // independent authorization boundary in the generated repository.
  const conditions = Object.fromEntries(conditionKinds.filter(k=>Object.hasOwn(field,k)).map(k=>[k,field[k]]));
  if (Object.keys(conditions).length) {
    try { checkConditions({ ...field, options:undefined, name }, null, depth > 0); }
    catch (error) { throw new SpecError("Field " + name + ". " + error.message); }
  }
  const restricted = ["classification", "readPermission", "writePermission", "mask"]
    .some(key => Object.hasOwn(field, key));
  if (restricted) {
    const isGrant = value => typeof value === "string" && (policyField ?
      value.length <= 128 && /^[A-Za-z][A-Za-z0-9_.-]*(:[A-Za-z0-9_.-]+)+$/.test(value) :
      /^[A-Za-z][A-Za-z0-9_-]{0,63}:[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(value));
    if (depth || !["pii", "confidential", "restricted"].includes(field.classification) ||
        !["string", "phone", "email"].includes(field.type || "string") ||
        !isGrant(field.writePermission) ||
        (field.readPermission !== undefined && !isGrant(field.readPermission)) ||
        ![undefined, "last4", "redact"].includes(field.mask) ||
        field.array || field.parent || field.internal || field.inputOnly || field.index || field.unique ||
        field.searchable || field.filterable || field.default !== undefined || field.dynamicDefault !== undefined ||
        field.computed !== undefined || field.numbering || field.visibleWhen || field.externalContract) {
      throw new SpecError("Invalid restricted field " + name +
        ". Use a top-level string, email or phone with an explicit write grant. Only public fields can be queried or derived.");
    }
  }
  if (field.computed !== undefined && (depth || !field.computed || typeof field.computed !== "object"))
    throw new SpecError("Use a top-level formula object.");
  if (field.dynamicDefault !== undefined && (
    depth || field.default!==undefined || field.internal || field.inputOnly || field.computed || field.parent || field.array ||
    !["date","timestamp","dateOnly","uuid"].includes(field.type) ||
    field.dynamicDefault!==({date:"now",timestamp:"now",dateOnly:"today",uuid:"uuid"})[field.type] ||
    field.unique && field.type!=="uuid"
  )) throw new SpecError("Invalid dynamic default for "+name+".");
  let type = field.type || "string";

  // A sub-module's parent field is a reference to the parent record (design
  // §1). Existing specs declare it as a string; both forms become a ref whose
  // target resolveSpec fills in. Its options are fixed, so declaring any of
  // them is refused rather than silently overridden.
  if (field.parent) {
    if (type !== "string" && type !== "ref") {
      throw new SpecError(`field "${name}": parent must be a string or ref field.`);
    }
    const declared = REF_OPTIONS.filter((k) => field[k] !== undefined);
    if (declared.length) {
      throw new SpecError(`field "${name}": a parent field takes no ref options (found ${declared.join(", ")}).`);
    }
    type = "ref";
  }

  // `internal` means server-owned but persisted (createdBy, passwordHash).
  // `inputOnly` means accepted and validated on input but never persisted
  // (a plaintext password). The two describe opposite things, so a field
  // cannot honestly claim both — and if it did, every generator that asks
  // "is this settable/persisted?" would have to guess which one wins.
  if (field.internal && field.inputOnly) {
    throw new SpecError(
      `Field "${name}" cannot be both "internal" and "inputOnly" — internal ` +
        `means server-owned and persisted, inputOnly means accepted on ` +
        `input and never persisted.`
    );
  }

  // `updatable: false` protects a field from the generic PATCH while leaving
  // authored use cases free to change it through entity.update(). internal
  // and inputOnly fields are already outside every update, so combining
  // them says nothing and usually means the author meant something else.
  if (field.updatable === false) {
    for (const flag of ["internal", "inputOnly"]) {
      if (field[flag]) {
        throw new SpecError(
          `Field "${name}" cannot combine updatable: false with ${flag} — ${flag} fields are never updatable already.`
        );
      }
    }
  }

  // A parent reference is fixed at creation — moving a record to another
  // parent is a business action, not a generic PATCH. Saying otherwise
  // explicitly is refused rather than silently ignored.
  if (field.parent && field.updatable === true) {
    throw new SpecError(`Field "${name}": parent fields cannot be updatable.`);
  }

  const extra = advanced.options(field, depth);
  let children;
  if (type === "object") {
    if (depth >= 8 || !field.properties || typeof field.properties !== "object" || Array.isArray(field.properties) || !Object.keys(field.properties).length) {
      throw new SpecError(`Object "${name}" requires properties and supports up to eight levels.`);
    }
    children = Object.entries(field.properties).map(([key, value]) => normalizeField(key, value, depth + 1));
  } else if (field.properties !== undefined) throw new SpecError("Only objects can declare properties.");
  if (depth && (type === "ref" || field.internal || field.inputOnly || field.parent || field.unique || field.index || field.updatable === false || field.immutable)) {
    throw new SpecError(`Unsupported nested field "${name}".`);
  }
  if (!Object.hasOwn(FIELD_TYPES, type)) {
    throw new SpecError(
      `Field "${name}" has unknown type "${type}". Known types: ${Object.keys(FIELD_TYPES).join(", ")}`
    );
  }
  if (type === "enum" && !Array.isArray(field.values)) {
    throw new SpecError(`Enum field "${name}" requires a "values" array.`);
  }
  if (type === "objectId" && field.ref != null && (typeof field.ref !== "string" || !field.ref.trim())) {
    throw new SpecError(
      `objectId field "${name}" requires "ref" — the model it points at.`
    );
  }
  const ref = type === "ref" ? normalizeRefOptions(name, field) : null;
  if (field.authorizeLink !== undefined && (field.authorizeLink !== true || !ref || depth))
    throw new SpecError("authorizeLink is only available on a pair of top-level junction references.");
  const { hierarchyDepth } = field;
  if (hierarchyDepth !== undefined && (!Number.isInteger(hierarchyDepth) || hierarchyDepth < 0 || hierarchyDepth > 64))
    throw new SpecError(`field "${name}": hierarchyDepth must be an integer from 0 to 64.`);
  // The transaction-bound ancestor check owns these lookups. Never combine
  // a scoped hierarchy with unscoped reference joins or label copies.
  if (hierarchyDepth && (depth || !ref?.check || field.array || field.required || field.internal ||
      ref.onDelete === "allow" || ref.copy || ref.within || ref.refStatus))
    throw new SpecError(`field "${name}": use one optional checked hierarchy ref with restricted deletion and no joins.`);
  if (!ref && REF_OPTIONS.some((k) => field[k] !== undefined)) {
    throw new SpecError(
      `field "${name}": to, within, copy, mode, onDelete, onArchive and check are only valid on ref fields.`
    );
  }

  return {
    name,
    type,
    required: Boolean(field.required) || Boolean(field.parent),
    array: Boolean(field.array),
    values: field.values || null,
    ref: field.ref || null,
    default: field.default,
    dynamicDefault: field.dynamicDefault,
    index: Boolean(field.index),
    unique: Boolean(field.unique),
    // "email" is a String at the Mongo level (§7) just like "string"/"text",
    // so it is just as entitled to schema-level trimming. Leaving it out
    // here silently ignored an explicit `trim: true` on an email field.
    trim: ["string", "text", "email"].includes(type) ? field.trim !== false : false,
    lowercase: Boolean(field.lowercase),
    min: advanced.exact.includes(type) ? undefined : field.min,
    max: advanced.exact.includes(type) ? undefined : field.max,
    minLength: field.minLength,
    maxLength: field.maxLength,
    pattern: field.pattern || null,
    computed: field.computed,
    immutable: Boolean(field.immutable),
    internal: Boolean(field.internal),
    inputOnly: Boolean(field.inputOnly),
    updatable: field.updatable !== false && !field.parent,
    parent: Boolean(field.parent),
    to: ref ? ref.to : null,
    refStatus: ref ? ref.refStatus : null,
    within: ref ? ref.within : null,
    copy: ref ? ref.copy : null,
    mode: ref ? ref.mode : null,
    onDelete: ref ? ref.onDelete : null,
    onArchive: ref ? ref.onArchive : null,
    ...(field.authorizeLink ? { authorizeLink: true } : {}),
    ...(hierarchyDepth ? { hierarchyDepth } : {}),
    check: ref ? ref.check : false,
    // Set by normalizeSpec on the fields a ref's `copy` synthesises.
    copyOf: null,
    description: field.description || null,
    ...conditions,
    ...(restricted ? {
      classification: field.classification,
      writePermission: field.writePermission,
      ...(field.readPermission ? { readPermission: field.readPermission } : {}),
      ...(field.mask ? { mask: field.mask } : {}),
    } : {}),
    ...extra,
    ...(children ? { children, properties: field.properties } : {}),
    example: restricted || field.visibleWhen ? undefined : Object.hasOwn(advanced.types, type) ? advanced.example({ ...field, ...extra }) : children ? Object.fromEntries(children.map(c => [c.name, c.array ? [c.example] : c.example])) : exampleFor(name, field),
    searchable: Boolean(field.searchable),
    filterable: !restricted && !field.visibleWhen && field.filterable !== false && FILTERABLE_TYPES.includes(type),
    inList: field.inList !== false,
  };
}

/**
 * The field-local half of a ref's options (design §1). What needs the rest
 * of the spec — `within` naming another ref, copy locals colliding — is
 * checked in normalizeSpec; what needs the project is checked in resolveSpec.
 */
function normalizeRefOptions(name, field) {
  const where = `field "${name}"`;
  // A reference that is never persisted has no field for a referenced-by
  // count to filter on and nothing for its copies to be written beside, and
  // the create paths would have to disagree about whether it is checked at
  // all (single create strips inputOnly fields before building the entity;
  // bulk create checks its items as they arrived). There is no honest
  // meaning to give it, so it is refused rather than half-supported.
  if (field.inputOnly) {
    throw new SpecError(`${where}: inputOnly is not allowed on a ref.`);
  }
  if (field.parent) {
    return {
      to: PARENT_REF,
      refStatus: null,
      within: null,
      copy: null,
      mode: null,
      onDelete: "restrict",
      onArchive: "allow",
      check: true,
    };
  }
  if (field.to === undefined || field.to === null || field.to === "") {
    throw new SpecError(`${where}: ref requires "to" — the module it points at.`);
  }
  if (typeof field.to !== "string" || !MODULE_PATH.test(field.to)) {
    throw new SpecError(`${where}: to "${field.to}" is not a module path.`);
  }

  let refStatus = null;
  if (field.status !== undefined) {
    if (!Array.isArray(field.status) || !field.status.length || field.status.some((v) => typeof v !== "string" || !v)) {
      throw new SpecError(`${where}: status must be a non-empty array of statuses.`);
    }
    refStatus = [...field.status];
  }

  let within = null;
  if (field.within !== undefined && field.within !== null) {
    if (typeof field.within !== "string" || !field.within) {
      throw new SpecError(`${where}: within "${field.within}" must name another single ref field on this spec.`);
    }
    within = field.within;
  }

  let copy = null;
  if (field.copy !== undefined && field.copy !== null) {
    if (typeof field.copy !== "object" || Array.isArray(field.copy)) {
      throw new SpecError(`${where}: copy must be an object of { localField: targetField }.`);
    }
    const entries = Object.entries(field.copy);
    for (const [local, source] of entries) {
      if (!FIELD_NAME.test(local)) {
        throw new SpecError(`${where}: copy "${local}" is not a valid field name.`);
      }
      if (typeof source !== "string" || !FIELD_NAME.test(source)) {
        throw new SpecError(`${where}: copy "${local}" must name a field of the target (got ${JSON.stringify(source)}).`);
      }
    }
    // An empty table means no copies declared (CLAUDE.md — empty means unset).
    if (entries.length) copy = entries.map(([local, source]) => ({ local, source }));
  }

  let mode = null;
  if (field.mode !== undefined && field.mode !== null) {
    if (field.mode !== "snapshot" && field.mode !== "sync") {
      throw new SpecError(`${where}: mode must be "snapshot" or "sync".`);
    }
    if (!copy) throw new SpecError(`${where}: mode requires copy.`);
    if (field.mode === "sync" && field.array) {
      throw new SpecError(`${where}: mode "sync" is not allowed on an array ref.`);
    }
    mode = field.mode;
  } else if (copy) {
    mode = "snapshot";
  }

  // A list of references has no single record whose label to copy, so a copy
  // on an array ref could only ever synthesise a field nothing fills.
  // Checked after `mode` so "sync" on an array ref keeps its own message.
  if (copy && field.array) {
    throw new SpecError(`${where}: copy is not allowed on an array ref.`);
  }

  const onDelete = field.onDelete === undefined ? "restrict" : field.onDelete;
  if (onDelete !== "restrict" && onDelete !== "allow") {
    throw new SpecError(`${where}: onDelete must be "restrict" or "allow".`);
  }
  const onArchive = field.onArchive === undefined ? "allow" : field.onArchive;
  if (onArchive !== "allow" && onArchive !== "restrict") {
    throw new SpecError(`${where}: onArchive must be "allow" or "restrict".`);
  }

  if (field.check !== undefined && typeof field.check !== "boolean") {
    throw new SpecError(`${where}: check must be true or false.`);
  }
  const check = field.check !== false;
  if (!check && (refStatus || within || copy)) {
    throw new SpecError(`${where}: check: false cannot be combined with status, within or copy.`);
  }

  return { to: field.to, refStatus, within, copy, mode, onDelete, onArchive, check };
}

/**
 * Appends the persisted, server-owned field each ref's `copy` declares
 * (design §1). With `refTargets` the copy is typed like its source field;
 * without (a bare unit spec) it is a string. resolveSpec always passes the
 * targets, and refuses a source the target does not have.
 */
function synthesizeCopyFields(fields, refTargets) {
  const declared = new Set(fields.map((f) => f.name));
  const copies = new Map();
  const synthesized = [];
  for (const refField of fields) {
    if (refField.type !== "ref" || !refField.copy) continue;
    const where = `field "${refField.name}"`;
    for (const { local, source } of refField.copy) {
      if (declared.has(local)) {
        throw new SpecError(`${where}: copy "${local}" collides with a declared field.`);
      }
      if (copies.has(local)) {
        throw new SpecError(`${where}: copy "${local}" collides with another ref's copy.`);
      }
      copies.set(local, refField.name);

      const target = refTargets?.[refField.to];
      const src = target?.fields?.find((f) => f.name === source);
      const declaration = { type: "string", internal: true, required: false };
      if (src) {
        // A copied ref is a label, not a second relation: it is stored as the
        // id string without restrict/allow semantics of its own.
        declaration.type = src.type === "ref" ? "string" : src.type;
        if (src.values) declaration.values = [...src.values];
        if (src.array) declaration.array = true;
        if (src.ref) declaration.ref = src.ref;
      }
      let normalized;
      try {
        normalized = normalizeField(local, declaration);
      } catch (error) {
        if (error instanceof SpecError) {
          throw new SpecError(`${where}: copy "${local}": ${error.message}`);
        }
        throw error;
      }
      synthesized.push({ ...normalized, updatable: false, copyOf: { ref: refField.name, source } });
    }
  }
  return synthesized;
}

function assertWithin(fields) {
  for (const f of fields) {
    if (f.type !== "ref" || !f.within) continue;
    const partner = fields.find((other) => other.name === f.within);
    if (!partner || partner === f || partner.type !== "ref" || partner.array || !partner.check) {
      throw new SpecError(
        `field "${f.name}": within "${f.within}" must name another single ref field on this spec.`
      );
    }
  }
}

/** The spec's default display label: first required string/text/email field, else the id. */
function defaultDisplay(fields, naming) {
  const first = fields.find(
    (f) => f.required && !f.copyOf && !f.inputOnly && !f.classification && !f.visibleWhen && DISPLAY_TYPES.includes(f.type)
  );
  return first ? [first.name] : [naming.idField];
}

function normalizeDisplay(display, fields, naming) {
  if (display === undefined || display === null) return defaultDisplay(fields, naming);
  const names = Array.isArray(display) ? display : [display];
  if (!names.length) return defaultDisplay(fields, naming);
  for (const name of names) {
    const field = fields.find((f) => f.name === name);
    if (!field || field.copyOf || field.inputOnly || field.classification || field.visibleWhen || !DISPLAY_TYPES.includes(field.type)) {
      throw new SpecError(`display names "${name}", which is not a declared string, text or email field.`);
    }
  }
  return [...names];
}

function normalizeTransitions(statuses, transitions) {
  if (transitions == null) return null;
  if (typeof transitions !== "object" || Array.isArray(transitions)) {
    throw new SpecError("transitions must map source statuses to destination lists.");
  }
  // An absent or empty table means no workflow has been declared yet, which
  // leaves transitions unconstrained. An empty table must never be read as
  // "every status is terminal" — that silently locks the whole lifecycle.
  if (Object.keys(transitions).length === 0) return null;
  for (const source of Object.keys(transitions)) {
    if (!statuses?.includes(source)) throw new SpecError(`transitions source "${source}" is not in statuses.`);
  }

  return Object.fromEntries(statuses.map(status => {
    const targets = Object.hasOwn(transitions, status) ? transitions[status] ?? [] : [];
    if (!Array.isArray(targets)) {
      throw new SpecError(`transitions.${status} must be an array of statuses.`);
    }
    if (new Set(targets).size !== targets.length) {
      throw new SpecError(`transitions.${status} repeats a destination status.`);
    }
    for (const target of targets) {
      if (!statuses.includes(target)) {
        throw new SpecError(
          `transitions.${status} names "${target}", which is not in statuses.`
        );
      }
    }
    return [status, targets];
  }));
}

// Only the creation commands may supply a default. Explicit overrides and
// existing source specs still pass through the strict normalizer unchanged.
function newModuleNaming(name, { singular, plural }) {
  if (singular !== undefined || plural !== undefined) return { singular, plural };
  const leaf = name.split("/").at(-1);
  const base = normalizeEntityName(leaf);
  return base.singular === base.plural ? { plural: leaf + "Entries" } : {};
}

// Authorised links run in the same transaction as persistence. They may
// not opt into ordinary pre-loads, client defaults or derived label copies.
function assertJunction(raw, fields, naming, modulePath) {
  const pair = fields.filter(f => f.authorizeLink);
  if (!pair.length) return;
  if (pair.length !== 2 || pair[0].to === pair[1].to || pair.some(f =>
    f.name === naming.idField || f.to === modulePath || f.type !== "ref" || !f.check || f.parent ||
    f.array || f.internal || f.unique || f.inputOnly || raw.fields[f.name].required !== true || f.updatable ||
    f.onDelete !== "restrict" || f.onArchive !== "restrict" || f.hierarchyDepth || f.copy || f.within ||
    f.refStatus || f.default !== undefined || f.dynamicDefault || f.computed || f.classification ||
    f.requiredWhen || f.visibleWhen || f.mutableWhen
  )) throw new SpecError("A junction requires two distinct required, checked, non-updatable references with restricted deletion and archiving.");
  const indexes = Array.isArray(raw.indexes) ? raw.indexes : [];
  const matches = indexes.filter(index => index?.fields && Object.keys(index.fields).length === 2 &&
    pair.every(f => Object.hasOwn(index.fields, f.name)));
  if (indexes.length > 32 || matches.length !== 1 || !pair.every(f => matches[0].fields[f.name] === 1) ||
      matches[0].options?.unique !== true || Object.keys(matches[0].options).some(key => key !== "unique"))
    throw new SpecError("A junction needs one unique index on the pair of references.");
}

function normalizeSpec(raw, context = {}) {
  if (!raw || typeof raw !== "object") {
    throw new SpecError("A module spec must export an object.");
  }
  if (!raw.name) throw new SpecError("Spec is missing required key: name.");

  const naming = normalizeEntityName(raw.name, {
    singular: raw.singular,
    plural: raw.plural,
  });

  // An uncountable name makes create<S> and create<P> the same identifier, so
  // the single and bulk controllers overwrite each other and buildMakeRoutes
  // cannot tell them apart. Refuse it with the escape hatch named.
  if (naming.singular === naming.plural) {
    const lower = naming.camelSingular;
    throw new SpecError(
      `singular and plural are both ${naming.singular}; pass --singular ${lower}Member or --plural ${lower}Members (or set singular/plural in the spec).`
    );
  }

  const declaredFields = Object.entries(raw.fields || {}).map(([name, field]) =>
    normalizeField(name, field, 0, raw.contextPolicy?.fields?.[name])
  );
  assertJunction(raw, declaredFields, naming, context.modulePath);
  assertWithin(declaredFields);
  for (const f of declaredFields) {
    if (f.requiredWhen || f.visibleWhen || f.mutableWhen) {
      try { checkConditions(f,{fields:declaredFields}); }
      catch (error) { throw new SpecError("Field " + f.name + ". " + error.message); }
    }
    if ((f.visibleWhen || f.classification || advanced.protectedTypes.includes(f.type)) && (raw.indexes || []).some(index =>
      Object.keys(index.fields || {}).some(key => key.split(".")[0] === f.name))) {
      throw new SpecError("Cannot index protected fields.");
    }
    if (f.numbering?.scope) {
      const scope = declaredFields.find(other => other.name === f.numbering.scope);
      if (!scope?.required || !scope.immutable || scope.array || scope.classification || !["enum","string"].includes(scope.type))
        throw new SpecError("A sequence scope must be an immutable, required string or enum.");
    }
  }
  // Resolved specs (utils/project.js#resolveSpec passes the module path) give
  // every ref the module path it points at, a parent field included, so no
  // consumer has to know about the `__parent__` placeholder.
  if (context.modulePath) {
    for (const f of declaredFields) {
      if (f.type === "ref") f.target = refTargetPath(f, context.modulePath);
      if (f.hierarchyDepth && f.target !== context.modulePath)
        throw new SpecError("A hierarchy must refer to this module.");
    }
  }
  // Copy fields follow the declared ones, in the declaration order of their
  // refs, so every derived list (settable, persisted, ...) sees them.
  const fields = [...declaredFields, ...synthesizeCopyFields(declaredFields, context.refTargets)];
  const refFields = declaredFields
    .filter((f) => f.type === "ref")
    .map(({ name, to, target, array, refStatus, within, copy, mode, onDelete, onArchive, check, hierarchyDepth, authorizeLink }) => ({
      name, to, ...(target ? { target } : {}), array, refStatus, within, copy, mode, onDelete, onArchive, check,
      ...(authorizeLink ? { authorizeLink } : {}),
      ...(hierarchyDepth ? { hierarchyDepth } : {}),
    }));
  if (raw.storage !== undefined) require("./relational").validate(raw, naming, fields, SpecError);
  if (raw.relations !== undefined) require("./relational").validateRelations(raw, fields, SpecError);
  const display = normalizeDisplay(raw.display, fields, naming);

  const parentFields = fields.filter((f) => f.parent);
  if (parentFields.length > 1) {
    throw new SpecError(
      `at most one field may declare parent: true (found ${parentFields.map((f) => f.name).join(", ")}).`
    );
  }

  if (raw.statuses != null && (!Array.isArray(raw.statuses) ||
      raw.statuses.some(s => typeof s !== "string" || !s.trim()) ||
      new Set(raw.statuses).size !== raw.statuses.length)) {
    throw new SpecError("Declare each status once using a non-empty name.");
  }
  const statuses = Array.isArray(raw.statuses) && raw.statuses.length
    ? [...raw.statuses]
    : null;

  if (raw.initialStatus && !statuses?.includes(raw.initialStatus)) {
    throw new SpecError(
      `initialStatus "${raw.initialStatus}" is not listed in statuses.`
    );
  }

  for (const field of declaredFields) {
    if (!field.numbering) continue;
    for (const status of [field.numbering.reserveUntil, field.numbering.voidOn]) {
      if (status && (!statuses?.includes(status) || status === "archived" || status === (raw.initialStatus || statuses[0])))
        throw new SpecError("Invalid numbering lifecycle status " + status + " on " + field.name + ".");
    }
  }

  const managedStatuses = Array.isArray(raw.managedStatuses) ? [...raw.managedStatuses] : [];
  if (managedStatuses.length && !statuses) {
    throw new SpecError("managedStatuses requires statuses.");
  }
  for (const s of managedStatuses) {
    if (!statuses.includes(s)) {
      throw new SpecError(`managedStatuses names "${s}", which is not in statuses.`);
    }
  }

  const defaultActions = statuses
    ? ALL_ACTIONS
    : ALL_ACTIONS.filter((a) => a !== "changeStatus");
  const actions = (raw.actions || defaultActions).filter((a) => {
    if (!ALL_ACTIONS.includes(a)) {
      throw new SpecError(`Unknown action "${a}". Known actions: ${ALL_ACTIONS.join(", ")}`);
    }
    return true;
  });
  if (actions.includes("changeStatus") && !statuses) {
    throw new SpecError("changeStatus requires statuses.");
  }
  if (!actions.includes("find") && declaredFields.some(f => f.hierarchyDepth))
    throw new SpecError("A hierarchy needs find to authorize each parent.");

  // Permissions follow §15.2: "<entity>:<action>".
  const permissionActions = [
    ...new Set(actions.map((a) => ACTION_TO_PERMISSION[a])),
  ];
  const permissions = Object.fromEntries(
    permissionActions.map((action) => [
      action,
      raw.permissions?.[action] || `${naming.camelSingular}:${action}`,
    ])
  );

  const transitions = normalizeTransitions(statuses, raw.transitions);
  if (raw.idempotencySeconds !== undefined) {
    try {
      require("../gui/web/domain.mjs").validateReplay({
        iam: raw.iam, domain: raw.domain, behavior: { idempotencySeconds: raw.idempotencySeconds, actions },
      });
    } catch (error) {
      throw new SpecError(error.message);
    }
  }
  if (raw.softDelete !== undefined) {
    try {
      require("../gui/web/domain.mjs").validateSoftDelete({
        name: context.modulePath || raw.name, domain: raw.domain, iam: raw.iam,
        fields, statuses, behavior: { ...raw, actions },
      });
    } catch (error) {
      throw new SpecError(error.message);
    }
  }
  if (raw.existingTable !== undefined) throw new SpecError("Existing tables require Go with PostgreSQL.");
  if (raw.contextPolicy !== undefined) {
    try {
      require("../gui/web/domain.mjs").validateContextPolicy({
        name: context.modulePath || raw.name, domain: raw.domain, iam: raw.iam,
        fields, statuses: statuses || [], behavior: { ...raw, actions },
      }, "node:");
    } catch (error) {
      throw new SpecError("Invalid context policy. " + error.message);
    }
  }
  if (raw.recordScope !== undefined) {
    try {
      require("../gui/web/domain.mjs").validateRecordScope({
        name: context.modulePath || raw.name, domain: raw.domain, iam: raw.iam,
        fields, behavior: raw,
      }, "node:");
    } catch (error) {
      throw new SpecError("Invalid record scope. " + error.message);
    }
  }
  // Resolve actions before checking scenario targets. Serialized record
  // commands may omit PATCH and express their single destination as text.
  const customActions = normalizeCustomActions(raw.customActions, {
    naming,
    domain: raw.domain || null,
    rawName: raw.name,
    statuses,
    transitions,
    fields,
    permissions,
    actions,
  });
  let documents;
  try {
    documents = require("./documentOptions").normalize(raw, {
      name: context.modulePath || raw.name, naming, fields, statuses, transitions, actions, permissions, customActions,
    });
  } catch (error) {
    throw new SpecError("Invalid document options. " + error.message);
  }
  if (raw.workflowPolicy !== undefined || raw.scenarios !== undefined || raw.schedule !== undefined || raw.ruleLibrary !== undefined) {
    const { validateWorkflowPolicy, validateScenarios, validateRuleLibrary, validateDeadlineSchedule, transitionsFor } = require("../gui/web/domain.mjs");
    const module = {
      name: context.modulePath || raw.name, domain: raw.domain, statuses: statuses || [],
      behavior: {
        transitions, actions, initialStatus: raw.initialStatus,
        customActions: Object.fromEntries(customActions.map(a => [a.name, { ...a, method: a.method.toUpperCase() }])),
        computed: Object.fromEntries(fields.filter(f => f.computed).map(f => [f.name, f.computed])),
      },
      // Extended declarations can restrict access beyond the normalized storage shape.
      fields: fields.map((field) => {
        const authored = raw.fields[field.name];
        return authored && typeof authored === "object" ? { ...authored, ...field } : field;
      }),
    };
    try {
      validateWorkflowPolicy(module, raw.workflowPolicy, transitionsFor(module), raw.customActions, "node:");
      validateDeadlineSchedule(raw, undefined, module);
      validateScenarios(module, raw.scenarios, raw.workflowPolicy);
      validateRuleLibrary({...module, iam:raw.iam, behavior:{...module.behavior, workflowPolicy:raw.workflowPolicy}},
        raw.ruleLibrary, "node:");
      if (raw.scenarios?.length) require("./requestTests").checkScope({
        ...raw, modulePath: context.modulePath, parentField: parentFields[0], customActions,
      });
    } catch (error) {
      throw new SpecError("Invalid workflow policy. " + error.message);
    }
  }

  // A query without a permission of its own shares `read` — but only when
  // find or list put `read` in the map; otherwise it lists its own entry so
  // the permission still reaches _generated/permissions.js.
  for (const action of customActions) {
    if (action.target !== "query" || !permissions.read || action.permission !== permissions.read) {
      permissions[action.name] = action.permission;
    }
  }

  // A status an action produces is managed: only that action may set it.
  // The first action to declare a status owns it for refusal messages.
  const statusOwners = {};
  for (const action of customActions) {
    for (const status of action.to || []) {
      if (!managedStatuses.includes(status)) managedStatuses.push(status);
      if (!(status in statusOwners)) statusOwners[status] = action.name;
    }
  }

  // §13 — a field the server owns must not be settable through a request.
  // Derived once here rather than re-filtered by every generator that needs
  // "which fields may a client touch?" (validators, swagger, tests).
  //
  // `settableFields` includes `inputOnly` fields — they are not internal,
  // and they *are* settable, just only at creation. Two narrower lists
  // exist alongside it, derived here for the same reason: so no generator
  // re-decides what `inputOnly` means on its own.
  //
  //   - persistedFields: fields that actually live in the document.
  //     `internal` fields are included (server-owned but still stored);
  //     `inputOnly` fields are excluded (nothing stores them). Consumed by
  //     the schema, the entity's field rules, the response schema, and the
  //     entity-level derived test.
  //   - updatableFields: settable *and* persisted. This is what update,
  //     sort, filter and the update/list OpenAPI schema mean by "a field
  //     the client can touch" — an `inputOnly` field is settable only on
  //     create, so it is excluded here and dropped by the update validator
  //     like any other unknown key.
  //   - inputOnlyFields: the fields themselves (not "not X"), for the two
  //     call sites that genuinely need the list rather than its complement
  //     — the create validator's own shape checks (generators/validators.js)
  //     and the authored create use case's strip-before-construct step
  //     (generators/useCases.js, x2). Deriving it here means those three
  //     call sites read one list instead of each writing its own
  //     `fields.filter((f) => f.inputOnly)`.
  const calculations = require("./formulas")(fields, raw.fields);
  const settableFields = fields.filter((f) => !f.internal && !f.computed && f.type !== "sequence");
  const persistedFields = fields.filter((f) => !f.inputOnly);
  const updatableFields = settableFields.filter((f) => !f.inputOnly && f.updatable);
  const inputOnlyFields = fields.filter((f) => f.inputOnly);
  //   - queryableFields: what a list request may filter (when the field is
  //     filterable) and sort by — persisted and not internal. Whether the
  //     generic PATCH may change a field says nothing about whether it may
  //     be queried: the parent reference and `updatable: false` fields are
  //     exactly the ones clients filter on (`?project=prj_1`).
  //   - sortableFields: the names list sorting accepts, timestamps first.
  const queryableFields = persistedFields.filter((f) => !f.internal && !f.visibleWhen && !f.classification && !advanced.protectedTypes.includes(f.type));
  const sortableFields = ["createdAt", "lastModifiedAt", ...queryableFields.map((f) => f.name)];

  return Object.freeze({
    name: raw.name,
    naming,
    domain: raw.domain || null,
    basePath: raw.basePath || naming.kebabPlural,
    description:
      raw.description ||
      `Manages the lifecycle of ${naming.camelPlural} in the system.`,
    businessContext: raw.businessContext || null,
    fields,
    settableFields,
    persistedFields,
    updatableFields,
    inputOnlyFields,
    queryableFields,
    sortableFields,
    statuses,
    managedStatuses,
    initialStatus: statuses ? raw.initialStatus || statuses[0] : null,
    transitions,
    ...documents,
    ...(raw.storage ? { storage: raw.storage } : {}),
    ...(raw.relations ? { relations: raw.relations } : {}),
    ...(raw.recordScope ? { recordScope: raw.recordScope } : {}),
    ...(raw.contextPolicy ? { contextPolicy: raw.contextPolicy } : {}),
    ...(raw.idempotencySeconds ? { idempotencySeconds: raw.idempotencySeconds } : {}),
    ...(raw.softDelete ? { softDelete:true } : {}),
    ...(raw.workflowPolicy ? { workflowPolicy: raw.workflowPolicy } : {}),
    ...(raw.schedule ? { schedule: raw.schedule } : {}),
    ...(raw.scenarios ? { scenarios: raw.scenarios } : {}),
    ...(raw.ruleLibrary ? { ruleLibrary: raw.ruleLibrary } : {}),
    permissions,
    actions,
    customActions,
    statusOwners,
    ...(calculations.length ? { calculations } : {}),
    ...(raw.permissions ? { permissionOverrides: raw.permissions } : {}),
    extraIndexes: raw.indexes || [],
    bulk: raw.bulk !== false,
    parentField: parentFields[0] || null,
    refFields,
    display,
  });
}

/**
 * Writes a normalised ref's options back in raw form, omitting defaults, onto
 * `entry`. A parent field's options are implied by `parent: true`.
 */
function serializeRefOptions(f, entry) {
  if (f.type !== "ref" || f.parent) return entry;
  entry.to = f.to;
  if (f.refStatus) entry.status = [...f.refStatus];
  if (f.within) entry.within = f.within;
  if (f.copy) entry.copy = Object.fromEntries(f.copy.map(({ local, source }) => [local, source]));
  if (f.mode && f.mode !== "snapshot") entry.mode = f.mode;
  if (f.authorizeLink) entry.authorizeLink = true;
  if (f.onDelete !== "restrict" || f.authorizeLink) entry.onDelete = f.onDelete;
  if (f.onArchive !== "allow") entry.onArchive = f.onArchive;
  if (f.hierarchyDepth) entry.hierarchyDepth = f.hierarchyDepth;
  if (!f.check) entry.check = false;
  return entry;
}

const declaredManaged = (spec) =>
  spec.managedStatuses.filter((s) => !(spec.statusOwners && s in spec.statusOwners));

/**
 * The raw spec object a spec file exports, derived from a normalised spec.
 *
 * `add-module` writes this to disk *and* hands it to `applySpec`, so what was
 * generated is always what the file says. Deriving it once is what keeps them
 * honest: the permissive `transitions` table below exists only in the file
 * (`normalizeSpec` leaves an undeclared table unset), so generating from the
 * pre-serialisation raw spec instead left `docs/API.md` and
 * `tests/_generated/entity.test.js` describing no transition table while the
 * spec beside them declared one — drift a plain `kimepop generate` fixed and
 * nothing reported (CLAUDE.md — one derivation, one place).
 */
function specFileBody(spec) {
  // Copy fields are synthesised from their ref's `copy`; writing them out
  // would declare them twice.
  const fields = spec.fields.filter((f) => !f.copyOf).reduce((acc, f) => {
    // A parent field is written in its 3.x form (`type: "string"`, `parent:
    // true`): it normalises to the same ref, and removing `parent: true` by
    // hand leaves a valid field that resolveSpec's missing-parent hint names.
    const entry = { type: f.parent ? "string" : f.type };
    if (f.required) entry.required = true;
    if (f.array) entry.array = true;
    if (f.values) entry.values = f.values;
    advanced.serialize(f, entry);
    if (f.ref) entry.ref = f.ref;
    serializeRefOptions(f, entry);
    for (const key of ["min", "max", "minLength", "maxLength"]) {
      if (f[key] !== undefined) entry[key] = f[key];
    }
    if (f.computed) entry.computed = f.computed;
    for (const key of conditionKinds) if (f[key]) entry[key] = f[key];
    if (typeof f.pattern === "string" && f.pattern) entry.pattern = f.pattern;
    if (f.immutable) entry.immutable = true;
    if (f.index) entry.index = true;
    if (f.unique) entry.unique = true;
    if (f.internal) entry.internal = true;
    if (f.inputOnly) entry.inputOnly = true;
    if (f.classification) {
      entry.classification = f.classification;
      entry.writePermission = f.writePermission;
      if (f.readPermission) entry.readPermission = f.readPermission;
      if (f.mask) entry.mask = f.mask;
      if (!f.inList) entry.inList = false;
    }
    if (f.updatable === false && !f.parent) entry.updatable = false;
    if (f.parent) entry.parent = true;
    if (f.default !== undefined) entry.default = f.default;
    if (f.dynamicDefault) entry.dynamicDefault = f.dynamicDefault;
    if (f.description) entry.description = f.description;
    if (f.example !== undefined) entry.example = f.example;
    acc[f.name] = entry;
    return acc;
  }, {});

  const display = spec.display || defaultDisplay(spec.fields, spec.naming);
  const displayIsDefault =
    JSON.stringify(display) === JSON.stringify(defaultDisplay(spec.fields, spec.naming));
  // `singular`/`plural` are how a spec escapes the inflection dictionary, so
  // they have to survive being written out: a name whose singular equals its
  // plural ("news") does not normalise at all without them, and one whose
  // override renames the entity ("vehicle" → "car") would otherwise be
  // regenerated under the derived name. A custom singular also changes
  // the implied plural, so keep both names for that case.
  const derived = normalizeEntityName(spec.name);
  const renamed = spec.naming.camelSingular !== derived.camelSingular;
  const overrides = {
    ...(renamed ? { singular: spec.naming.camelSingular } : {}),
    ...(renamed || spec.naming.camelPlural !== derived.camelPlural
      ? { plural: spec.naming.camelPlural }
      : {}),
  };
  const body = {
    name: spec.name,
    ...overrides,
    ...require("./documentOptions").settings(spec),
    ...(spec.domain ? { domain: spec.domain } : {}),
    ...(spec.storage ? { storage: spec.storage } : {}),
    ...(spec.relations ? { relations: spec.relations } : {}),
    ...(spec.recordScope ? { recordScope: spec.recordScope } : {}),
    ...(spec.contextPolicy ? { contextPolicy: spec.contextPolicy } : {}),
    ...(spec.idempotencySeconds ? { idempotencySeconds: spec.idempotencySeconds } : {}),
    ...(spec.softDelete ? { softDelete:true } : {}),
    ...(spec.workflowPolicy ? { workflowPolicy: spec.workflowPolicy } : {}),
    ...(spec.schedule ? { schedule: spec.schedule } : {}),
    ...(spec.scenarios ? { scenarios: spec.scenarios } : {}),
    ...(spec.ruleLibrary ? { ruleLibrary: spec.ruleLibrary } : {}),
    basePath: spec.basePath,
    description: spec.description,
    ...(displayIsDefault ? {} : { display: display.length === 1 ? display[0] : display }),
    fields,
    ...(spec.statuses
      ? {
          statuses: spec.statuses,
          initialStatus: spec.initialStatus,
          // §6.4 requires an explicit table. Start permissive and visible,
          // then narrow it — that is easier to review than an implicit
          // "anything goes" that nobody notices.
          transitions:
            spec.transitions ||
            Object.fromEntries(
              spec.statuses.map((status) => [
                status,
                spec.statuses.filter((other) => other !== status),
              ])
            ),
          // Statuses owned by a custom action are managed because of that
          // action; writing them out again would keep them managed after the
          // action is removed.
          ...(declaredManaged(spec).length ? { managedStatuses: declaredManaged(spec) } : {}),
        }
      : {}),
    actions: spec.actions,
    ...(spec.bulk === false ? { bulk: false } : {}),
    ...(spec.permissionOverrides ? {permissions:spec.permissionOverrides} : {}),
    ...(spec.extraIndexes?.length ? {indexes:spec.extraIndexes} : {}),
    ...(spec.customActions?.length ? { customActions: serializeCustomActions(spec) } : {}),
  };

  return body;
}

/**
 * Renders a normalised spec back out as an authorable spec file.
 *
 * `modulePath` is the module's directory relative to src/modules
 * ("project/milestone" for a sub-module) — what `kimepop generate` takes.
 */
function serializeSpec(spec, { modulePath = spec.naming.camelSingular } = {}) {
  const body = specFileBody(spec);

  return `/**
 * Module spec — the single source of truth for the ${spec.naming.singular} domain.
 *
 * Everything under _generated/ is derived from this file. Edit the spec,
 * then run:
 *
 *   kimepop generate ${modulePath}
 *
 * Authored files (use cases, policies, handlers, custom entity rules) are
 * never overwritten by that command.
 *${spec.statuses ? `
 * The transitions table below starts permissive. Narrow it to the moves the
 * business actually allows — the entity refuses everything else (§6.4).
 *` : ""}/
module.exports = ${JSON.stringify(body, null, 2)};
`;
}

module.exports = {
  newModuleNaming,
  normalizeSpec,
  normalizeField,
  serializeSpec,
  specFileBody,
  parseFieldsFlag,
  serializeRefOptions,
  FIELD_TYPES,
  REF_OPTIONS,
  FILTERABLE_TYPES,
  ALL_ACTIONS,
  ACTION_TO_PERMISSION,
  RESERVED_FIELDS,
  SpecError,
};
