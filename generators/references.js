const { corePaths } = require("../utils/modulePaths");
const { SYNC_EVENT_KEYS, hasCopySync } = require("../utils/references");
const { ACTION_EVENTS } = require("./events");

/**
 * The three derived files that make a relation between modules real
 * (design §2):
 *
 *   `_generated/references.js`   — what this module's refs must satisfy
 *   `_generated/referencedBy.js` — what must not be deleted or archived
 *                                  while this module's records point at it
 *   `_generated/copySync.js`     — keeping this module's copied labels
 *                                  current when the target changes
 *
 * All three reach other modules through getters, never at load: a target
 * that refers back (a project with a `lead` task) would otherwise deadlock
 * on a circular require the first time either module was loaded.
 */

const json = (value) => JSON.stringify(value);

/** A module's paths, defaulting to a top-level module (the generators' own tests). */
function pathsOf(spec) {
  const defaults = corePaths(0);
  return {
    corePath: spec.corePath || defaults.corePath,
    modulesPath: spec.modulesPath || defaults.modulesPath,
  };
}

/** How this module's `_generated/` reaches another module's folder. */
function moduleRequire(spec, target, folder) {
  const { modulesPath } = pathsOf(spec);
  return spec.modulePath === target
    ? `../${folder}`
    : `${modulesPath}${target}/${folder}`;
}

/** `get "project"() { return require(...).projectRepository; },` */
function repositoryGetter(spec, target, naming) {
  return `  get ${json(target)}() { return require(${json(
    moduleRequire(spec, target, "repositories")
  )}).${naming.camelSingular}Repository; },`;
}

const banner = (spec, what) => `/**
 * ${what} for the ${spec.naming.singular} module (design §2).
 * Derived from the spec — do not edit.
 */`;

/* ---------- references.js ---------- */

/**
 * Bounded parent and junction references run inside the audited write transaction.
 * Resolving them earlier here would expose existence before the access check.
 */
function checkedRefs(spec) {
  return (spec.refFields || []).filter((ref) => ref.check && !ref.hierarchyDepth && !ref.authorizeLink);
}

/**
 * Whether this module's `resolveReferences` can do anything — one checked
 * ref is enough, and a copy only ever sits on a checked ref. The use-case,
 * action and barrel generators ask here rather than each deciding for
 * itself, so a module with no relations keeps the code it had (CLAUDE.md —
 * one derivation, one place).
 */
function hasReferenceChecks(spec) {
  return checkedRefs(spec).length > 0;
}

/**
 * Whether this module's `assertNotReferenced` can refuse anything: some
 * other module's ref restricts either the delete or the archive. Entries
 * that allow both are counted by nothing, so the call would be dead code.
 */
function hasReferenceGuards(spec) {
  return (spec.referencedBy || []).some(
    (entry) => entry.onDelete === "restrict" || entry.onArchive === "restrict"
  );
}

/**
 * What each target must return for the checks and copies that read it: its
 * id, its lifecycle fields, every copy source and every `within` partner
 * field. An inclusion projection, so nothing else leaves the database.
 */
function projectionFor(refs, target) {
  const fields = new Set([target.naming.idField, "status", "isArchived"]);
  if (refs.some((ref) => ref.mode === "sync")) fields.add("version");
  for (const ref of refs) {
    for (const { source } of ref.copy || []) fields.add(source);
    if (ref.within) fields.add(ref.within);
  }
  return Object.fromEntries([...fields].map((name) => [name, 1]));
}

