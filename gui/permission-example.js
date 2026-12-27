// Advisory, like "permissions explain". Never use this result as an
// authorization decision. No actor, row, grant name or path comes from a form.
const path = require("node:path");
const { isDeepStrictEqual: same } = require("node:util");
const { UserError } = require("../utils/project");
const { permissionName } = require("./web/domain.mjs");
const { hasPermission } = require("../templates/core/utils/authorize");
const { inspect } = require("../commands/permissionFacts");

const keys = new Set([
  "action",
  "consoleOrigin",
  "revision",
  "archiveScope",
  "route",
  "principal",
  "grants",
  "creator",
  "humanGrant",
  "assignment",
]);
const unsupported = () =>
  new UserError(
    "This example needs matching saved policies and generated routes. Review the service source and regenerate if needed.",
  );
const complex = (m) => m.contextPolicy || m.queryPolicy || m.accessRules?.length;
const named = (name) =>
  typeof name === "string" &&
  name.length <= 128 &&
  permissionName.test(name) &&
  !/^(?:workflow|console|role):|:assigned:/i.test(name);

// Restrict examples to known route shapes. Extra requirements on document,
// audit, export, IAM, child and bulk routes must not be mistaken for one grant.
function exampleFor(route, mod, descriptor) {
  if (
    !mod ||
    !descriptor?.base ||
    !descriptor.idField ||
    route.bulk ||
    route.synthetic ||
    !/^[A-Za-z][A-Za-z0-9_]*$/.test(mod.name) ||
    mod.domain === "iam" ||
    mod.iam ||
    mod.lockedViews?.some((k) => ["permissions", "endpoints"].includes(k)) ||
    complex(mod) ||
    complex(mod.behavior || {}) ||
    !named(route.permission)
  )
    return;
  const { base, idField } = descriptor;
  const scope = mod.behavior?.recordScope ?? "";
  if (!["", "creator", "assigned", "register"].includes(scope)) return;
  const item = base + "/{" + idField + "}";
  const action = new Map([
    ["GET " + base, "list"],
    ["POST " + base, "create"],
    ["GET " + base + "/lookup", "lookup"],
    ["GET " + item, "find"],
    ["PATCH " + item, "update"],
    ["DELETE " + item, "delete"],
    ["PATCH " + item + "/status", "changeStatus"],
    ["PATCH " + item + "/archive", "archive"],
    ["PATCH " + item + "/restore", "restore"],
  ]).get(route.id);
  if (!route.contract) return action && { action, scope, required: [route.permission] };
  const query = mod.behavior?.customActions?.[route.contract.name];
  if (
    !action &&
    query?.target === "query" &&
    query.builtin === "records" &&
    route.method === "GET" &&
    route.path === base + "/" + query.path &&
    route.permission === query.permission &&
    named(route.contract.read)
  )
    return {
      action: route.contract.name,
      scope,
      required: [...new Set([route.permission, route.contract.read])],
    };
}

function annotate(info, design) {
  const declarations = new Map(design.modules.map((m) => [m.name, m]));
  const descriptors = new Map(info.modules.map((m) => [m.name, m]));
  for (const route of info.routes) {
    const example = exampleFor(route, declarations.get(route.module), descriptors.get(route.module));
    if (example) route.example = example;
  }
}

