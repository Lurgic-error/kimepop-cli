// Read static settings only. Keep extended specs in place, especially custom
// actions containing literal values or scope-specific permissions.
const path = require("node:path");
const { isDeepStrictEqual: same } = require("node:util");
const { UserError } = require("../utils/project");
const { hashContent } = require("../utils/state");
const { usesClaims } = require("../utils/reviewProtection");
const { normalizeEntityName } = require("../templates/core/utils/inflection");
const { validateBehavior, validateWorkflowPolicy, validateScenarios, validateRuleLibrary, transitionsFor, projectionInput, responseShape, slug, permissionOf, documentColumn, nodePublicationActions } = require("./web/domain.mjs");
const standard = ["find", "list", "create", "update", "archive", "restore", "delete", "changeStatus"];
const own = (obj, key) => Object.hasOwn(obj, key);
const options = (value, keys) =>
  value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).every((key) => keys.includes(key));
const permission = (p) => typeof p === "string" && /^[a-zA-Z][a-zA-Z0-9_.-]*(:[a-zA-Z0-9_.-]+)+$/.test(p);
const restricted = (f) =>
  f &&
  (f.internal ||
    f.inputOnly ||
    f.classification ||
    f.readPermission ||
    f.writePermission ||
    f.visibleWhen ||
    f.mask ||
    f.parent);
const list = (x) => (Array.isArray(x) ? x : [x]);
const sameOrder = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const writable = (f) =>
  f &&
  !restricted(f) &&
  !f.computed &&
  !f.immutable &&
  !f.array &&
  !f.mutableWhen &&
  !f.requiredWhen &&
  f.updatable !== false &&
  [
    "string",
    "enum",
    "text",
    "number",
    "integer",
    "boolean",
    "date",
    "dateOnly",
    "timestamp",
    "email",
    "phone",
    "url",
    "uuid",
  ].includes(f.type);
function simpleAssignment(spec, key, value, input) {
  const f = spec.fields[key];
  if (!writable(f)) return false;
  if (f.type === "enum") {
    if (!Array.isArray(f.values)) return false;
    if (options(value, ["literal"])) return f.values.includes(value.literal);
    if (typeof value !== "string" || !value.startsWith("input.")) return false;
    const declared = input[value.slice(6)];
    return declared?.type === "enum" && same(declared.values, f.values);
  }
  if (value === "now") return f.type === "date";
  if (typeof value === "number") return ["number", "integer"].includes(f.type) && Number.isFinite(value);
  if (typeof value === "boolean") return f.type === "boolean";
  return typeof value === "string" && value.startsWith("input.") && input[value.slice(6)]?.type === f.type;
}
function responseHandler(name, a) {
  return (
    !a.builtin &&
    !a.async &&
    ["query", "collection"].includes(a.target) &&
    permission(a.permission) &&
    /^[a-z][a-zA-Z0-9]{0,62}$/.test(name) &&
    !(name in Object.prototype)
  );
}
// Recognize only the exact runtime preset. Hand-written actions may include
// policy, inputs or a different event and must remain owned by the source.
const publicationActions = {
  publish: { method: "", path: "", from: ["draft"], to: ["published"], event: "PUBLISHED" },
  unpublish: { method: "", path: "", from: ["published"], to: ["draft"], event: "UNPUBLISHED" },
};
const documentKeys = ["files", "publication", "unarchive", "exportFields"];
const isManagedFile = f => ["file", "image", "document"].includes(f.type);

