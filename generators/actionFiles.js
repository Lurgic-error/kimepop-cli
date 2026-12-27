/**
 * Emits the authored files for each custom action (design §2): the hook
 * stub, the use case and the controller under actions/<action>/. They are
 * written once by applySpec and then belong to the developer.
 *
 * Factory parameters are exactly the dependencies `_generated/actions.js`
 * passes (generators/actionRegistry.js): the module's base deps, the `uses`
 * getters, `withTransaction`/`mongoose` for a transactional action, and
 * `hook`; a controller receives `{ run, validate, handleControllerError }`.
 */

const { usesDepNames } = require("./actionRegistry");
const { hasReferenceChecks } = require("./references");
const { routePathOf } = require("../utils/modulePaths");
const { actionRoutePath } = require("../templates/core/utils/actionRoutes");

const upper = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const json = (value) => JSON.stringify(value);

/** Re-indents a block of lines by `by` extra spaces (blank lines stay blank). */
const indent = (block, by) =>
  block
    .split("\n")
    .map((line) => (line ? " ".repeat(by) + line : line))
    .join("\n");

function routeLabel(spec, action) {
  return `${action.method.toUpperCase()} /${routePathOf(spec)}${actionRoutePath(action, `:${spec.naming.idField}`)}`;
}

function usedNames(spec, action) {
  return action.uses.flatMap((used) => usesDepNames(spec, used));
}

/* ---------- hook ---------- */

function generateHook(spec, action) {
  const route = routeLabel(spec, action);
  const uses = usedNames(spec, action);
  const available = [
    `${spec.naming.camelSingular}Repository`,
    "BusinessRuleError",
    "ValidationError",
    "clock",
    ...uses,
    ...(action.transaction ? ["withTransaction", "mongoose"] : []),
  ];
  const usedActions = uses.filter((name) => name.endsWith("Actions"));
  const joinSession =
    action.transaction && usedActions.length
      ? `\n *\n * Always pass \`session\` (and \`correlationId\`) when calling the injected ${usedActions
          .map((name) => `\`${name}\``)
          .join(" or ")}, so their writes join this transaction and their events publish after commit.`
      : "";
  const deps = `Available from the factory: ${available.join(", ")}.${joinSession}`;

  if (action.builtin) {
    // Check the same authenticated request for nested service calls. Never put
    // grants on the actor snapshot or accept a principal from action inputs.
    const root = "../" + (spec.corePath || "../../../core");
    if (action.builtin === "records") {
      const { camelSingular, singular } = spec.naming;
      return `const { principals } = require("${root}/db/fieldPersistence");
const { hasPermission } = require("${root}/utils/authorize");
const { AuthorizationError, BusinessRuleError } = require("${root}/builders/errors/types");

module.exports = function make${upper(action.name)}Hook({
  ${camelSingular}Repository: repository, assertCanAccess${singular}: policy, enforcePolicy, recordQuery,
}) {
  // The regenerated registry owns filters, columns and grants. Never accept
  // any of them from a caller, even another module using the action service.
  return async function ${action.name}({ actor, input }) {
    const request = principals.getStore();
    if (!request?.actor?.userId || request.actor.userId !== actor?.userId ||
        !recordQuery?.permission || !recordQuery.read ||
        !hasPermission(request.permissions, recordQuery.permission) ||
        !hasPermission(request.permissions, recordQuery.read)) {
      throw new AuthorizationError("This query requires both read and action access.");
    }
    const { filters, columns, limit, idField, booleans } = recordQuery;
    const filter = Object.fromEntries(Object.entries(filters).map(([param, field]) =>
      [field, booleans.includes(field) ? input[param] === "true" : input[param]]));
    const items = [];
    // Request all policy inputs. Only project after the row has been authorized.
    for (let page = 1; page <= 100; page++) {
      const { data, meta } = await repository.findAll({ filter, page, limit: 100, sort: idField, projection: null });
      for (const row of data) {
        if (row.isArchived || !Object.entries(filter).every(([field, value]) => row[field] === value)) continue;
        try {
          await enforcePolicy(policy(request.actor, row));
        } catch (err) {
          if (err instanceof AuthorizationError) continue;
          throw err;
        }
        if (items.length === limit) return { data: { items, truncated: true } };
        const item = {};
        for (const [alias, field] of Object.entries(columns)) {
          const value = row[field];
          if (value instanceof Date) item[alias] = value.toISOString();
          else if (["boolean", "number", "string"].includes(typeof value)) item[alias] = value;
        }
        items.push(item);
      }
      if (!meta.hasNext) return { data: { items, truncated: false } };
    }
    throw new BusinessRuleError("Narrow the query filters.");
  };
};
`;
    }
    const transitions = action.builtin === "transitions";
    const result = transitions ? `const answer = workflow.find(({ stage }) => stage === input.stage);
    if (!answer) throw new ValidationError("Choose a declared stage.", ["stage"]);
    return { data: answer };` : `return { data: ${action.builtin === "workflow" ? "workflow" : "{ accepted: true }"} };`;
    return `const { principals } = require("${root}/db/fieldPersistence");