function goModel({ files, raw, key, group, example, route, base, url, cache }) {
  if (!cache.models.has(key)) {
    const code = files.get("internal/modules/" + key + "/module_gen.go")?.data.toString("utf8");
    cache.models.set(key, require("./project").generatedModule(code));
  }
  const model = cache.models.get(key);
  if (
    !model ||
    model.Key !== key ||
    model.Entity !== raw.name ||
    model.IAM ||
    model.ID !== group.idField ||
    model.Path !== base ||
    (raw.basePath && raw.basePath !== model.basePath) ||
    raw.imports?.length ||
    raw.overrides?.length ||
    complex(model) ||
    (model.recordScope ?? "") !== example.scope ||
    (raw.actions && !same(raw.actions, model.actions)) ||
    !same(raw.permissions || {}, model.permissions || {}) ||
    (example.scope === "assigned" &&
      (!model.auditTrail || !raw.auditTrail || !raw.workflowPolicy || !model.workflowPolicy))
  )
    throw unsupported();
  const matched = model.Routes.filter((r) => r.Method === route.method && r.Path === url);
  if (
    matched.length !== 1 ||
    matched[0].Bulk ||
    matched[0].Action !== example.action ||
    matched[0].Permission !== route.permission
  )
    throw unsupported();
  // Verify the permission against the source as well. A stale copy of
  // module_gen.go and API.md can agree with each other after a grant edit.
  const declared = (op) => raw.permissions?.[op] ?? model.Entity + ":" + op;
  if (route.contract) {
    const query = model.customActions?.[example.action];
    const list = model.Routes.find((r) => r.Action === "list" && !r.Bulk);
    if (
      query?.builtin !== "records" ||
      query.permission !== route.permission ||
      list?.Permission !== route.contract.read ||
      list.Permission !== declared("read")
    )
      throw unsupported();
  } else {
    const op = ["list", "find", "lookup"].includes(example.action) ? "read" : example.action;
    if (declared(op) !== route.permission) throw unsupported();
  }
  return {
    naming: { idField: model.ID },
    recordScope: example.scope,
    workflowPolicy: model.workflowPolicy,
    projected: !!route.contract,
  };
}

function checkedNodeModule({ root, files, key, group, example, mod, cache }) {
  // The CLI's snapshot reader parses static specs only, even for references.
  cache.snapshot ??= require("../commands/inspect").inspectSnapshot(
    {
      root,
      modulesDir: path.join(root, "src/modules"),
      coreDir: path.join(root, "src/core"),
    },
    files,
    true,
  );
  const spec = cache.snapshot.modules.get(key);
  const source = (file) => files.get(file)?.data.toString("utf8").replaceAll("\r\n", "\n");
  const dir = "src/modules/" + key + "/";
  const mounts = [...source(dir + "index.js").matchAll(/^[ \t]*basePath:\s*"([^"\r\n]+)",[ \t]*$/gm)];
  if (
    !spec ||
    spec.domain === "iam" ||
    spec.naming.idField !== group.idField ||
    mounts.length !== 1 ||
    mounts[0][1] !== spec.basePath ||
    (spec.recordScope ?? "") !== example.scope ||
    example.scope === "register" ||
    require("../utils/reviewProtection").staleRecordScopes(source, { runtime: "node", modules: [mod] }).length
  )
    throw unsupported();
  const generated = dir + "_generated/";
  const schema = source(generated + "schema.js");
  const banner = require("../utils/fs").generatedBanner("js", spec.naming.camelSingular + ".spec.js");
  if (
    !schema ||
    (!example.scope && schema.includes("schema.$kimepopRecordScope")) ||
    source(generated + "permissions.js") !==
      banner + require("../generators/permissions").generatePermissions(spec) ||
    source(generated + "actions.js") !==
      banner + require("../generators/actionRegistry").generateActionRegistry(spec)
  )
    throw unsupported();
  return { spec, routes: require("../commands/inspectPermissions").routes(spec) };
}

function nodeModel(args) {
  const { cache, key, route, example, url } = args;
  if (!cache.models.has(key)) cache.models.set(key, checkedNodeModule(args));
  const { spec, routes } = cache.models.get(key);
  const matched = routes.filter((r) => r.method === route.method && r.path === url);
  if (
    matched.length !== 1 ||
    matched[0].action !== example.action ||
    !same(matched[0].required, example.required)
  )
    throw unsupported();
  return spec;
}