function describeBehavior(spec, m, design) {
  const locked = [],
    behavior = {};
  const locks = Object.entries(spec.fields || {})
    .filter(
      ([, f]) => restricted(f) || f.immutable || f.mutableWhen || f.requiredWhen || f.updatable === false,
    )
    .map(([name]) => name);
  if (locks.length) m.lockedAssignments = locks;
  const privateIndexes = Object.keys(spec.fields || {}).filter(
    (name) => restricted(spec.fields[name]) || spec.fields[name].copyOf,
  );
  if (privateIndexes.length) m.lockedIndexes = privateIndexes;
  for (const [key, prop] of [
    ["lockedColumns", "inList"],
    ["lockedFilters", "filterable"],
  ]) {
    const excluded = Object.keys(spec.fields || {}).filter((name) => spec.fields[name][prop] === false);
    if (excluded.length) m[key] = excluded;
  }
  const states = m.statuses;
  const node = design?.runtime === "node";
  const publication = spec.lockPublished === true && (node || design?.runtime === "go") &&
    Object.entries(node ? nodePublicationActions() : publicationActions)
      .every(([key, preset]) => same(spec.customActions?.[key], preset));
  const defaults = standard.filter((a) => a !== "changeStatus" || states.length);
  const full = Object.fromEntries(states.map((s) => [s, states.filter((t) => t !== s)]));
  if (spec.existingTable) behavior.existingTable = structuredClone(spec.existingTable);
  if (spec.storage === "relational") behavior.storage = spec.storage;
  if (spec.recordScope) behavior.recordScope=spec.recordScope;
  if (spec.softDelete === true) behavior.softDelete=true;
  if (spec.contextPolicy) behavior.contextPolicy=structuredClone(spec.contextPolicy);
  if (spec.release) behavior.release = structuredClone(spec.release);
  if (spec.schedule) behavior.schedule = structuredClone(spec.schedule);
  if (spec.portal) behavior.portal = structuredClone(spec.portal);
  if (spec.auditTrail === true) behavior.auditTrail = true;
  if (spec.initialStatus && spec.initialStatus !== states[0]) behavior.initialStatus = spec.initialStatus;
  if (spec.transitions && Object.keys(spec.transitions).length && !same(spec.transitions, full)) {
    behavior.transitions = Object.fromEntries(states.map((s) => [s, spec.transitions[s] || []]));
  }
  if (spec.managedStatuses?.length || spec.lockPublished) locked.push("workflow");
  if (spec.basePath) {
    if (
      /^[a-z0-9]+(-[a-z0-9]+)*$/.test(spec.basePath) &&
      spec.basePath.length <= 63 &&
      !["lookup", "archive", "restore", "bulk", "status"].includes(spec.basePath)
    )
      behavior.basePath = spec.basePath;
    else locked.push("endpoints");
  }
  if (spec.bulk === false) behavior.bulk = false;
  if (spec.actions && !same(spec.actions, defaults)) {
    if (spec.actions.length && spec.actions.every((op) => standard.includes(op))) {
      behavior.actions = [...spec.actions];
    } else {
      // The service can expose only authored handlers. Never replace a closed
      // or unsupported allowlist with generated CRUD on a fresh download.
      behavior.actions = [];
      behavior.bulk = false;
      locked.push("endpoints");
    }
  }
  if (spec.permissions) {
    if (
      options(spec.permissions, [
        "read",
        "create",
        "update",
        "archive",
        "restore",
        "changeStatus",
        "delete",
      ]) &&
      Object.values(spec.permissions).every(permission)
    )
      behavior.permissions = spec.permissions;
    else locked.push("permissions", "endpoints");
  }
  if (spec.indexes?.length) {
    // Protect extended index declarations during unrelated edits.
    const driver =
      design && design.runtime + ":" + (design.runtime === "go" ? design.database : design.nodeDatabase);
    const visible = m.fields.filter((f) => own(spec.fields, f.name) && !privateIndexes.includes(f.name));
    try {
      validateBehavior({ fields: visible, behavior: { indexes: spec.indexes } }, driver);
      behavior.indexes = spec.indexes;
    } catch {
      locked.push("indexes");
    }
  }
  const computed = Object.fromEntries(
    Object.entries(spec.fields || {})
      .filter(([, f]) => f.computed)
      .map(([name, f]) => [name, f.computed]),
  );
  if (Object.keys(computed).length) {
    if (
      Object.entries(computed).every(
        ([name, c]) =>
          !locks.includes(name) &&
          options(c, ["op", "args", "version", "rounding", ...(c.op==="tierCharge"?["rate"]:[])]) &&
          Array.isArray(c.args) &&
          c.args.every((k) => own(spec.fields, k) && !restricted(spec.fields[k])),
      )
    )
      behavior.computed = computed;
    else locked.push("formulas");
  }
  if (spec.customActions && Object.keys(spec.customActions).length) {
    const actions = {};
    for (const [name, a] of Object.entries(spec.customActions)) {
      if (publication && own(publicationActions, name)) continue;
      if (
        a.builtin !== undefined &&
        options(a, [
          "target",
          "builtin",
          "permission",
          "event",
          "method",
          "path",
          ...(a.builtin === "records" ? ["projection"] : []),
        ]) &&
        permission(a.permission) &&
        ((["workflow", "transitions", "records"].includes(a.builtin) &&
          a.target === "query" &&
          a.method === "GET" &&
          !a.event &&
          (a.builtin === "records" || states.length)) ||
          (a.builtin === "publish" && a.target === "collection" && a.method === "POST" && a.event))
      ) {
        actions[name] = {
          ...a,
          path: a.path || name.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase(),
          from: [],
          to: [],
        };
        if (!a.event) delete actions[name].event;
        continue;
      }
      // Keep these in source, separate from designer-owned actions. Their
      // caller grants and route wiring are outside this patch's authority.
      if (responseHandler(name, a)) continue;
      const input = a.input || {},
        set = a.set || {},
        from = a.from ? list(a.from) : [],
        to = a.to ? list(a.to) : [];
      if (
        !options(a, ["target", "from", "to", "permission", "event", "method", "path", "input", "set", "replaySeconds"]) ||
        Object.keys(set).length > 16 ||
        Object.entries(input).some(
          ([key, f]) =>
            !options(
              f,
              f?.type === "enum"
                ? ["type", "required", "example", "values"]
                : ["type", "required", "example"],
            ) ||
            !f.required ||
            !Object.values(set).includes("input." + key),
        ) ||
        Object.entries(set).some(([key, value]) => !simpleAssignment(spec, key, value, input)) ||
        (a.target && a.target !== "record") ||
        (to.length === 0
          ? !Object.keys(set).length
          : !from.length || to.length !== 1 || to.includes(spec.initialStatus || states[0])) ||
        !permission(a.permission)
      ) {
        locked.push("actions", "workflow");
        break;
      }
      actions[name] = {
        from,
        to,
        ...(Object.keys(input).length
          ? {
              input: Object.fromEntries(
                Object.entries(input).map(([key, f]) => [
                  key,
                  { type: f.type, required: true, ...(f.type === "enum" ? { values: f.values } : {}) },
                ]),
              ),
            }
          : {}),
        ...(Object.keys(set).length ? { set } : {}),
        ...(a.replaySeconds !== undefined ? {replaySeconds:a.replaySeconds} : {}),
        permission: a.permission,
        event: a.event,
        method: a.method || "PATCH",
        path: a.path || name.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase(),
      };
    }
    if (!locked.includes("actions") && Object.keys(actions).length) behavior.customActions = actions;
  }
  if (
    spec.iam ||
    spec.domain === "iam" ||
    spec.accessRules?.length ||
    ["user", "role", "permission", "session", "authentication", "credential", "account"].includes(
      m.name.toLowerCase(),
    )
  )
    locked.push("endpoints", "workflow", "actions", "permissions", "formulas", "indexes");
  else {
    for (const [name, a] of Object.entries(spec.customActions || {})) {
      if (!responseHandler(name, a)) continue;
      try {
        const output =
          a.output === undefined ? {} : responseShape(a.output, m.name.split("/").at(-1), privateIndexes);
        m.handlerResponses ??= {};
        m.handlerResponses[name] = {
          path: a.path || slug(name),
          method: (a.method || (a.target === "query" ? "GET" : "POST")).toUpperCase(),
          permission: a.permission,
          output,
        };
      } catch {
        // A richer source declaration must stay intact, including all constraints.
      }
    }
  }
  if (spec.workflowPolicy !== undefined || spec.scenarios !== undefined || spec.ruleLibrary !== undefined) {
    try {
      const visible = { ...m, behavior };
      validateWorkflowPolicy(visible, spec.workflowPolicy, transitionsFor(visible), spec.customActions, design?.runtime && design.runtime + ":");
      validateScenarios(visible, spec.scenarios, spec.workflowPolicy);
      validateRuleLibrary({ ...m, behavior:{...behavior, workflowPolicy:spec.workflowPolicy} },
        spec.ruleLibrary, design?.runtime && design.runtime + ":");
      if (!locked.includes("workflow")) {
        behavior.workflowPolicy = structuredClone(spec.workflowPolicy);
        if (spec.scenarios) behavior.scenarios = structuredClone(spec.scenarios);
        if (spec.ruleLibrary) behavior.ruleLibrary = structuredClone(spec.ruleLibrary);
      }
    } catch {
      // A protected fact or unrecognized policy stays in authored source.
      locked.push("workflow");
    }
  }
  // Mirror the portable projection for protected source, including IAM.
  // The same closed allowlist must compare equal on an unchanged round trip.
  if (locked.includes("endpoints") && behavior.actions === undefined) {
    behavior.actions = [];
    behavior.bulk = false;
  }
  if (spec.idempotencySeconds !== undefined && spec.idempotencySeconds !== 0) {
    const enabled = behavior.actions || defaults;
    if (design && ["postgres", "sqlite", "mysql", "mongodb"].includes(design.runtime === "go" ? design.database : design.nodeDatabase) &&
        !locked.includes("endpoints") && enabled.includes("find") &&
        (enabled.includes("create") || enabled.includes("update")) &&
        Number.isSafeInteger(spec.idempotencySeconds) && spec.idempotencySeconds >= 1 && spec.idempotencySeconds <= 2592000)
      behavior.idempotencySeconds = spec.idempotencySeconds;
    else locked.push("endpoints");
  }
  // Source naming overrides stay private to the generator. Expose only their
  // effective grants, so the map and the permission editor agree with the API.
  const leaf = m.name.split("/").at(-1);
  if ((spec.singular || (spec.name && spec.name !== leaf)) && !locked.includes("permissions")) {
    const entity = normalizeEntityName(spec.name || leaf, spec).camelSingular;
    if (entity !== normalizeEntityName(leaf).camelSingular) {
      const grants = (behavior.actions || defaults).map(permissionOf);
      if (grants.length) behavior.permissions = {
        ...Object.fromEntries(grants.map(op => [op, entity + ":" + op])),
        ...behavior.permissions,
      };
    }
  }
  if ((node || design?.runtime === "go") && !locked.includes("endpoints")) {
    const settings = {};
    if (spec.files === true && (node || !m.fields.some(isManagedFile))) settings.files = true;
    if (spec.unarchive === true) settings.unarchive = true;
    if (publication) settings.publication = true;
    if (spec.exportFields?.length) settings.exportFields = structuredClone(spec.exportFields);
    if (Object.keys(settings).length) {
      try {
        validateBehavior({ ...m, behavior: { ...behavior, ...settings } },
          node ? "node:" + design.nodeDatabase : "go:" + design.database);
        Object.assign(behavior, settings);
      } catch {
        locked.push("documents");
      }
    }
  }
  if (locked.length) m.lockedViews = [...new Set(locked)];
  if (Object.keys(behavior).length) m.behavior = behavior;
}

