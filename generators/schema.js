const { FIELD_TYPES } = require("../utils/spec");
const { usesClaims, usesDelegation, usesDecisions, usesCompensation, usesWorkflowEvents } = require("../utils/reviewProtection");
const { usesConditionalPermission, usesConditionalRelated, usesDeadlineExtension } = require("../utils/reviewProtection");

/** Emits the mongoose field definitions and indexes for a spec (§7). */

function literal(value) {
  return JSON.stringify(value);
}

// A ref is always indexed: every referenced-by count filters on it, and a
// collection scan per archive or delete is not a cost worth saving.
const hasFieldIndex = (field) => field.index || field.unique || field.type === "ref";

/* ---------- indexes ---------- */

/**
 * MongoDB names an index after its keys and directions unless it is given a
 * name, and refuses a second index under a name already taken — so the name
 * an index will get is part of what the generator has to reason about.
 */
const defaultIndexName = (fields) =>
  Object.entries(fields)
    .map(([key, direction]) => `${key}_${direction}`)
    .join("_");

const indexName = ({ fields, options }) =>
  (options && options.name) || defaultIndexName(fields);

/**
 * Whether a declared index can answer GET /lookup (design §2), which matches
 * a prefix of `label` and sorts by it: the field has to lead the index, in
 * either direction, and the index has to hold every record under the simple
 * collation. A partial index holds only what its filter admits, and a
 * collated one is not used for a query that does not ask for its collation.
 */
function servesLookup(index, label) {
  const [[key, direction] = []] = Object.entries(index.fields || {});
  const options = index.options || {};
  return (
    key === label &&
    (direction === 1 || direction === -1) &&
    !options.partialFilterExpression &&
    !options.collation
  );
}

/**
 * The index the built-in /lookup needs on the first display field, or null
 * when something already provides it: the field's own `index`/`unique`, or a
 * declared index it leads (a compound one serves the same query through its
 * prefix). A display that falls back to the id field needs nothing — the
 * base indexes cover it.
 *
 * A declared index that cannot serve the lookup may still sit on the very
 * same key — `{ number: 1 }`, unique and partial — and would then share the
 * default name `number_1` with this one, which MongoDB refuses at startup.
 * Only then is this index named explicitly; everywhere else it keeps the
 * default name it has always had, because a database that already holds it
 * would refuse the same index under a new one.
 */
function lookupIndex(spec) {
  const [label] = spec.display || [];
  const field = spec.persistedFields.find((f) => f.name === label && !hasFieldIndex(f));
  if (!field) return null;

  const declared = spec.extraIndexes || [];
  if (declared.some((index) => servesLookup(index, label))) return null;

  const fields = { [label]: 1 };
  const nameTaken = declared.some(
    (index) => indexName({ fields: index.fields || {}, options: index.options }) === defaultIndexName(fields)
  );
  return {
    fields,
    options: nameTaken ? { name: `${label}_lookup` } : null,
    source: `the lookup index on ${label}`,
    comment: `GET /lookup matches and sorts by ${label} (design §2).`,
  };
}

/** The indexes `apply<Entity>Indexes` adds with `schema.index()`, in order. */
function schemaLevelIndexes(spec) {
  const fields = spec.persistedFields;

  const listIndexes = fields
    .filter((f) => f.index && !f.unique)
    .map((f) => ({
      fields: { [f.name]: 1, createdAt: -1 },
      source: `the list index of field ${f.name}`,
    }));

  const lookup = lookupIndex(spec);

  const searchable = fields.filter((f) => f.searchable).map((f) => f.name);
  const text = searchable.length
    ? {
        fields: Object.fromEntries(searchable.map((name) => [name, "text"])),
        source: "the text index",
        comment: "Text index is deliberate (§7.6) — only the fields marked searchable.",
      }
    : null;

  const declared = (spec.extraIndexes || []).map((index, i) => ({
    fields: index.fields || {},
    options: index.options || null,
    source: `indexes[${i}]`,
    // Written as the spec wrote it, JSON and all.
    verbatim: true,
  }));

  return [...listIndexes, ...(lookup ? [lookup] : []), ...(text ? [text] : []), ...declared];
}