// A single, revision-bound snapshot for this request only. The matrix checks
// exactly the same eligible routes and source as a one-route explanation.
function checkedRoutes({ root, design, info, prefix, revision }) {
  const { files, sources } = require("./project").checkedSnapshot(root, revision);
  const modules = new Map(design.modules.map((m) => [m.name, m]));
  const groups = new Map(info.modules.map((m) => [m.name, m]));
  const cache = { models: new Map() };
  function verify(route, example) {
    const key = route.module, raw = sources.get(key)?.spec;
    if (!raw || raw.iam || complex(raw) || (raw.recordScope ?? "") !== example.scope) throw unsupported();
    const group = groups.get(key);
    const base = "/api/v1" + group.base.slice(prefix.length);
    const url = "/api/v1" + route.path.slice(prefix.length);
    const model = design.runtime === "go" ? goModel : nodeModel;
    return model({ root, files, raw, key, mod: modules.get(key), group, example, route, base, url, cache });
  }
  return { files, sources, verify };
}

function checkFacts(spec, key, { action, scope, required }, d) {
  const grants = {
    exact: [...required],
    none: [],
    wildcard: ["*"],
    action: [required[0]],
    read: [required[1]],
  }[d.grants];
  const exampleId = "exampleRecord";
  if (d.humanGrant) grants.push("workflow:human");
  if (d.assignment !== "none")
    grants.push(key + ":assigned:" + (d.assignment === "matching" ? exampleId : "anotherRecord"));
  const missing = required.filter((g) => !hasPermission(grants, g));
  if (missing.length) return { allowed: false, reason: "missing", missing };
  // Go additionally supports a shared register. Lists, lookups and projected
  // queries all examine a candidate as a find in ExplainDeclaredRecord.
  if (scope === "register") {
    const read = ["list", "find", "lookup"].includes(action) || !!spec.projected;
    return { allowed: read || d.creator, reason: read ? "register" : d.creator ? "creator" : "owner" };
  }
  const { allowed } = inspect(
    spec,
    {
      module: key,
      action,
      actor: d.creator ? "exampleMaker" : "exampleReader",
      claims: JSON.stringify({ principalType: d.principal }),
      record: JSON.stringify({ [spec.naming.idField]: exampleId, createdBy: { userId: "exampleMaker" } }),
    },
    grants,
  );
  if (allowed) return { allowed, reason: !scope ? "route" : d.creator ? "creator" : "assigned" };
  if (scope === "assigned") {
    if (d.principal === "service") return { allowed, reason: "service" };
    if (!d.humanGrant) return { allowed, reason: "human" };
    if (action !== "create") return { allowed, reason: "assignment" };
  }
  return { allowed, reason: "owner" };
}

function explain({ root, design, info, prefix, revision }, d) {
  const route = info.routes.find((r) => r.id === d.route);
  if (!route) throw unsupported();
  const key = route.module,
    mod = design.modules.find((m) => m.name === key),
    group = info.modules.find((m) => m.name === key);
  const example = exampleFor(route, mod, group);
  if (!example) throw unsupported();
  if (
    Object.keys(d).some((k) => !keys.has(k)) ||
    !["human", "service"].includes(d.principal) ||
    typeof d.creator !== "boolean" ||
    typeof d.humanGrant !== "boolean" ||
    !["none", "matching", "other"].includes(d.assignment) ||
    (example.scope !== "assigned" && (d.assignment !== "none" || d.humanGrant)) ||
    (!example.scope && d.creator) ||
    (example.scope !== "assigned" && d.principal !== "human") ||
    !(
      ["none", "exact", "wildcard"].includes(d.grants) ||
      (example.required.length === 2 && ["action", "read"].includes(d.grants))
    )
  )
    throw new UserError("Choose only the predefined permission example options.");
  const saved = checkedRoutes({ root, design, info, prefix, revision });
  try {
    const spec = saved.verify(route, example);
    return { route: d.route, revision, ...checkFacts(spec, key, example, d) };
  } catch {
    // A loader's diagnostic can include source literals. Never echo it.
    throw unsupported();
  }
}

module.exports = { annotate, explain, checkedRoutes };