const { hasPermission } = require("${root}/utils/authorize");
const { AuthorizationError${transitions ? ", ValidationError" : ""} } = require("${root}/builders/errors/types");

module.exports = function make${upper(action.name)}Hook() {
  return async function ${action.name}({ actor, permission, workflow${transitions ? ", input" : ""} }) {
    const request = principals.getStore();
    if (!request?.actor?.userId || request.actor.userId !== actor?.userId || !permission ||
        !hasPermission(request.permissions, permission)) {
      throw new AuthorizationError("Not authorized to run this action.");
    }
    ${result}
  };
};
`;
  }
  if (action.target === "record") {
    const to = action.to && action.to.length ? ` — status must be one of: ${action.to.join(", ")}` : "";
    return `/**
 * ${action.name} — business logic for ${route}.
 *
 * Return nothing to apply the spec's \`set\` and \`to\` as declared, or
 * { changes, status, meta, events }${to}.
 * Throw BusinessRuleError to refuse (422).
 *
 * ${deps}
 */
module.exports = function make${upper(action.name)}Hook({ BusinessRuleError }) {
  return async function ${action.name}({ record, input, actor, session, correlationId }) {
    // kimepop:action-hook-stub
    return undefined;
  };
};
`;
  }

  const ctx = action.target === "collection" ? "{ input, actor, session, correlationId }" : "{ input, actor, correlationId }";
  const returns = action.target === "collection" ? "{ data, meta, events }" : "{ data, meta }";
  return `/**
 * ${action.name} — business logic for ${route}.
 *
 * Return ${returns}. Throw BusinessRuleError to refuse (422).
 * Until this is written the action answers 422, never an empty 200.${action.target === "collection" ? `
 * A collection action has no record policy, and its route permission guards
 * HTTP calls only — another module calling it through \`uses\` skips that
 * check — so apply any scope rules here.` : ""}
 *
 * ${deps}
 */