/**
 * Every index the model declares on the spec's own fields and the base
 * fields: the ones a field carries (`index: true`, `unique: true`) and the
 * ones `apply<Entity>Indexes` adds. The base entries restate
 * core/schemas/baseFields.js, which the generator cannot load (it requires
 * mongoose); tests/schemaIndexes.test.js builds the real schema and holds the
 * two together. Sub-schemas index their own dotted paths and are not listed.
 */
function modelIndexes(spec) {
  const { naming, statuses, persistedFields } = spec;
  const baseField = (name, options = null) => ({
    fields: { [name]: 1 },
    options,
    source: `the base field ${name}`,
  });
  const baseSet = (fields) => ({ fields, source: "the base index set" });

  return [
    baseField(naming.idField, { unique: true }),
    baseField("isArchived"),
    ...(statuses ? [baseField("status")] : []),
    ...persistedFields.filter(hasFieldIndex).map((f) => ({
      fields: { [f.name]: 1 },
      options: f.unique ? { unique: true } : null,
      source: `field ${f.name}`,
    })),
    baseSet({ isArchived: 1, createdAt: -1 }),
    baseSet({ "createdBy.userId": 1, createdAt: -1 }),
    ...(statuses ? [baseSet({ status: 1, createdAt: -1 })] : []),
    ...schemaLevelIndexes(spec),
  ];
}

/** What makes two indexes the same index: keys in order, options bar the name. */
function indexDefinition({ fields, options }) {
  const { name, ...rest } = options || {};
  return JSON.stringify([
    Object.entries(fields),
    Object.entries(rest).sort(([a], [b]) => a.localeCompare(b)),
  ]);
}

/**
 * Names more than one distinct index would be created under — each a model
 * that fails to build its indexes at startup. The same index declared twice
 * is redundant but harmless, and is not reported.
 */
function indexNameCollisions(spec) {
  const byName = new Map();
  for (const index of modelIndexes(spec)) {
    const name = indexName(index);
    if (!byName.has(name)) byName.set(name, []);
    byName.get(name).push(index);
  }
  return [...byName]
    .filter(([, indexes]) => new Set(indexes.map(indexDefinition)).size > 1)
    .map(([name, indexes]) => ({ name, sources: indexes.map((index) => index.source) }));
}

function renderIndex({ fields, options, comment, verbatim }) {
  const keys = verbatim
    ? JSON.stringify(fields)
    : `{ ${Object.entries(fields)
        .map(([key, direction]) => `${key}: ${JSON.stringify(direction)}`)
        .join(", ")} }`;
  return [
    ...(comment ? [`// ${comment}`] : []),
    `schema.index(${keys}${options ? `, ${JSON.stringify(options)}` : ""});`,
  ];
}

function fieldDefinition(field) {
  const parts = [];
  const base = field.type === "object"
    ? `new Schema({\n${field.children.map(fieldDefinition).join("\n")}\n}, { _id: false, strict: "throw" })`
    : FIELD_TYPES[field.type].mongoose;

  parts.push(`type: ${field.array ? `[${base}]` : base}`);

  if (["secret","encrypted"].includes(field.type)) parts.push("select: false");
  if (field.type === "objectId" && field.ref) parts.push(`ref: ${literal(field.ref)}`);
  if (field.type === "enum") parts.push(`enum: ${literal(field.values)}`);
  if (field.required) parts.push("required: true");
  if (field.unique) parts.push("unique: true");
  if (hasFieldIndex(field)) parts.push("index: true");
  if (field.trim) parts.push("trim: true");
  if (field.lowercase) parts.push("lowercase: true");
  if (field.min !== undefined) parts.push(`min: ${literal(field.min)}`);
  if (field.max !== undefined) parts.push(`max: ${literal(field.max)}`);
  // Mongoose's built-in length rules count UTF-16 code units. The field
  // contract measures Unicode code points, also for each item of a list.
  if (field.minLength !== undefined || field.maxLength !== undefined) {
    const checks = ['typeof item === "string"'];
    if (field.minLength !== undefined)
      checks.push(`Array.from(item.trim()).length >= ${literal(field.minLength)}`);
    if (field.maxLength !== undefined)
      checks.push(`Array.from(item).length <= ${literal(field.maxLength)}`);
    const values = field.array ? "value" : "[value]";
    parts.push(`validate: { validator: value => value == null || ${values}.every(item => ${checks.join(" && ")}), message: "Text length is outside the permitted range." }`);
  }
  if (field.immutable || field.authorizeLink) parts.push("immutable: true");
  if (field.default !== undefined) parts.push(`default: ${literal(field.default)}`);
  else if (field.array) parts.push("default: []");

  return `  ${field.name}: { ${parts.join(", ")} },`;
}

