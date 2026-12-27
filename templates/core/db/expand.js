// A relation names a generated module and a checked foreign key. The request
// supplies only aliases. Keep route capabilities local to each application.
const { AuthorizationError, ValidationError, ConflictError } = require("../builders/errors/types");
const { hasPermission, authorize } = require("../utils/authorize");
const { principals } = require("./fieldPersistence");
const { joinRelated } = require("./relational");
const registered = new WeakMap();

function bind({
  native,
  names,
  idField,
  controllers,
  authenticate,
  authorize: guard,
  permissions,
  middleware,
  makeControllerCallback,
}) {
  const list = "list" + names.plural;
  const find = "find" + names.singular;
  const standard =
    typeof authenticate === "function" &&
    guard === authorize &&
    permissions?.read &&
    makeControllerCallback === require("../utils/controllerCallback").makeControllerCallback;
  const usable =
    standard &&
    !middleware.list?.length &&
    !middleware.find?.length &&
    typeof controllers[find] === "function" &&
    typeof controllers[list] === "function";
  const route = {
    ...native,
    names,
    idField,
    authenticate,
    standard,
    permissions,
    list,
    find,
    listController: controllers[list],
    findController: controllers[find],
  };
  if (permissions) {
    const old = registered.get(permissions);
    const ambiguous =
      registered.has(permissions) &&
      (!old ||
        old.authenticate !== authenticate ||
        old.listController !== controllers[list] ||
        old.findController !== controllers[find]);
    registered.set(permissions, usable && !ambiguous ? route : null);
  }
  return Object.keys(native.relations).length ? route : null;
}

function resolve(source, modules, query, context) {
  const principal = context.workflowPrincipal;
  if (
    !source.standard ||
    !context.fieldView ||
    !principal?.id ||
    context.delivery ||
    context.expiry ||
    !hasPermission(principal.grants, source.permissions.read)
  )
    throw new AuthorizationError();
  const aliases = typeof query === "string" ? query.split(",") : [];
  if (
    !aliases.length ||
    aliases.length > 5 ||
    new Set(aliases).size !== aliases.length ||
    aliases.some((alias) => !Object.hasOwn(source.relations, alias))
  )
    throw new ValidationError("Choose up to five distinct declared relations.");
  return aliases.map((alias) => {
    const relation = source.relations[alias];
    const peer = modules?.[relation.module];
    const target = registered.get(peer?.permissions);
    if (
      !target ||
      target.module !== relation.module ||
      source.authenticate !== target.authenticate ||
      target.listController !== peer.controllers?.[target.list] ||
      target.findController !== peer.controllers?.[target.find] ||
      !hasPermission(principal.grants, target.permissions.read) ||
      !(relation.forward ? source : target).publicFields.includes(relation.via) ||
      relation.fields.some((field) => !target.publicFields.includes(field))
    )
      throw new AuthorizationError();
    return { alias, relation, target, list: peer.useCases[target.list] };
  });
}

async function expand(rows, source, { alias, relation, target, list }, context) {
  const { forward, via, fields, limit = 25 } = relation;
  const groups = new Map(rows.map((row) => [row, { count: 0, items: [] }]));
  const keys = [...new Set(rows.map((row) => row[forward ? via : source.idField]).filter(Boolean))];
  if (keys.length) {
    const filter = { [forward ? target.idField : via]: { $in: keys } };
    const recordOperation = Object.freeze({
      entity: target.names.singular,
      idField: target.idField,
      action: "find",
    });
    // Use the same list use case as a direct read. Authorization, tenant,
    // assignment and authored visibility rules run before pagination.
    const records = await principals.run({ ...context, fieldView: null, recordOperation }, async () => {
      const found = [];
      for (let page = 1; page <= 3; page++) {
        const { data, meta } = await list({
          filter,
          page,
          limit: 100,
          sort: target.idField,
          includeArchived: false,
          actor: context.actor,
        });
        if (meta.total > 250) throw new ValidationError("Narrow the selection to at most 250 related records.");
        found.push(...data);
        if (!meta.hasNext && found.length === meta.total) return found;
      }
      throw new ConflictError("The visible related records changed. Retry the read.");
    });
    const joined = await joinRelated(
      forward
        ? { from: source.model(), to: target.model(), via, sources: rows, targets: records }
        : { from: target.model(), to: source.model(), via, sources: records, targets: rows },
    );
    for (const match of joined) {
      const result = groups.get(forward ? match.source : match.target);
      const row = forward ? match.target : match.source;
      result.count++;
      if (result.items.length < limit)
        result.items.push(
          Object.fromEntries(
            [target.idField, ...fields].filter((key) => Object.hasOwn(row, key)).map((key) => [key, row[key]]),
          ),
        );
    }
  }
  for (const row of rows) row.relations[alias] = groups.get(row);
}

async function read(controller, request, fieldRead, modules) {
  const context = principals.getStore();
  const { expand: query, ...rest } = request.query;
  const routes = resolve(fieldRead.native, modules, query, context);
  return require("./sql").transaction(async () => {
    const response = await controller({ ...request, query: rest });
    if (response.statusCode !== 200 || !response.body?.data) return response;
    const data = context.fieldView.present(response.body.data);
    const rows = (fieldRead.list ? data : [data]).map((row) => ({ ...row, relations: {} }));
    for (const route of routes) await expand(rows, fieldRead.native, route, context);
    return { ...response, body: { ...response.body, data: fieldRead.list ? rows : rows[0] } };
  });
}

module.exports = { bind, read };