module.exports = function make${upper(action.name)}Hook({ BusinessRuleError }) {
  return async function ${action.name}(${ctx}) {
    // kimepop:action-hook-stub
    throw new BusinessRuleError(${json(`${action.name} is not implemented yet.`)});
  };
};
`;
}

/* ---------- use case ---------- */

function header(spec, action, pipeline) {
  return `/**
 * ${action.name} — ${routeLabel(spec, action)}
 *
 * Generated once from ${spec.naming.camelSingular}.spec.js customActions and then yours to edit.
 * The business logic lives in ${action.name}.hook.js; this file is the pipeline:
 * ${pipeline}.
 */`;
}

function factoryParams(names) {
  const lines = [];
  let line = "";
  for (const name of names) {
    const next = line ? `${line} ${name},` : `${name},`;
    if (next.length > 90 && line) {
      lines.push(line);
      line = `${name},`;
    } else {
      line = next;
    }
  }
  if (line) lines.push(line);
  return lines.map((l) => `  ${l}`).join("\n");
}

/** Refuses hook events that would publish under no name (a hook bug, so 500). */
function checkEvents(action) {
  return `for (const e of result.events || []) {
  if (typeof e?.name !== "string" || !e.name) {
    throw new Error("${action.name} hook returned an event without a name: " + JSON.stringify(e));
  }
}`;
}

/** Events built from the action's own event and whatever the hook returned. */
function eventsBlock(E, action, { entity, extra }) {
  const reason = action.input.some((f) => f.name === "reason") ? "reason: input.reason ?? null, " : "";
  return `const events = [
  makeEvent({ eventName: ${E}.${action.event}, actor, ${extra}${reason}metadata: result.meta, correlationId }),
  ...(result.events || []).map((e) =>
    makeEvent({ eventName: e.name, actor, entity: e.entity ?? ${entity}, metadata: e.metadata, correlationId })
  ),
];`;
}

/**
 * The run function shared by record and collection use cases. `perform` is
 * the pipeline for one session; the returned function picks the session:
 *
 * - a caller's session (another action calling through `uses`): run in it,
 *   start no transaction, and queue events on `session.pendingEvents` for the
 *   caller to publish after it commits;
 * - no session, `transaction: true`: open one, and after commit publish this
 *   action's events, then those the actions it called queued;
 * - no session otherwise: run and publish straight after the write.
 */
function runner(action, { signature, args, message }) {
  const own = action.transaction
    ? `      let pending = [];
      const { result, events } = await withTransaction(mongoose, async (session) => {
        // Actions this one calls with the session queue their events here.
        if (session) session.pendingEvents = [];
        const outcome = await perform(${args("session")});
        pending = session ? session.pendingEvents : [];
        return outcome;
      });
      // Published only once the transaction has committed (§9.6): this
      // action's events first, then those of the actions it called.
      for (const event of [...events, ...pending]) eventsHandler.publish(event.eventName, event);
      return result;`
    : `      const { result, events } = await perform(${args("null")});
      for (const event of events) eventsHandler.publish(event.eventName, event);
      return result;`;

  return `  return async function ${action.key}(${signature}) {
    // A kimepop transactional action sets pendingEvents before its work runs.
    // Any other session would queue events nobody publishes, so nothing
    // would be audited: refuse it before reading or writing anything.
    if (session && !Array.isArray(session.pendingEvents)) {
      throw new Error(
        ${json(`${action.key} was given a session not opened by a kimepop action; set session.pendingEvents = [] inside the transaction and publish each queued event with eventsHandler.publish(e.eventName, e) after commit`)}
      );
    }

    try {
      if (session) {
        // Called with another action's session: write in it and leave the
        // publishing to that action, after it commits (§9.6). This action's
        // events go first, then those of the actions it called.
        const queued = session.pendingEvents.length;
        const { result, events } = await perform(${args("session")});
        const called = session.pendingEvents.splice(queued);
        session.pendingEvents.push(...events, ...called);
        return result;
      }

${own}
    } catch (error) {
      return handleServiceError(error, ${json(message)});
    }
  };`;
}

function generateRecordUseCase(spec, action) {
  const { naming } = spec;
  const S = naming.singular;
  const c = naming.camelSingular;
  const id = naming.idField;
  const E = `${S}Events`;
  const repo = `${c}Repository`;
  const reason = action.input.some((f) => f.name === "reason") ? "input.reason ?? null" : "null";

  // An action that moves a reference must satisfy the same rules as a
  // generic update, and refresh whatever labels that reference copies
  // (design §2). Only the module's own refs can appear in its change set,
  // so a module with no relations emits none of this.
  const refs = hasReferenceChecks(spec);
  const refFields = refs ? spec.refFields.filter((ref) => ref.check).map((ref) => ref.name) : [];

  const deps = [
    repo, `make${S}`, E, `assertCanAccess${S}`, "enforcePolicy",
    "eventsHandler", "makeEvent", "applyActionSet", "clock", "handleServiceError", "BusinessRuleError",
    ...(refs ? ["resolveReferences"] : []),
    ...(action.transaction ? ["withTransaction", "mongoose"] : []),
    "hook",
  ];

  const steps = `const previous = await ${repo}.findById(${id}, { session });