function patchBehavior(source, next, fields, retiredVersion) {
  const { mod, spec } = source;
  const node = source.rel?.endsWith(".spec.js");
  const old = mod.behavior || {},
    current = next.behavior || old;
  let changed = false;
  if (old.publication && !current.publication)
    throw new UserError("Keep the installed publication lock. Review existing published records in source.");
  if (old.files && !current.files && (node || !next.fields.some(isManagedFile)))
    throw new UserError("Keep record files enabled. Review stored file access in source.");
  if (documentKeys.some(key => !same(old[key], current[key])) && mod.lockedViews?.includes("documents"))
    throw new UserError("Review extended document settings in the source spec.");
  if (current.publication && !old.publication && (spec.lockPublished || spec.managedStatuses?.length ||
      mod.lockedViews?.some(k => ["workflow", "actions"].includes(k)) ||
      Object.keys(publicationActions).some(key => own(spec.customActions || {}, key))))
    throw new UserError("Keep the existing workflow and publish actions in source.");
  if (documentKeys.some(key => current[key] !== undefined)) {
    // Recheck against the original files. A reviewed request does not get
    // to remove disk-derived field locks by omitting browser metadata.
    const effective = {...next, behavior: current, lockedColumns: mod.lockedColumns, lockedIndexes: mod.lockedIndexes};
    try {
      validateBehavior(effective);
    } catch (error) {
      throw new UserError(error.message);
    }
    for (const name of current.exportFields || []) {
      const f = fields[name];
      if (!f || !documentColumn({...f, name}, effective) || f.computed?.virtual)
        throw new UserError("Choose public scalar export columns.");
    }
  }
  if (!same(mod.handlerResponses, next.handlerResponses)) {
    const original = mod.handlerResponses,
      proposed = next.handlerResponses;
    if (!original || !options(proposed, Object.keys(original)))
      throw new UserError("Only existing handler responses can be changed.");
    for (const [name, before] of Object.entries(original)) {
      const after = proposed[name];
      if (!after || !same({ ...after, output: before.output }, before))
        throw new UserError("Preserve the authored handler, path and permission for " + name + ".");
      if (same(after.output, before.output)) continue;
      try {
        spec.customActions[name].output = responseShape(
          after.output,
          mod.name.split("/").at(-1),
          mod.lockedIndexes,
        );
      } catch (error) {
        throw new UserError(error.message);
      }
      changed = true;
    }
  }
  if (old.recordScope && old.recordScope!==current.recordScope) throw new UserError("Review existing grants and authored policy before widening record access.");
  if (old.softDelete && !current.softDelete)
    throw new UserError("Restore records in trash and review a backup before disabling recoverable removal in source.");
  if (old.release && !same(old.release,current.release))
    throw new UserError("Keep the existing release policy. Review active grants and retirement in source.");
  if (!same(old.existingTable, current.existingTable) || old.storage !== current.storage)
    throw new UserError("Changing existing storage needs a reviewed migration and backup.");
  if (old.idempotencySeconds && (!Number.isSafeInteger(current.idempotencySeconds) ||
      current.idempotencySeconds < old.idempotencySeconds))
    throw new UserError("Keep the saved replay window or increase it. Review pending retries before shortening it in source.");
  if (old.auditTrail && !current.auditTrail)
    throw new UserError("Review existing audit access in the source spec.");
  if (old.workflowPolicy && !current.workflowPolicy)
    throw new UserError("Keep the workflow policy. Review retirement and outstanding decisions in source.");
  if (old.ruleLibrary?.releases?.some((item,index) => !same(item, current.ruleLibrary?.releases?.[index])))
    throw new UserError("Keep the published rule history. Publish an additional version instead of replacing one.");
  if (old.workflowPolicy && !same(old.workflowPolicy, current.workflowPolicy) &&
      !(current.workflowPolicy.version > old.workflowPolicy.version))
    throw new UserError("Increase the workflow policy version before changing review requirements.");
  if (old.schedule && !same(old.schedule, current.schedule) &&
      !(current.schedule?.version > old.schedule.version) &&
      !(current.schedule === undefined && Number.isSafeInteger(retiredVersion) && retiredVersion > 0 &&
        retiredVersion === old.schedule.version))
    throw new UserError("Cancel the previous checks in Jobs. Save changes as a newer deadline schedule.");
  if (old.contextPolicy && !same(old.contextPolicy, current.contextPolicy) &&
      !(current.contextPolicy?.version > old.contextPolicy.version))
    throw new UserError("Keep the context policy and increase its version before changing access.");
  if (current.workflowPolicy || current.contextPolicy || current.ruleLibrary) {
    try {
      validateBehavior({ ...next, lockedIndexes: mod.lockedIndexes, behavior: current });
    } catch (error) {
      throw new UserError(error.message);
    }
  }
  for (const [key, grant] of Object.entries(old.contextPolicy?.fields || {})) {
    if (!same(grant,current.contextPolicy?.fields?.[key])) throw new UserError("Keep existing field grants. Review changes in the source policy.");
  }
  for (const [key, grant] of Object.entries(current.contextPolicy?.fields || {})) {
    if (old.contextPolicy?.fields?.[key]) continue;
    const field=fields[key];
    if (!field || typeof field !== "object" || restricted(field) || field.default!==undefined || field.dynamicDefault || field.immutable || field.numbering ||
       field.computed || field.unique || field.parent || field.copyOf) throw new UserError("Choose an optional, unprotected field without defaults.");
    fields[key]={...field,classification:"restricted",readPermission:grant.read,writePermission:grant.write,...(grant.mask?{mask:grant.mask}:{})};
    spec.fields=fields;
  }
  const group = {
    files: "endpoints",
    publication: "endpoints",
    exportFields: "endpoints",
    unarchive: "endpoints",
    softDelete: "endpoints",
    recordScope: "permissions",
    contextPolicy: "permissions",
    release: "endpoints",
    scenarios: "workflow",
    ruleLibrary: "workflow",
    schedule: "workflow",
    portal: "endpoints",
    auditTrail: "endpoints",
    idempotencySeconds: "endpoints",
    actions: "endpoints",
    bulk: "endpoints",
    basePath: "endpoints",
    permissions: "permissions",
    transitions: "workflow",
    workflowPolicy: "workflow",
    initialStatus: "workflow",
    computed: "formulas",
    indexes: "indexes",
    customActions: "actions",
  };
  for (const [key, view] of Object.entries(group)) {
    if (sameOrder(old[key], current[key])) continue;
    if (mod.lockedViews?.includes(view))
      throw new UserError("Keep protected or extended rules in the source spec for " + mod.name + ".");
    changed = true;
    if (key === "publication") {
      spec.lockPublished = true;
      spec.customActions = { ...spec.customActions, ...(node ? nodePublicationActions() : structuredClone(publicationActions)) };
    } else if (key === "computed") {
      for (const name of Object.keys(old.computed || {})) {
        if (fields[name] && typeof fields[name] === "object") delete fields[name].computed;
      }
      for (const [name, rule] of Object.entries(current.computed || {})) {
        const before = old.computed?.[name];
        if (
          before &&
          !same(before, rule) &&
          (!Number.isSafeInteger(rule.version) || rule.version <= before.version)
        )
          throw new UserError("Increase the formula version for " + name + " before changing it.");
        if (
          mod.lockedAssignments?.includes(name) ||
          restricted(fields[name]) ||
          rule.args.some((arg) => restricted(fields[arg]))
        )
          throw new UserError("Formula inputs must be public.");
        if (typeof fields[name] === "string") throw new UserError("Expand the formula target in your spec.");
        fields[name].computed = rule;
      }
    } else if (key === "permissions" && current.permissions) {
      // Persist explicit edits only. Leave inferred defaults out of authored specs.
      const entries = Object.entries(current.permissions).filter(([op, value]) =>
        own(spec.permissions || {}, op) || old.permissions?.[op] !== value);
      if (entries.length) spec.permissions = Object.fromEntries(entries);
      else delete spec.permissions;
    } else if (current[key] !== undefined || key === "customActions") {
      if (
        key === "indexes" &&
        current.indexes.some((i) =>
          Object.keys(i.fields).some((k) => restricted(fields[k]) || fields[k]?.copyOf),
        )
      )
        throw new UserError("Choose public fields for indexes.");
      if (key === "customActions") {
        const changes = structuredClone(current[key] || {});
        const authored = Object.fromEntries(
          Object.entries(spec.customActions || {}).filter(([name]) => !own(old.customActions || {}, name)),
        );
        for (const [name, action] of Object.entries(changes)) {
          if (own(authored, name))
            throw new UserError("Choose a different name. " + name + " is an authored action.");
          if (own(spec.customActions || {}, name) && spec.customActions[name].builtin !== action.builtin)
            throw new UserError("Keep the action type or use a new action name.");
          if (action.builtin === "records") {
            // Use the restrictions derived from disk, even for an altered
            // client payload with every browser lock removed.
            try {
              const sourceFields = new Map(next.fields.map((f) => [f.name, f]));
              projectionInput(action.projection, sourceFields, current.actions || standard, mod);
            } catch (error) {
              throw new UserError(error.message);
            }
          }
          for (const field of Object.keys(action.set || {})) {
            if (!writable(fields[field])) throw new UserError("Action assignments require writable fields.");
          }
          for (const [field, decl] of Object.entries(action.input || {})) {
            const original = spec.customActions?.[name]?.input?.[field];
            if (original?.type === decl.type && original.example !== undefined)
              decl.example = original.example;
          }
          // Empty transition arrays mean the record keeps its current status.
          if (!action.to.length) delete action.to;
          if (!action.from.length) delete action.from;
        }
        spec[key] = { ...authored, ...changes };
      } else spec[key] = current[key];
    } else {
      if (key === "basePath" || key === "actions") throw new UserError("Set an explicit path and endpoints.");
      delete spec[key];
    }
  }
  return changed;
}

