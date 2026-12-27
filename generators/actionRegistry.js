/**
 * Emits `_generated/actions.js` — the registry that composes a module's
 * custom actions (design §2, "Registry").
 *
 * Nothing is required or built at load time beyond the module's own files:
 * every action's hook, use case and controller is required on its first call,
 * and every `uses` module is reached through a getter. Two modules that use
 * each other therefore cannot deadlock on a circular require, and a module
 * whose authored action files are missing still boots its CRUD routes —
 * `kimepop doctor` reports the missing files.
 *
 * A module with no custom actions still gets a registry so the routes
 * template can always require it — since 3.3.0 it carries the built-in
 * `GET /lookup` (design §2), which is composed from core rather than from
 * authored files.
 */

const { corePaths } = require("../utils/modulePaths");
const { lookupAction } = require("../utils/customActions");
const { hasReferenceChecks, hasReferenceGuards } = require("./references");

const upper = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * The built-in `GET /lookup` (design §2), composed here rather than from
 * authored files: it is the same query in every module — ids or a prefix of
 * the display field in, `{ id, label, status?, isArchived }` out — so there
 * is nothing for a project to write. Everything it needs is required on
 * first call, so a registry that only carries this still costs nothing at
 * load time.
 */
function lookupSection(spec, action) {
  const { naming } = spec;
  const { corePath } = { ...corePaths(0), ...pickPaths(spec) };
  return `
// Built on first call: the repository, the policy and core are only needed
// when somebody actually looks a ${naming.camelSingular} up.
let lookup = null;
function ${action.key}() {
  if (!lookup) {
    const core = require(${JSON.stringify(corePath)});
    lookup = core.buildMakeLookup({
      repository: require("../repositories").${naming.camelSingular}Repository,
      idField: ${JSON.stringify(naming.idField)},
      display: ${JSON.stringify(spec.display || [naming.idField])},
      hasStatus: ${Boolean(spec.statuses)},
      policy: require("../policies").assertCanAccess${naming.singular},
      enforcePolicy: core.enforcePolicy,
    });
  }
  return lookup;
}

const ${action.key}Service = async ({ actor = null, input = {} } = {}) =>
  ${action.key}()({ actor, input });

const ${action.key}Controller = async (httpRequest) => {
  try {
    const query = httpRequest.query || {};
    const { data } = await ${action.key}()({
      actor: httpRequest.user,
      // Exactly the two accepted parameters; anything else in the query
      // string is not a lookup input.
      input: { ids: query.ids, q: query.q },
    });
    return {
      statusCode: 200,
      body: { success: true, message: ${JSON.stringify(`${naming.plural} lookup completed.`)}, data },
    };
  } catch (error) {
    return require(${JSON.stringify(corePath)}).handleControllerError(error, {
      log: httpRequest.log,
      correlationId: httpRequest.correlationId,
    });
  }
};
`;
}

/** `{ key: "lookupTasks", name: "lookup", ... },` */
function routeLine(action) {
  return `  { key: ${JSON.stringify(action.key)}, name: ${JSON.stringify(
    action.name
  )}, target: ${JSON.stringify(action.target)}, method: ${JSON.stringify(
    action.method
  )}, path: ${JSON.stringify(action.path)}, permission: ${JSON.stringify(action.permission)} },`;
}

function pickPaths(spec) {
  return Object.fromEntries(
    ["corePath", "modulesPath", "dbPath"].filter((k) => spec[k]).map((k) => [k, spec[k]])
  );
}

function usedEntry(usesSpecs, used) {
  const entry = usesSpecs[used];
  if (!entry) {
    const { SpecError } = require("../utils/spec");
    throw new SpecError(
      `customActions uses "${used}", but it was not resolved; load the spec with utils/project.js#loadModuleSpec.`
    );
  }
  return entry;
}

/**
 * The dependency names a `uses` entry injects into an action's hook and use
 * case. The registry and the authored hook stubs both read them from here.
 */
function usesDepNames(spec, used) {
  const u = usedEntry(spec.usesSpecs || {}, used).naming.camelSingular;
  return [`${u}Repository`, `${u}Services`, `${u}Actions`];
}

// Reuse the entity validators on a fresh, plain snapshot. A hook returning
// an invalid payload fails *inside* the use case, before it publishes events.
// Check the service boundary too in case an authored use case maps the result.
function responseGuard(action, spec, corePath) {
  const { ruleFor } = require("./fieldRules");
  const keys = JSON.stringify(action.output.map(field => field.name));
  const rules = action.output.map(field => ruleFor(field, spec.naming.singular, "data", 0, corePath)).join("\n");
  return `, response: (fn) => async (...args) => {
    const result = await fn(...args);
    try {
      const raw = result?.data;
      if (!raw || ![Object.prototype, null].includes(Object.getPrototypeOf(raw))) throw Error();
      const data = {};
      for (const key of Object.keys(raw)) {
        const item = Object.getOwnPropertyDescriptor(raw, key);
        if (!${keys}.includes(key) || !Object.hasOwn(item, "value") ||
            (typeof item.value === "number" && !Number.isFinite(item.value))) throw Error();
        data[key] = item.value;
      }
      const ValidationError = Error;
${rules}
      return { ...result, data };
    } catch {
      throw new Error("Invalid action response.");
    }
  }`;
}