await enforcePolicy(assertCanAccess${S}(actor, previous), ${json(`You may not access this ${c}.`)});

if (FROM.length && !FROM.includes(previous.status)) {
  throw new BusinessRuleError(
    \`${action.name} requires status \${FROM.join(" or ")}; the ${c} is \${previous.status}.\`,
    ["status"]
  );
}

const result = (await hook({ record: previous, input, actor, session, correlationId })) || {};
// Status moves through \`status\` beside changes (so the transition table
// holds), and archive fields only through the archive and restore endpoints.
const reserved = Object.keys(result.changes || {}).filter((key) => RESERVED_CHANGES.includes(key));
if (reserved.length) {
  throw new Error(
    \`${action.name} hook returned \${reserved.join(", ")} in changes; return status beside changes, and archive or restore through their endpoints.\`
  );
}
${checkEvents(action)}
const changes = { ...applyActionSet(SET, { input, actor, clock }), ...(result.changes || {}) };
${refs ? `// A reference this action moved is checked against the record as it will
// be, and its copied labels come back with it — the same rules a generic
// update applies, inside this action's session when it has one.
if (Object.keys(changes).some((key) => REF_FIELDS.includes(key))) {
  Object.assign(
    changes,
    await resolveReferences({ next: { ...previous, ...changes }, previous, session })
  );
}

` : ""}const status = result.status ?? (TO.length === 1 ? TO[0] : undefined);
if (TO.length && status === undefined) {
  throw new Error("${action.name} hook must return a status: one of " + TO.join(", "));
}
if (status !== undefined && !TO.includes(status)) {
  throw new Error(\`${action.name} hook returned status "\${status}", which is not in its declared to (\${TO.join(", ") || "none"})\`);
}

// update() and changeStatus() each move version on by one; the write must
// move it exactly once from previous.version, so the status change starts
// from the updated entity with its version put back.
let entity = make${S}(previous).update(changes, actor);
if (status !== undefined && status !== previous.status) {
  entity = make${S}({ ...entity.toObject(), version: previous.version }).changeStatus(status, actor, ${reason});
}

const updated = await ${repo}.updateById(${id}, entity.toObject(), {
  session,
  expectedVersion: previous.version,
  previous,
  changedFields: Object.keys(changes),
});

${eventsBlock(E, action, { entity: "updated", extra: "entity: updated, previous, changes, " })}
return { result: { data: updated, meta: result.meta }, events };`;

  const run = runner(action, {
    signature: `{ ${id}, actor, input = {}, correlationId = null, session = null }`,
    args: (session) => `{ ${id}, actor, input, correlationId, session${session === "session" ? "" : `: ${session}`} }`,
    message: `Could not ${action.name} the ${c}`,
  });

  return `${header(spec, action, "load → policy → from-status → set + hook → entity → versioned write → events")}
module.exports = function build${upper(action.key)}({
${factoryParams(deps)}
}) {
  const FROM = ${json(action.from || [])};
  const TO = ${json(action.to || [])};
  const SET = ${json(action.set)};
  const RESERVED_CHANGES = ["status", "isArchived", "archivedAt", "archivedBy", "archiveReason"];${
    refs ? `\n  const REF_FIELDS = [${refFields.map(json).join(", ")}];` : ""
  }

  // The pipeline for one session: none, this action's own transaction, or
  // the session of an action that called this one through \`uses\`.
  async function perform({ ${id}, actor, input, correlationId, session }) {
${indent(steps, 4)}
  }

${run}
};
`;
}

function generateCollectionUseCase(spec, action) {
  const { naming } = spec;
  const S = naming.singular;
  const E = `${S}Events`;
  const deps = [
    E, "eventsHandler", "makeEvent", "handleServiceError",
    ...(action.transaction ? ["withTransaction", "mongoose"] : []),
    "hook",
  ];

  const grant = action.builtin ? `, permission: ${json(action.permission)}` : "";
  const steps = `const result = (await hook({ input, actor, session, correlationId${grant} })) || {};
${checkEvents(action)}
${eventsBlock(E, action, { entity: "null", extra: "entity: null, " })}
return { result: { data: result.data, meta: result.meta }, events };`;

  const run = runner(action, {
    signature: "{ actor, input = {}, correlationId = null, session = null }",
    args: (session) => `{ actor, input, correlationId, session${session === "session" ? "" : `: ${session}`} }`,
    message: `Could not ${action.name} ${naming.camelPlural}`,
  });

  return `${header(spec, action, "hook → events")}
module.exports = function build${upper(action.key)}({
${factoryParams(deps)}
}) {
  // The pipeline for one session: none, this action's own transaction, or
  // the session of an action that called this one through \`uses\`.
  async function perform({ actor, input, correlationId, session }) {
${indent(steps, 4)}
  }

${run}
};
`;
}

function generateQueryUseCase(spec, action) {
  const { naming } = spec;
  const workflow = action.builtin === "transitions"
    ? spec.statuses.map((stage) => {
        const targets = spec.transitions ? spec.transitions[stage] || [] : spec.statuses;
        const destinations = targets.filter((next) => next !== stage);
        return { stage, destinations, terminal: destinations.length === 0 };
      })
    : { initialStatus: spec.initialStatus, statuses: spec.statuses };
  const catalog = action.builtin && !action.projection ? `, permission: ${json(action.permission)}, workflow: ${json(workflow)}` : "";
  return `${header(spec, action, "hook → result; a query publishes no event")}
module.exports = function build${upper(action.key)}({ handleServiceError, hook }) {
  return async function ${action.key}({ actor, input = {}, correlationId = null }) {
    try {
      const result = (await hook({ input, actor, correlationId${catalog} })) || {};
      return { data: result.data, meta: result.meta };
    } catch (error) {
      return handleServiceError(error, ${json(`Could not run ${action.name} on ${naming.camelPlural}`)});
    }
  };
};
`;
}

/* ---------- controller ---------- */

function generateController(spec, action) {
  const { naming } = spec;
  const id = naming.idField;
  const record = action.target === "record";
  const source = record
    ? "{ ...httpRequest.body, ...httpRequest.params }"
    : action.target === "query"
      ? "httpRequest.query"
      : "httpRequest.body";
  const picked = record ? `{ ${id}, input }` : "{ input }";
  const idArg = record ? `${id}, ` : "";
  const message = `${naming.singular} ${action.name} completed.`;

  return `/**
 * ${routeLabel(spec, action)} — maps HTTP to the ${action.name} use case and back.
 *
 * Generated once from ${naming.camelSingular}.spec.js customActions and then yours to edit.
 */
module.exports = function build${upper(action.key)}Controller({ run, validate, handleControllerError }) {
  return async function ${action.key}Controller(httpRequest) {
    try {
      ${record ? "// The URL names the record; a body field of the same name cannot redirect the call.\n      " : ""}const ${picked} = validate(${source});
      const { data, meta } = await run({ ${idArg}actor: httpRequest.user, input, correlationId: httpRequest.correlationId });
      return {
        statusCode: 200,
        body: { success: true, message: ${json(message)}, data, ...(meta ? { meta } : {}) },
      };
    } catch (error) {
      return handleControllerError(error, { log: httpRequest.log, correlationId: httpRequest.correlationId });
    }
  };
};
`;
}

/* ---------- list ---------- */

const USE_CASES = {
  record: generateRecordUseCase,
  collection: generateCollectionUseCase,
  query: generateQueryUseCase,
};

/** [[pathRelativeToModule, source]] for every custom action's authored files. */
function actionFileList(spec) {
  return (spec.customActions || []).flatMap((action) => {
    const dir = `actions/${action.name}`;
    return [
      [`${dir}/${action.name}.hook.js`, generateHook(spec, action)],
      [`${dir}/${action.key}.js`, USE_CASES[action.target](spec, action)],
      [`${dir}/${action.key}Controller.js`, generateController(spec, action)],
    ];
  });
}

module.exports = { actionFileList };