// A source edit involving the mounted endpoints is safe only if Kimepop
// still owns the files whose routing behavior needs to change.
function checkWiring(before, source, next) {
  const old = source.mod.behavior || {},
    current = next.behavior || old;
  const dir = path.posix.dirname(source.rel);
  const hashes = JSON.parse(before.files.get(".kimepop/state.json").data).authored || {};
  const unchanged = (file) => {
    const key = dir + "/" + file,
      entry = before.files.get(key);
    if (entry && hashes[key] !== hashContent(entry.data.toString()))
      throw new UserError("Review authored " + key + " before changing its API. No files were replaced.");
  };
  for (const name of Object.keys(current.customActions || {})) {
    if (
      !own(old.customActions || {}, name) &&
      before.files.has(dir + "/actions/" + name + "/" + name + ".hook.js")
    )
      throw new UserError("An authored action file already exists. Choose a new name or review the source.");
  }
  if (old.basePath !== current.basePath) unchanged("index.js");
  if (documentKeys.some(key => !same(old[key], current[key]))) {
    unchanged("index.js");
    const c = normalizeEntityName(source.spec.name,source.spec).camelSingular;
    unchanged("routes/" + c + "Routes.js");
    if (current.publication && !old.publication && [...before.files.keys()].some(key =>
      key.startsWith(dir + "/actions/publish/") || key.startsWith(dir + "/actions/unpublish/")))
      throw new UserError("Review the existing publication handlers in source before enabling publication.");
  }
  // A custom status handler might publish a status event on a partial vote.
  if (!same(old.workflowPolicy, current.workflowPolicy)) {
    const routed = usesClaims(old.workflowPolicy) || usesClaims(current.workflowPolicy);
    for (const key of before.files.keys())
      if ((key.startsWith(dir + "/use-cases/") || routed && key.startsWith(dir + "/controllers/")) &&
          /\/change[A-Z][^/]*Status\.js$/.test(key))
        unchanged(key.slice(dir.length + 1));
  }
  if (!same(old.actions, current.actions) || old.bulk !== current.bulk || !same(source.mod.statuses, next.statuses)) {
    unchanged("controllers/index.js");
    unchanged("use-cases/index.js");
    for (const key of before.files.keys())
      if (key.startsWith(dir + "/use-cases/") && /\/(create|update|archive|delete)[A-Z][^/]*\.js$/.test(key))
        unchanged(key.slice(dir.length + 1));
  }
  const workflowChanged =
    !same(source.mod.statuses, next.statuses) ||
    !same(old.transitions, current.transitions) ||
    old.initialStatus !== current.initialStatus;
  for (const name of Object.keys(old.customActions || {})) {
    const query = old.customActions[name].target === "query";
    if (
      (query && (workflowChanged || old.permissions?.read !== current.permissions?.read)) ||
      !same(old.customActions[name], current.customActions?.[name])
    ) {
      for (const key of before.files.keys())
        if (key.startsWith(dir + "/actions/" + name + "/") && path.basename(key).startsWith(name))
          unchanged(key.slice(dir.length + 1));
    }
  }
}
module.exports = { describeBehavior, patchBehavior, checkWiring };