function generateReferences(spec) {
  const refs = checkedRefs(spec);
  const { corePath } = pathsOf(spec);

  if (!hasReferenceChecks(spec)) {
    const reason = spec.refFields?.some(ref => ref.authorizeLink)
      ? "Junction references are authorized inside the audited write transaction.\n// No early lookup or copy is permitted."
      : spec.refFields?.some(ref => ref.hierarchyDepth)
      ? "Bounded parent checks run inside the audited write transaction.\n// No early lookup or copy is permitted."
      : "This module declares no reference fields, so there is nothing to check and\n// no copies to compute.";
    return `${banner(spec, "Reference checks")}
//
// ${reason} The functions still exist (with the same contract) so
// every use case can call them unconditionally.

async function resolveReferences() {
  return {};
}

async function resolveReferencesMany(items = []) {
  return (items || []).map(() => ({}));
}

module.exports = { resolveReferences, resolveReferencesMany };
`;
  }

  const targets = [...new Set(refs.map((ref) => ref.target))];
  const related = spec.workflowPolicy
    ? require("../gui/web/domain.mjs").workflowRelatedFields(spec.workflowPolicy) : new Set();
  const restricted = (ref) => Boolean(ref.refStatus?.length || ref.within || related.has(ref.name));
  const guarded = refs.some(restricted);
  const getters = targets
    .map((target) => repositoryGetter(spec, target, spec.refTargets[target].naming))
    .join("\n");

  const targetEntries = targets
    .map((target) => {
      const entry = spec.refTargets[target];
      const mine = refs.filter((ref) => ref.target === target);
      let detail = "";
      if (mine.some(restricted) && entry.actions?.includes("find") && entry.read) {
        const partners = entry.fields
          .filter((f) => mine.some((ref) => ref.within === f.name) && !f.internal && !f.inputOnly &&
            !f.classification && !f.readPermission && !f.mask && !f.visibleWhen)
          .map((f) => f.name);
        detail = `, read: ${json(entry.read)}, partners: ${json(partners)},
    authorize: (actor, row) => require(${json(moduleRequire(spec, target, "policies"))}).assertCanAccess${entry.naming.singular}(actor, row)`;
      }
      return `  ${json(target)}: { idField: ${json(entry.naming.idField)}, projection: ${json(
        projectionFor(mine, entry)
      )}${detail} },`;
    })
    .join("\n");

  const refEntries = refs
    .map(
      (ref) =>
        `  { field: ${json(ref.name)}, target: ${json(ref.target)}, array: ${Boolean(
          ref.array
        )}, status: ${json(ref.refStatus)}, within: ${json(ref.within)}, copy: ${json(
          // Only a single ref can have copies (utils/spec.js refuses `copy`
          // on an array ref: a list of references has no one record whose
          // label to take).
          (ref.copy || []).map(({ local, source }) => ({ local, source }))
        )}, sync: ${ref.mode === "sync"} },`
    )
    .join("\n");

  return `${banner(spec, "Reference checks")}
const { BusinessRuleError } = require(${json(corePath)});

// Read on first use, never at load: a target that refers back to this module
// would otherwise deadlock on a circular require.
const repositories = {
${getters}
};

const TARGETS = {
${targetEntries}
};

const REFS = [
${refEntries}
];

const isId = (value) => typeof value === "string" && value !== "";
// Values are ids, arrays of ids and (for \`within\`) plain scalars, so a
// structural comparison is both enough and cheap.
const same = (a, b) => a === b || JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** The value a record carries for \`field\` once this write is applied. */
function valueOf(next, previous, field) {
  const value = next ? next[field] : undefined;
  return value === undefined && previous ? previous[field] : value;
}

function idsOf(ref, value) {
  if (ref.array) return (Array.isArray(value) ? value : []).filter(isId);
  return isId(value) ? [value] : [];
}

/** A reference nobody set, or one a write is deliberately clearing. */
const isUnset = (value) => value === undefined || value === null || value === "";

/**
 * A value that is present but is not what a reference holds: a number, an
 * object, a list with a non-id in it. Whatever produced it — a hook writing
 * \`changes.client = 123\` — is wrong, and silently reading it as "the
 * reference was cleared" would null the copies and let the write through.
 */
function isMalformed(ref, value) {
  if (isUnset(value)) return false;
  return ref.array ? !Array.isArray(value) || !value.every(isId) : !isId(value);
}

/**
 * Which refs this write has to check, and with which ids (design §2): a ref
 * whose value changed, a ref set on a new record, and a ref whose \`within\`
 * partner moved — the target that was inside the old partner need not be
 * inside the new one.
 *
 * An array ref normally only checks the ids the write adds: the ids already
 * stored were checked when they were added, and re-checking them would refuse
 * an unrelated edit because some other target has since been archived. The
 * exception is a \`within\` partner that moved — then every stored id is
 * checked again, because a target that was inside the old partner need not be
 * inside the new one.
 */
function planFor(next, previous) {
  const plan = [];
  for (const ref of REFS) {
    const value = valueOf(next, previous, ref.field);
    const before = previous ? previous[ref.field] : undefined;
    const ids = idsOf(ref, value);
    // On create, only a ref that is actually set is considered: an unset one
    // has nothing to check and nothing to copy. "Set" is judged on the value,
    // not on the ids it yields — a malformed value yields none, and must be
    // refused rather than pass for an absent reference.
    const changed = previous ? !same(value, before) : !isUnset(value);
    const partnerMoved =
      Boolean(ref.within) &&
      Boolean(previous) &&
      !same(valueOf(next, previous, ref.within), previous[ref.within]);
    if (!changed && !partnerMoved) continue;
    const addedOnly = ref.array && Boolean(previous) && !partnerMoved;
    plan.push({
      ref,
      value,
      ids: addedOnly ? ids.filter((id) => !idsOf(ref, before).includes(id)) : ids,
      within: ref.within ? valueOf(next, previous, ref.within) ?? null : null,
    });
  }
  return plan;
}

/** One query per target module, however many refs and items need it. */
async function load(plan, session, repos) {
  const wanted = new Map();
  for (const entry of plan) {
    if (!entry.ids.length) continue;
    const ids = wanted.get(entry.ref.target) || [];
    ids.push(...entry.ids);
    wanted.set(entry.ref.target, ids);
  }

  const found = new Map();
  for (const [target, ids] of wanted) {
    const { idField, projection } = TARGETS[target];
    const records = await repos[target].findByIds([...new Set(ids)], {
      includeArchived: false,
      projection,
      session,
    });
    found.set(target, new Map((records || []).map((record) => [record[idField], record])));
  }
  return found;
}

function refuse(message, field, suffix) {
  return new BusinessRuleError(\`\${message}\${suffix}\`, [field]);
}${guarded ? `

// A valid link does not require read access. On a failed condition, a
// projected batch row is insufficient for authored record policies. Load
// the normal lookup shape and confirm the detail still matches it.
async function permittedDetail(ref, id, key, repos, session, expected) {
  const target = TARGETS[ref.target];
  if (!target.read || (key !== "status" && !target.partners.includes(key))) return false;
  try {
    const principal = require(${json(corePath + "/db/fieldPersistence")}).principals.getStore();
    if (!principal?.actor?.userId || !Array.isArray(principal.permissions)) return false;
    const granted = principal.workflowPrincipal?.type === "service"
      ? principal.permissions.includes(target.read)
      : require(${json(corePath + "/utils/authorize")}).hasPermission(principal.permissions, target.read);
    if (!granted) return false;
    const lookup = () => repos[ref.target].findById(id, { includeArchived: false, session });
    const current = principal.recordOperation
      ? await require(${json(corePath + "/db/fieldPersistence")}).readReference(lookup)
      : await lookup();
    if (!current || current.isArchived || current[target.idField] !== id) return false;
    const value = current[key];
    if (expected && !same(value, expected[key])) return false;
    // A policy can inspect the lookup, never supply or change the fact.
    // Preserve a detached view even in a minimal module loader.
    const view = typeof structuredClone === "function" ? structuredClone(current) : { ...current };
    return (await target.authorize(principal.actor, view)) === true ? { value } : false;
  } catch {
    // Never surface a lookup or policy exception containing private values.
    return false;
  }
}

async function mayExplain(ref, id, record, key, repos, session) {
  return !!(await permittedDetail(ref, id, key, repos, session, record));
}` : ""}${related.size ? `

// Only checked scalar links named in this module's rules are resolvable.
// Use the normal scoped repository and the same read grant and policy used
// for reference details. Never expose a target record or an error payload.
async function relatedStatus(field, id, session) {
  if (!session || !${json([...related])}.includes(field)) return;
  const ref = REFS.find(r => r.field === field);
  if (!ref || ref.array || !isId(id)) return;
  const detail = await permittedDetail(ref, id, "status", repositories, session);
  return detail?.value;
}` : ""}

/** Applies the checks to one item's plan and returns its copy values. */
${guarded ? "async " : ""}function check(plan, found, suffix${guarded ? ", repos, session" : ""}) {
  const copies = {};
  for (const { ref, value, ids, within } of plan) {
    if (isMalformed(ref, value)) {
      throw refuse(\`\${ref.field} must be a string id\`, ref.field, suffix);
    }
    if (!ids.length) {
      // The ref was emptied: a copied label without its reference is a lie,
      // so it goes too.
      for (const { local } of ref.copy) copies[local] = null;
      if (ref.sync) (copies._copyVersions ||= {})[ref.field] = null;
      continue;
    }
    const records = found.get(ref.target);
    for (const id of ids) {
      const record = records && records.get(id);
      // Archived targets are not returned, so they read as missing — which
      // is what they are, for a record that is only now pointing at one.
${guarded ? `      const hidden = () => refuse(ref.field + " reference is unavailable", ref.field, suffix);
      if (!record && (ref.status || ref.within)) throw hidden();
` : ""}      if (!record) throw refuse(\`\${ref.field} \${id} does not exist\`, ref.field, suffix);
      if (ref.status && !ref.status.includes(record.status)) {
${guarded ? `        if (!(await mayExplain(ref, id, record, "status", repos, session))) throw hidden();
` : ""}        throw refuse(
          \`\${ref.field} \${id} must be \${ref.status.join(" or ")} (is \${record.status})\`,
          ref.field,
          suffix
        );
      }
      if (ref.within) {
        const actual = record[ref.within] ?? null;
        if (!same(actual, within)) {
${guarded ? `          if (!(await mayExplain(ref, id, record, ref.within, repos, session))) throw hidden();
` : ""}          throw refuse(
            \`\${ref.field} \${id} belongs to \${ref.within} \${actual}, not \${within}\`,
            ref.field,
            suffix
          );
        }
      }
      for (const { local, source } of ref.copy) copies[local] = record[source] ?? null;
      if (ref.sync) {
        (copies._copyVersions ||= {})[ref.field] = { targetId: id, version: record.version ?? 1 };
      }
    }
  }
  return copies;
}

/**
 * Checks the references one write carries and returns the copy fields it
 * must store. \`previous\` is the stored record (null on create); \`next\` is
 * the record as it will be, so a field the write leaves alone is not
 * mistaken for one it clears.
 *
 * \`repositories\` overrides the target repositories above, keyed by module
 * path. Nothing in the application passes it — the derived test in
 * tests/_generated/references.test.js does, so these checks can be driven
 * with in-memory records instead of a database.
 */
async function resolveReferences({
  next,
  previous = null,
  session = null,
  repositories: overrides = null,
} = {}) {
  const plan = planFor(next || {}, previous);
  return check(plan, await load(plan, session, overrides || repositories), ""${guarded ? ", overrides || repositories, session" : ""});
}

/** The same checks for a bulk create: one query per target for all items. */
async function resolveReferencesMany(
  items = [],
  { session = null, repositories: overrides = null } = {}
) {
  const plans = (items || []).map((next) => planFor(next || {}, null));
  const found = await load(plans.flat(), session, overrides || repositories);
${guarded ? `  const results = [];
  for (const [index, plan] of plans.entries()) {
    results.push(await check(plan, found, \` (item \${index})\`, overrides || repositories, session));
  }
  return results;` : `  return plans.map((plan, index) => check(plan, found, \` (item \${index})\`));`}
}

module.exports = { resolveReferences, resolveReferencesMany${related.size ? ", relatedStatus" : ""} };
`;
}

/* ---------- referencedBy.js ---------- */

/**
 * How a referring module is named in a refusal: its plural, qualified by the
 * field when the same module points at this one from more than one field
 * ("3 tasks (project), 1 tasks (reviewedProject)").
 */
function labelsFor(entries) {
  const counts = new Map();
  for (const entry of entries) counts.set(entry.module, (counts.get(entry.module) || 0) + 1);
  return entries.map((entry) => {
    const plural = entry.moduleNaming.camelPlural;
    return counts.get(entry.module) > 1 ? `${plural} (${entry.field})` : plural;
  });
}

function generateReferencedBy(spec) {
  const entries = spec.referencedBy || [];
  const { corePath } = pathsOf(spec);

  if (!entries.length) {
    return `${banner(spec, "Referenced-by guards")}
//
// Nothing in this project refers to a ${spec.naming.camelSingular}, so nothing can be
// holding one back. The function still exists (with the same contract) so
// the archive and delete use cases can call it unconditionally.

async function assertNotReferenced() {}

module.exports = { assertNotReferenced };
`;
  }

  const labels = labelsFor(entries);
  const junctions = entries.some(entry => entry.authorizeLink);
  const getters = [...new Map(entries.map((entry) => [entry.module, entry])).values()]
    .map((entry) => repositoryGetter(spec, entry.module, entry.moduleNaming))
    .join("\n");

  const list = entries
    .map(
      (entry, index) =>
        `  { module: ${json(entry.module)}, field: ${json(entry.field)}, label: ${json(
          labels[index]
        )}, onDelete: ${json(entry.onDelete)}, onArchive: ${json(entry.onArchive)}${entry.authorizeLink ? ", authorizeLink: true" : ""} },`
    )
    .join("\n");

  return `${banner(spec, "Referenced-by guards")}
const { BusinessRuleError } = require(${json(corePath)});

// Read on first use, never at load (see _generated/references.js).
const repositories = {
${getters}
};

const ENTRIES = [
${list}
];

/**
 * Refuses a hard delete (\`operation: "delete"\`) or an archive
 * (\`operation: "archive"\`) while other modules' records still refer to this
 * one, per each ref's \`onDelete\`/\`onArchive\` (design §2).
 *
 * A delete counts archived referrers too — the record would be gone for them
 * as well — while an archive only counts live ones. The counts join the
 * caller's transaction when it has one.
 *
 * \`repositories\` overrides the referring repositories above, keyed by module
 * path. Nothing in the application passes it — the derived test in
 * tests/_generated/references.test.js does, so this guard can be driven with
 * in-memory counts instead of a database.
 */
async function assertNotReferenced({
  id,
  operation,
  session = null,
  repositories: overrides = null,
} = {}) {
  if (operation !== "delete" && operation !== "archive") {
    throw new Error(
      \`assertNotReferenced: operation must be "delete" or "archive", got \${String(operation)}\`
    );
  }
  if (typeof id !== "string" || !id) return;

  const restriction = operation === "delete" ? "onDelete" : "onArchive";
  const repos = overrides || repositories;
  const holding = [];${junctions ? "\n  let linked = false;" : ""}
  for (const entry of ENTRIES) {
    if (entry[restriction] !== "restrict") continue;
    // An array ref stores ids in an array; the same filter matches membership.
    const count = await repos[entry.module].countWhere(
      { [entry.field]: id },
      { includeArchived: operation === "delete", session${entries.some(entry => entry.scoped) ? ", guardDependency: true" : ""} }
    );
    ${junctions ? "if (count > 0 && entry.authorizeLink) linked = true;\n    else " : ""}if (count > 0) holding.push(\`\${count} \${entry.label}\`);
  }

  ${junctions ? 'if (linked) throw new BusinessRuleError("Record still has dependent references.");\n  ' : ""}if (holding.length) {
    throw new BusinessRuleError(
      \`${spec.naming.camelSingular} \${id} is referenced by \${holding.join(", ")}\`
    );
  }
}

module.exports = { assertNotReferenced };
`;
}

/* ---------- copySync.js ---------- */

/**
 * Event keys a copied label cannot depend on: a create carries no earlier
 * value to have changed, a bulk event carries no single record, an archive,
 * restore or delete does not change the copied fields, and COPIES_SYNCED is
 * this mechanism's own event. Everything else the target publishes — its
 * UPDATED, its STATUS_CHANGED and every custom action's event — can.
 */
const NON_SYNC_EVENT_KEYS = Object.freeze([
  ...Object.values(ACTION_EVENTS)
    .flat()
    .filter(Boolean)
    .filter((key) => !SYNC_EVENT_KEYS.includes(key)),
  "COPIES_SYNCED",
]);

function generateCopySync(spec) {
  const syncs = (spec.refFields || []).filter((ref) => ref.mode === "sync");
  const { corePath } = pathsOf(spec);
  const c = spec.naming.camelSingular;

  if (!hasCopySync(spec)) {
    return `${banner(spec, "Copy sync subscriptions")}
//
// No ref on this module declares mode: "sync", so nothing here follows
// another module's changes. Copies (if any) are written when the reference
// is set, by _generated/references.js.

module.exports = { subscriptions: Object.freeze([]) };
`;
  }

  const entries = syncs
    .map(
      (ref) =>
        `  {
    field: ${json(ref.name)},
    target: ${json(ref.target)},
    targetIdField: ${json(spec.refTargets[ref.target].naming.idField)},
    copy: ${json(ref.copy.map(({ local, source }) => ({ local, source })))},
    events: () => require(${json(moduleRequire(spec, ref.target, "events"))}).${
      spec.refTargets[ref.target].naming.singular
    }Events,
  },`
    )
    .join("\n");

  return `${banner(spec, "Copy sync subscriptions")}
const { eventsHandler, makeEvent } = require(${json(corePath)});

// Read on first use, never at load (see _generated/references.js).
const repositories = {
  get ${c}Repository() { return require("../repositories").${c}Repository; },
};
const ownEvents = () => require("../events").${spec.naming.singular}Events;

const SYNCS = [
${entries}
];

// Event keys that cannot have changed a copied field.
const NON_SYNC_EVENT_KEYS = ${json(NON_SYNC_EVENT_KEYS)};

const same = (a, b) => a === b || JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** The target's events that may carry a change to a copied field. */
function eventNamesFor(sync) {
  return [
    ...new Set(
      Object.entries(sync.events())
        .filter(([key]) => !NON_SYNC_EVENT_KEYS.includes(key))
        .map(([, name]) => name)
    ),
  ];
}

/**
 * Rewrites this module's copies of one target record (design §2).
 *
 * The write never touches \`version\`: refreshing a denormalised label is not
 * an edit, and moving the version would 409 a user mid-edit over a change
 * they never made. COPIES_SYNCED is published only when rows actually
 * changed, so an unrelated update is not audited as a sync.
 *
 * The handler dispatcher calls \`handle(event)\`; the second argument
 * overrides this module's repository, keyed as below. Only the derived test
 * in tests/_generated/references.test.js passes it, so the sync can be
 * driven with an in-memory repository instead of a database.
 */
function handlerFor(sync) {
  return async function syncCopies(event, { repositories: overrides = null } = {}) {
    const entity = event && event.entity;
    if (!entity || typeof entity !== "object" || Array.isArray(entity)) return;
    const targetId = entity[sync.targetIdField];
    if (typeof targetId !== "string" || !targetId) return;

    const previous = event.previous || null;
    if (previous && sync.copy.every(({ source }) => same(previous[source], entity[source]))) {
      return;
    }

    const set = Object.fromEntries(
      sync.copy.map(({ local, source }) => [local, entity[source] ?? null])
    );
    const { count } = await (overrides || repositories).${c}Repository.syncCopies(
      { [sync.field]: targetId },
      set,
      { source: { field: sync.field, targetId, version: entity.version } }
    );
    if (!count) return;

    const { COPIES_SYNCED } = ownEvents();
    eventsHandler.publish(
      COPIES_SYNCED,
      makeEvent({
        eventName: COPIES_SYNCED,
        actor: event.actor || null,
        entity: null,
        metadata: { field: sync.field, targetId, count },
        correlationId: event.correlationId || null,
      })
    );
  };
}

// Built on first read so the target's event constants are required only when
// the handlers are wired, never while this module is still loading.
//
// A target that publishes no event a copied field could have changed in — no
// update, no changeStatus, no custom action — contributes no subscription,
// and the ref is a snapshot in practice. \`kimepop doctor\` reports that; each
// entry names its \`field\` so the derived test can tell which ref a handler
// belongs to rather than counting on position.
let subscriptions = null;

module.exports = {
  get subscriptions() {
    if (!subscriptions) {
      subscriptions = Object.freeze(
        SYNCS.flatMap((sync) => {
          const handle = handlerFor(sync);
          return eventNamesFor(sync).map((eventName) => ({
            eventName,
            field: sync.field,
            handle,
          }));
        })
      );
    }
    return subscriptions;
  },
};
`;
}

module.exports = {
  generateReferences,
  generateReferencedBy,
  generateCopySync,
  hasReferenceChecks,
  hasReferenceGuards,
  // The derived reference test builds the exact refusal message it expects,
  // so the labels must come from here rather than be re-derived there
  // (CLAUDE.md — one derivation, one place).
  referencedByLabels: labelsFor,
};