function generateSchema(spec) {
  const { naming, persistedFields, statuses, initialStatus } = spec;
  const corePath = spec.corePath || "../../../core";
  // The schema only ever sees what is actually persisted — an `inputOnly`
  // field (accepted and validated on create, e.g. a plaintext password)
  // never becomes a model field. Derived once in utils/spec.js#normalizeSpec.
  const fields = persistedFields;

  const flatten = items => items.flatMap(f => [f, ...flatten(f.children || [])]);
  const allFields = flatten(fields);
  const needsAttachment = allFields.some((f) => f.type === "attachment");
  const needsActor = allFields.some((f) => f.type === "actor");

  const needsSchemaTypes = fields.some(
    (f) => f.type === "object" || FIELD_TYPES[f.type].mongoose.startsWith("Schema.")
  );

  const imports = [];
  if (needsSchemaTypes) imports.push('const { Schema } = require("mongoose");');
  imports.push(
    `const {\n  baseFields,\n  baseSchemaOptions,\n  applyBaseIndexes,\n} = require("${corePath}/schemas");`
  );
  if (needsAttachment) {
    imports.push(`const { attachmentSchema } = require("${corePath}/schemas");`);
  }
  if (needsActor) {
    imports.push(`const { actorSnapshotSchema } = require("${corePath}/schemas");`);
  }

  const managed = fields.filter(f => f.classification || f.authorizeLink || ["secret", "encrypted", "sequence", "polymorphicRef", "file", "image", "document"].includes(f.type))
    .map(({ name, type, required, numbering, targets, authorizeLink, to, classification, readPermission, writePermission, mask, inList }) =>
      ({ name, type, required, numbering, targets, ...(authorizeLink ? { authorizeLink, targets: [to] } : {}),
        ...(classification ? { classification, readPermission, writePermission, mask, inList } : {}) }));
  const classified = managed.some(f => f.classification);
  const conditions = fields.filter(f=>f.requiredWhen || f.visibleWhen || f.mutableWhen)
    .map(({name, requiredWhen, visibleWhen, mutableWhen})=>({name,requiredWhen,visibleWhen,mutableWhen}));
  if (conditions.length) imports.push(`if (require("${corePath}/db/fieldPersistence").supportsFieldConditions !== true ||
    require("${corePath}/builders/buildMakeRepository").supportsFieldConditions !== true)
  throw Error("Run kimepop upgrade before using conditional fields.");`);
  // Refuse to load a module with protected writes against an older core.
  if (managed.length) imports.push(`require("${corePath}/db/fieldPersistence"); // Run kimepop upgrade on older projects.`);
  if (classified) imports.push(`if (typeof require("${corePath}/db/fieldPersistence").createFieldView !== "function")
  throw Error("Run kimepop upgrade before using restricted fields.");`);
  if (managed.some(f => f.type === "polymorphicRef"))
    imports.push(`if (require("${corePath}/db/fieldPersistence").supportsPolymorphicTransactions !== true)
  throw Error("Run kimepop upgrade before using polymorphic references.");`);
  if (managed.some(f => f.authorizeLink))
    imports.push(`if (require("${corePath}/db/fieldPersistence").supportsJunctions !== true)
  throw Error("Run kimepop upgrade before using junctions.");`);
  if (managed.some(f => f.numbering && (f.numbering.gapless || f.numbering.reserveUntil || f.numbering.voidOn)))
    imports.push(`require("${corePath}/db/numberRegister"); // Tracked numbers require the upgraded core.`);
  const targets = [...new Set(managed.flatMap(f => f.targets || []))].map(key => {
    const target = spec.refTargets?.[key];
    if (!target) return "";
    const { idField, singular, camelSingular } = target.naming;
    const folder = (spec.modulesPath || "../../") + key + "/use-cases";
    return `    ${literal(key)}: { model: ${literal(camelSingular)}, read: ${literal(target.read)}, idField: ${literal(idField)},
      find: input => require(${literal(folder)})[${literal(camelSingular + "Services")}][${literal("find" + singular)}](input) },`;
  });
  const metadata = managed.length || conditions.length ? `  schema.$kimepop = {
    module: ${literal(spec.modulePath || spec.name)}, read: ${literal(spec.permissions.read)},${classified ? " entity: " + literal(naming.singular) + "," : ""}
    fields: ${literal(managed)},${conditions.length ? "\n    conditions: " + literal(conditions) + "," : ""}
    targets: {
${targets.join("\n")}
    }
  };\n` : "";
  const docs = require("../utils/documentOptions");
  const documents = docs.enabled(spec) ? `  if (require("${corePath}/builders/buildMakeRoutes").supportsDocumentRoutes !== true ||
      require("${corePath}/builders/buildMakeRepository").supportsDocumentRoutes !== true ||
      require("${corePath}/audit/durable").supportsDocumentRoutes !== true)
    throw Error("Upgrade the runtime before enabling document routes.");
  schema.$kimepopDocuments = {
    ...${literal({ ...docs.settings(spec), module:spec.modulePath || spec.name, read:spec.permissions.read,
      entity:naming.singular, permissions:spec.permissions })},
    authorize: (actor, record) => require("../policies").assertCanAccess${naming.singular}(actor, record),
    list: query => require("./validators").validateList${naming.plural}(query),
    find: params => require("./validators").validateFind${naming.singular}(params),
  };\n` : "";
  const scoped = spec.recordScope || spec.contextPolicy;
  const scopedReferences = scoped && (spec.refFields || []).map(ref => ({
    field: ref.name, model: spec.refTargets[ref.target].naming.camelSingular,
    onDelete: ref.onDelete, onArchive: ref.onArchive,
  }));
  const context = spec.contextPolicy ? `  if (require("${corePath}/builders/buildMakeRoutes").supportsContextPolicy !== true)
    throw Error("Run kimepop upgrade before enabling contextual access.");
` : "";
  const scope = scoped ? `${context}  if (require("${corePath}/builders/buildMakeRepository").supportsRecordScope !== true)
    throw Error("Run kimepop upgrade before enabling record access.");
  schema.$kimepopRecordScope = {
    mode: ${literal(spec.recordScope || "context")}, module: ${literal(spec.modulePath || spec.name)}, read: ${literal(spec.permissions.read)},
${spec.contextPolicy ? "    policy: " + literal(spec.contextPolicy) + ", entity: " + literal(naming.singular) + ",\n" : ""}    links: ${literal(scopedReferences)},
    authorize: (actor, record) => require("../policies").assertCanAccess${naming.singular}(actor, record),
  };\n` : "";
  const replay = spec.idempotencySeconds ? `  schema.$kimepopReplay = require("${corePath}/db/requestReplay").enable(schema, ${literal({
    module: spec.modulePath || spec.name, read: spec.permissions.read, seconds: spec.idempotencySeconds,
  })});\n` : "";
  const trash = spec.softDelete ? `  if (require("${corePath}/builders/buildMakeRepository").supportsTrash !== true ||
      require("${corePath}/events/eventEnvelope").supportsTrash !== true ||
      require("${corePath}/audit/durable").supportsTrash !== true ||
      typeof require("${corePath}/utils/removal").restore !== "function"${spec.statuses?.length ? ` ||
      require("${corePath}/utils/removal").preservesStatus !== true` : ""})
    throw new Error("Upgrade the runtime before enabling recoverable removal.");
  schema.$kimepopTrash = true;\n` : "";
  const claims = usesClaims(spec.workflowPolicy);
  const related = require("../utils/reviewProtection").usesWorkflowContext(spec.workflowPolicy, "@related.");
  const relatedGuard = related ? `  if (require("${corePath}/builders/buildMakeRepository").supportsRelatedStatus !== true ||
      require("${corePath}/utils/workflow").supportsRelatedStatus !== true ||
      typeof require("./references").relatedStatus !== "function")
    throw Error("Run kimepop upgrade and regenerate before using related statuses.");
` : "";
  const reviewGuard = claims ? `  if (require("${corePath}/builders/buildMakeRepository").supportsReviewerClaims !== true ||
      require("${corePath}/utils/workflow").supportsReviewerClaims !== true ||
      require("${corePath}/audit/durable").supportsReviewerClaims !== true)
    throw Error("Run kimepop upgrade before using reviewer claims.");
` : "";
  const delegationGuard = usesDelegation(spec.workflowPolicy)
    ? `  if (require("${corePath}/utils/workflow").supportsReviewerDelegation !== true ||
      require("${corePath}/audit/durable").supportsReviewerDelegation !== true)
    throw Error("Run kimepop upgrade before using review delegation.");
` : "";
  const decisionGuard = usesDecisions(spec.workflowPolicy)
    ? `  if (require("${corePath}/utils/workflow").supportsWorkflowDecisions !== true ||
      require("${corePath}/builders/buildMakeRepository").supportsWorkflowDecisions !== true ||
      require("${corePath}/audit/durable").supportsWorkflowDecisions !== true)
    throw Error("Run kimepop upgrade before using workflow decisions.");
` : "";
  const recoveryGuard = usesCompensation(spec.workflowPolicy)
    ? `  if (require("${corePath}/utils/workflow").supportsWorkflowCompensation !== true)
    throw Error("Run kimepop upgrade before using workflow compensation.");
` : "";
  const workflowEventGuard = usesWorkflowEvents(spec.workflowPolicy)
    ? `  if (require("${corePath}/utils/workflow").supportsWorkflowEvents !== true ||
      require("${corePath}/audit/durable").supportsWorkflowEvents !== true ||
      !require("${corePath}/audit/auditLog.model").auditLogSchema.path("workflowEvent") ||
      !require("${corePath}/audit/auditLog.model").auditLogSchema.path("workflowReceipt"))
    throw Error("Run kimepop upgrade before using workflow events.");
` : "";
  const reviewAccess = claims || related ? `, {${claims ? `
    read: ${literal(spec.permissions.read)}, change: ${literal(spec.permissions.changeStatus)},${usesDecisions(spec.workflowPolicy) ? `\n    statuses: ${literal(spec.statuses)},` : ""}
    authorize: (actor, record) => require("../policies").assertCanAccess${naming.singular}(actor, record),` : ""}${related ? `
    relatedStatus: require("./references").relatedStatus,` : ""}
  }` : "";
  const conditionalGuard = usesConditionalPermission(spec.workflowPolicy)
    ? `  if (require("${corePath}/utils/workflow").supportsConditionalPermission !== true${usesConditionalRelated(spec.workflowPolicy) ? ` ||
      require("${corePath}/utils/workflow").supportsConditionalRelated !== true` : ""})
    throw Error("Run kimepop upgrade before enforcing conditional permissions.");
` : "";
  const extensionGuard = usesDeadlineExtension(spec.workflowPolicy)
    ? `  if (require("${corePath}/utils/workflow").supportsDeadlineExtension !== true)
    throw Error("Run kimepop upgrade before enforcing deadline extensions.");
` : "";
  const workflow = spec.workflowPolicy
    ? `${relatedGuard}${reviewGuard}${delegationGuard}${decisionGuard}${recoveryGuard}${workflowEventGuard}${extensionGuard}${conditionalGuard}  schema.$kimepopWorkflow = require("${corePath}/utils/workflow").bindWorkflow(${literal(spec.workflowPolicy)}, ${literal(Object.fromEntries(fields.map(f => [f.name, f.type])))}${reviewAccess});\n`
    : "";
  // A deadline worker reads this static declaration and the policy above.
  // It never imports application handlers or executes a module's source.
  const noticeGuard = spec.schedule?.notification
    ? `  if (require("${corePath}/jobs/deadlines").supportsNotifications !== true)
    throw Error("Run kimepop upgrade before using deadline notifications.");
` : "";
  const expiry = spec.schedule?.expireFrom && {
    path:spec.basePath, idField:naming.idField,
    policy:require("../templates/core/utils/workflow").policyFingerprint(spec.workflowPolicy),
  };
  const requireExpiry = expiry
    ? `  if (require("${corePath}/builders/buildMakeRepository").supportsExpiry !== true)
    throw Error("Run kimepop upgrade before enabling expiry.");
  require("${corePath}/jobs/expiry").register(schema.$kimepopSchedule);
` : "";
  const schedule = spec.schedule
    ? `${noticeGuard}  schema.$kimepopSchedule = ${literal({ key: spec.modulePath || spec.name, collection: naming.camelSingular, schedule: spec.schedule, ...(expiry && {expiry}) })};\n${requireExpiry}`
    : "";
  const parents = fields.filter(f => f.hierarchyDepth)
    .map(f => ({ field: f.name, depth: f.hierarchyDepth, restrictArchive: f.onArchive === "restrict" }));
  const hierarchy = parents.length ? `  if (require("${corePath}/builders/buildMakeRepository").supportsHierarchy !== true)
    throw Error("Run kimepop upgrade before using hierarchy depth checks.");
  schema.$kimepopHierarchy = {
    read: ${literal(spec.permissions.read)}, parents: ${literal(parents)},
    authorize: (actor, record) => require("../policies").assertCanAccess${naming.singular}(actor, record),
  };\n` : "";
  // Do not infer outbound access from Mongoose's schema paths. Internal
  // bookkeeping and protected values must never enter a delivery payload.
  const publicFields = fields.filter(f => !f.internal && !f.inputOnly && !f.classification &&
    !f.array && !f.readPermission && !f.visibleWhen &&
    !["secret","encrypted","actor","object","attachment","file","image","document"].includes(f.type));
  const integration = {
    module: spec.modulePath || spec.name,
    read: [naming.idField, ...publicFields.map(f => f.name)],
    write: publicFields.filter(f => !f.writePermission && !f.computed && !f.copyOf && f.type !== "sequence").map(f => f.name),
  };
  const relational = spec.storage
    ? `  schema.$kimepopRelational = ${literal(require("../utils/relational").layout(spec))};\n`
    : "";
  const domainFields = fields.length
    ? fields.map(fieldDefinition).join("\n")
    : "  // No domain fields declared yet — add them to the spec.";

  return `${imports.join("\n")}

const ${naming.camelSingular}Fields = {
  ...baseFields({
    idField: ${JSON.stringify(naming.idField)},
    statuses: ${statuses ? JSON.stringify(statuses) : "null"},
    initialStatus: ${initialStatus ? JSON.stringify(initialStatus) : "null"},
  }),

  /* ---------- domain fields ---------- */
${domainFields}
};

/** Applies the §7.6 index set plus every index declared in the spec. */
function apply${naming.singular}Indexes(schema) {
  schema.$kimepopIntegration = ${literal(integration)};
${relational}${metadata}${scope}${documents}${trash}${workflow}${schedule}${hierarchy}  applyBaseIndexes(schema, { hasStatus: ${Boolean(statuses)} });
${replay}${schemaLevelIndexes(spec)
  .flatMap(renderIndex)
  .map((line) => `  ${line}`)
  .join("\n")}
  return schema;
}

module.exports = {
  ${naming.camelSingular}Fields,
  apply${naming.singular}Indexes,
  ${naming.camelSingular}SchemaOptions: baseSchemaOptions,
};
`;
}

module.exports = { generateSchema, modelIndexes, indexName, indexNameCollisions };
