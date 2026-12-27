// Read-only explanation of a single live role's contribution to generated
// grants. This module never authorizes a request or reads a sibling database.
const { UserError } = require("../utils/project");
const directory = Symbol("trusted workspace role directory");
const fail = (message) => {
  throw new UserError(message);
};
const unavailable = () => fail("Sign in to this IAM service with an active administrator account.");
const identity = (value) =>
  typeof value === "string" && /^[a-z0-9][a-z0-9_.@:-]{0,199}$/i.test(value) && !/[\r\n]/.test(value);

function operation(route, catalog, assigned) {
  const needs = new Set([route.permission, route.contract?.read].filter(Boolean));
  if (route.synthetic) {
    const mod = catalog.modules.find((m) => m.name === route.module);
    const read = catalog.routes.find(
      (r) =>
        r.module === route.module && r.method === "GET" && r.path === mod?.base + "/{" + mod.idField + "}",
    );
    if (!read?.permission) fail("Refresh the service's generated record routes before inspecting access.");
    needs.add(read.permission);
    if (route.permission === "console:downloadFile") needs.add("console:listFiles");
    if (route.permission === "console:auditExport") needs.add("console:audit");
  }
  const matches = [...needs].map((required) => {
    const resource = required.split(":")[0];
    const grant = [required, resource + ":*", "*"].find((g) => assigned.has(g)) || null;
    return { required, grant };
  });
  return { id: route.id, module: route.module, matches };
}

// Only use the active issuer's verified /auth/me response. A caller cannot
// select a different account or service, or supply its own grants.
function sessionGrants(d, account, catalog, service, deployment) {
  if (
    !identity(d.userId) || account.user?.userId !== d.userId ||
    Object.keys(d).some((key) => !["revision", "archiveScope", "consoleOrigin", "action", "userId"].includes(key))
  )
    fail("The active account or service changed. Reopen My account.");
  const assigned = new Set(account.permissions);
  return {
    service,
    deployment,
    checkedAt: new Date().toISOString(),
    routes: catalog.routes.map((route) => operation(route, catalog, assigned)),
  };
}

async function inspect(ctx, d) {
  if (!identity(d.roleId) || !Number.isSafeInteger(d.version) || d.version < 1)
    fail("Select one active role from the permission matrix.");
  // The current signed grant alone cannot prove the account still owns the
  // administrator role. Re-read the account and role through their own API.
  const auth = await ctx.get(ctx.prefix + "/auth/me");
  if (!identity(auth?.user?.userId) || !Array.isArray(auth.permissions) || !auth.permissions.includes("*"))
    unavailable();
  const record = async (name, key, value) => {
    const mod = ctx.info.modules.find((m) => m.name === name && m.domain === "iam" && m.idField === key);
    const route =
      mod?.base &&
      ctx.info.routes.find(
        (r) =>
          r.module === name && r.path === mod.base + "/{" + key + "}" && r.method === "GET" && r.permission,
      );
    if (!route) unavailable();
    const row = await ctx.get(ctx.path(route, { [key]: value }));
    if (!row || row[key] !== value || row.isArchived !== false) unavailable();
    return row;
  };
  const user = await record("users", "userId", auth.user.userId);
  if (user.status !== "active" || !Array.isArray(user.roles) || !user.roles.includes("administrator"))
    unavailable();
  const role = await record("roles", "roleId", d.roleId);
  if (
    role.version !== d.version ||
    typeof role.name !== "string" ||
    !role.name ||
    !Array.isArray(role.permissions) ||
    !role.permissions.every((g) => typeof g === "string")
  )
    fail("The role changed or is unavailable. Refresh the role list.");
  const checkedAt = new Date().toISOString();
  const local = ctx.design.name;
  let services = [local],
    workspaceRevision,
    catalog = ctx.info;
  if (d.parent !== undefined) {
    if (typeof d[directory] !== "function") fail("Reopen the IAM service from its workspace.");
    const selected = d[directory](local, d.service);
    services = selected.services;
    workspaceRevision = selected.revision;
    if (d.workspaceRevision !== undefined && d.workspaceRevision !== workspaceRevision)
      fail("The workspace changed. Reopen the permission matrix.");
    if (d.service !== local) catalog = selected.catalog;
  } else if (d.service !== local || d.workspaceRevision !== undefined)
    fail("Select a service from the active workspace.");
  ctx.check();
  const assigned = new Set(role.permissions);
  return {
    service: d.service,
    services,
    workspaceRevision,
    checkedAt,
    role: {
      name: role.name,
      version: role.version,
      id: role.roleId,
      ...(typeof role.updatedAt === "string" &&
        Number.isFinite(Date.parse(role.updatedAt)) && { updatedAt: new Date(role.updatedAt).toISOString() }),
    },
    deployment: ctx.deployment,
    routes: catalog.routes.map((r) => operation(r, catalog, assigned)),
  };
}
module.exports = { inspect, directory, sessionGrants };