function generateActionRegistry(spec) {
  const { naming } = spec;
  const customActions = spec.customActions || [];
  const checked = customActions.some(a => a.output);
  const usesSpecs = spec.usesSpecs || {};
  // A resolved spec carries its paths (utils/modulePaths.js#withPaths); a bare
  // normalised spec is a top-level module.
  const { corePath, modulesPath: toModules, dbPath } = { ...corePaths(0), ...pickPaths(spec) };
  const S = naming.singular;
  const c = naming.camelSingular;

  const header = `/**
 * Custom actions registry (design §2). Derived from the spec — do not edit.
 *
 * Each action's hook, use case and controller live under actions/<action>/
 * and are authored; this file only composes them, lazily, on first call.
 */`;

  // The built-in lookup is routed like an action but composed from core, so
  // it is the one entry a module with no customActions can still have.
  const lookup = lookupAction(spec);
  // Keep the existing authored routes factory. The action list also carries
  // the corresponding generated document capabilities when installed.
  const documentRoutes = require("../utils/documentOptions").routes(spec);
  const publicFields = spec.storage ? require("../utils/relational").publicColumns(spec) : [];
  const references = spec.storage ? spec.fields.filter(f =>
    f.type === "ref" && f.check && f.onDelete !== "allow" && publicFields.includes(f.name)
  ) : [];
  const native = spec.storage ? `
  native: Object.freeze({
    module: ${JSON.stringify(spec.modulePath || c)},
    idField: ${JSON.stringify(naming.idField)},
    readGrant: ${JSON.stringify(["list", "find"].every(op => spec.actions.includes(op)) ? spec.permissions.read : null)},
    references: ${JSON.stringify(Object.fromEntries(references.map(f => [f.name, f.to])))},
    model: () => require("../models/${c}Model").${c}Model,
    publicFields: ${JSON.stringify(publicFields)},
    relations: ${JSON.stringify(spec.relations || {})},
  }),` : "";
  const documents = documentRoutes.length ? `
  documents: Object.freeze({
    routes: ${JSON.stringify(documentRoutes)},
    repository: () => require("../repositories").${c}Repository,
  }),` : "";
  const registered = lines => native || documents ? `Object.freeze(Object.assign([${lines}], {${native}${documents}
}))` : `Object.freeze([${lines}])`;

  if (!customActions.length) {
    if (!lookup) {
      return `${header}
const actionServices = Object.freeze({});

const actionControllers = Object.freeze({});

const actionRoutes = ${registered("")};

module.exports = { actionServices, actionControllers, actionRoutes };
`;
    }
    return `${header}
${lookupSection(spec, lookup)}
const actionServices = Object.freeze({
  ${lookup.key}: ${lookup.key}Service,
});

const actionControllers = Object.freeze({
  ${lookup.key}: ${lookup.key}Controller,
});

const actionRoutes = ${registered("\n"+routeLine(lookup)+"\n")};

module.exports = { actionServices, actionControllers, actionRoutes };
`;
  }

  // The derived reference functions, injected like any other dependency so
  // an authored action's use case or hook can reach them — and only when
  // they can do something (design §2, one derivation in ./references).
  const refs = hasReferenceChecks(spec);
  const guards = hasReferenceGuards(spec);

  const usedPaths = [...new Set(customActions.flatMap((a) => a.uses))];
  const usedNames = {};
  const getterLines = [];
  for (const used of usedPaths) {
    const entry = usedEntry(usesSpecs, used);
    const u = entry.naming.camelSingular;
    const base = `${toModules}${entry.dir}`;
    usedNames[used] = usesDepNames(spec, used);
    getterLines.push(
      `  get ${u}Repository() { return require(${JSON.stringify(`${base}/repositories`)}).${u}Repository; },`,
      `  get ${u}Services() { return require(${JSON.stringify(`${base}/use-cases`)}).${u}Services; },`,
      `  get ${u}Actions() { return require(${JSON.stringify(`${base}/_generated/actions`)}).actionServices; },`
    );
  }

  const definitions = customActions
    .map(
      (a) =>
        `  ${a.key}: { dir: ${JSON.stringify(a.name)}, hook: ${JSON.stringify(`${a.name}.hook`)}, uses: ${JSON.stringify(
          a.uses.flatMap((p) => usedNames[p])
        )}, transaction: ${a.transaction}${a.projection ? ", recordQuery: " + JSON.stringify({
          ...a.projection,
          read: spec.permissions.read,
          permission: a.permission,
          idField: spec.naming.idField,
          booleans: spec.fields.filter(f => f.type === "boolean").map(f => f.name),
        }) : ""}${a.output ? responseGuard(a, spec, corePath) : ""} },`
    )
    .join("\n");

  const id = naming.idField;
  // A `uses` caller has not been through the controller, so its input is
  // validated here; the controller has already validated, so it runs the use
  // case directly (see `controllers` below).
  const services = customActions
    .map((a) => {
      const k = JSON.stringify(a.key);
      const validate = `validators.validate${upper(a.key)}`;
      return a.target === "record"
        ? `  ${a.key}: async ({ ${id}, input = {}, ...rest } = {}) => {
    const validated = ${validate}({ ...input, ${id} });
    return build(${k})({ ...rest, ${id}: validated.${id}, input: validated.input });
  },`
        : `  ${a.key}: async ({ input = {}, ...rest } = {}) =>
    build(${k})({ ...rest, input: ${validate}(input).input }),`;
    })
    .join("\n");

  const controllers = customActions
    .map(
      (a) =>
        `  ${a.key}: lazyController(${JSON.stringify(a.key)}, () =>
    require(${JSON.stringify(`../actions/${a.name}/${a.key}Controller`)})({
      run: (...args) => build(${JSON.stringify(a.key)})(...args),
      validate: validators.validate${upper(a.key)},
      handleControllerError: core.handleControllerError,
    })
  ),`
    )
    .join("\n");

  // The lookup route first: buildMakeRoutes keeps the given order within the
  // query/collection group, and a client reading the list should see the
  // built-in before the module's own actions.
  const routes = [lookup, ...customActions]
    .filter(Boolean)
    .map(routeLine)
    .join("\n");

  return `${header}
const core = require(${JSON.stringify(corePath)});
const { ${c}Repository } = require("../repositories");
const { make${S} } = require("../entities");
const { ${S}Events } = require("../events");
const { assertCanAccess${S} } = require("../policies");
const validators = require("./validators");${refs ? '\nconst references = require("./references");' : ""}${
    guards ? '\nconst { assertNotReferenced } = require("./referencedBy");' : ""
  }

// Other modules named in customActions \`uses\` are read on first use, never at
// load, so two modules that use each other cannot deadlock on require.
const uses = {
${getterLines.join("\n") || "  // no action uses another module"}
};
${lookup ? lookupSection(spec, lookup) : ""}

function baseDeps() {
  return {
    ${c}Repository,
    make${S},
    ${S}Events,
    assertCanAccess${S},
    enforcePolicy: core.enforcePolicy,
    eventsHandler: core.eventsHandler,
    makeEvent: core.makeEvent,
    applyActionSet: core.applyActionSet,
    clock: core.clock,
    handleServiceError: core.handleServiceError,
    BusinessRuleError: core.BusinessRuleError,
    ValidationError: core.ValidationError,${refs ? `
    resolveReferences: references.resolveReferences,
    resolveReferencesMany: references.resolveReferencesMany,` : ""}${guards ? `
    assertNotReferenced,` : ""}
  };
}

const DEFINITIONS = {
${definitions}
};

const built = {};
function build(key) {
  if (built[key]) return built[key];
  const def = DEFINITIONS[key];
  const deps = baseDeps();
  if (def.recordQuery) deps.recordQuery = def.recordQuery;
  // Copy the getters themselves, not their values, so a used module is only
  // required when the hook or use case actually reads it.
  for (const name of def.uses) {
    Object.defineProperty(deps, name, Object.getOwnPropertyDescriptor(uses, name));
  }
  if (def.transaction) {
    deps.withTransaction = core.withTransaction;
    deps.mongoose = require(${JSON.stringify(dbPath)}).mongoose;
  }
  const hook = require(\`../actions/\${def.dir}/\${def.hook}\`)(deps);
  // Assigned rather than spread: spreading would read every getter.
  deps.hook = ${checked ? "def.response ? def.response(hook) : " : ""}hook;
  const run = require(\`../actions/\${def.dir}/\${key}\`)(deps);
  built[key] = ${checked ? "def.response ? def.response(run) : " : ""}run;
  return ${checked ? "built[key]" : "run"};
}

// For other modules (\`uses\`): validates input, then runs the action — its
// record policy, \`from\` preconditions and events. The route permission is
// not checked; the calling action's own permission authorised the request.
const actionServices = Object.freeze({
${lookup ? `  ${lookup.key}: ${lookup.key}Service,\n` : ""}${services}
});

const controllers = {};
function lazyController(key, make) {
  return async (httpRequest) => {
    if (!controllers[key]) controllers[key] = make();
    return controllers[key](httpRequest);
  };
}

const actionControllers = Object.freeze({
${lookup ? `  ${lookup.key}: ${lookup.key}Controller,\n` : ""}${controllers}
});

const actionRoutes = ${registered("\n"+routes+"\n")};

module.exports = { actionServices, actionControllers, actionRoutes };
`;
}

module.exports = { generateActionRegistry, usesDepNames };
