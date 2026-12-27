const { UserError } = require("../utils/project");
const { routeEntries } = require("../generators/docs");
const { permissionName, operations, permissionOf } = require("../gui/web/domain.mjs");
const { hasPermission } = require("../templates/core/utils/authorize");

const scope =
  "Synthetic declaration check only. Stored assignments, field rules, workflow guards and runtime hooks are excluded.";
const label = (s) =>
  typeof s === "string" &&
  s.length > 0 &&
  s.length <= 128 &&
  s.trim() === s &&
  !/[\p{C}\p{Zl}\p{Zp}]/u.test(s);
const permission = (s) => label(s) && permissionName.test(s);
const grant = (s) => permission(s) || s === "*" || (label(s) && /^[a-zA-Z][a-zA-Z0-9_.-]*:\*$/.test(s));

// Check explicit values before normalization fills in the default grant.
function checkDeclaration(spec) {
  if (["accessRules", "queryPolicy"].some((key) => Object.hasOwn(spec, key)))
    throw new UserError(
      "Unsupported access policy. Use the Go runtime for access and query policies.",
    );
  if (Object.hasOwn(spec, "contextPolicy") && !Array.isArray(spec.contextPolicy?.rules))
    throw new UserError("Unsupported context policy. Provide a version and explicit rules.");
  const raw = spec.permissions;
  if (raw === undefined) return;
  const keys = new Set(operations.map(permissionOf));
  if (
    !raw ||
    typeof raw !== "object" ||
    Array.isArray(raw) ||
    !Object.entries(raw).every(([k, v]) => keys.has(k) && permission(v))
  )
    throw new UserError("Check permission overrides. Use named grants such as inventory:read.");
}

function seedRoles(bytes) {
  const roles = new Map();
  try {
    const raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    // Count keys outside JSON strings. JSON.parse alone would accept two
    // permissions arrays for one role and silently select the last one.
    let keys = 0;
    const rows = JSON.parse(raw, (_, value) => {
      if (value && typeof value === "object" && !Array.isArray(value)) keys += Object.keys(value).length;
      return value;
    });
    for (const [token] of raw.matchAll(/"(?:[^"\\]|\\.)*"|:/gu)) if (token === ":") keys--;
    if (keys || !Array.isArray(rows) || !rows.length) throw Error();
    for (const { name, permissions } of rows) {
      if (!label(name) || roles.has(name) || !Array.isArray(permissions) || !permissions.every(grant))
        throw Error();
      roles.set(name, permissions);
    }
  } catch {
    throw new UserError(
      "Check the IAM role seed. Use a JSON list of distinct role names and permission arrays.",
    );
  }
  return roles;
}

function routes(spec) {
  const queries = new Set(spec.customActions.filter((a) => a.projection).map((a) => a.name));
  return routeEntries(spec).map((route) => {
    // The generated records hook requires the module read grant as well
    // as the action grant, including for calls that bypass the HTTP router.
    const needs = new Set([route.permission]);
    if (queries.has(route.action) || route.documentRead) needs.add(spec.permissions.read);
    const required = [...needs];
    if (!label(route.action) || !required.every(permission))
      throw new UserError("Check the declared module route permissions.");
    return { ...route, required };
  });
}

const allows = (grants, required) => required.every((p) => hasPermission(grants, p));

function matrix(modules, roles) {
  const rows = ["role\tmodule\taction\tpermission\troute grant"];
  // Bound the role × route expansion before emitting even the first row.
  let remaining = 32 << 20;
  for (const [name, spec] of modules) {
    for (const { action, required } of routes(spec)) {
      const row = [name, action, required.join(" + ")].join("\t");
      function add(role, decision) {
        const line = [role, row, decision].join("\t");
        remaining -= Buffer.byteLength(line) + 1;
        if (remaining < 0)
          throw new UserError("The role matrix exceeds 32 MiB. Use permissions explain for one action.");
        rows.push(line);
      }
      if (!roles.size) add("-", "unassigned");
      for (const [role, grants] of roles)
        add(JSON.stringify(role), allows(grants, required) ? "allow" : "deny");
    }
  }
  console.error(scope, "The matrix shows route grants only.");
  return rows.join("\n");
}

function inspect(modules, iam, seed, command, options) {
  if (!iam && (seed || [...modules.values()].some((spec) => spec.domain === "iam")))
    throw new UserError("Check the IAM modules and role seed before inspecting their grants.");
  const roles = iam ? seedRoles(seed) : new Map();
  if (command === "matrix") return matrix(modules, roles);
  const { actor, module: name, action, grants } = options;
  if (!label(actor) || !modules.has(name))
    throw new UserError("Choose a synthetic actor and an existing module.");
  const spec = modules.get(name);
  const route = routes(spec).find((r) => r.action === action);
  if (!route) throw new UserError("Unknown action. Choose an action listed by kimepop routes.");
  const assigned = grants === undefined ? roles.get(actor) || [] : grants.split(",");
  if (!assigned.every(grant)) throw new UserError("Use comma-separated permission grants or omit --grants.");
  const facts = require("./permissionFacts").inspect(spec, options, assigned);
  const matched = allows(assigned, route.required);
  const allowed = matched && facts.allowed;
  return [
    [
      allowed ? "allow" : "deny",
      route.required.join(" + "),
      matched ? "(" + facts.reason + ")" : "(missing grant)",
    ].join(" "),
    scope + " " + facts.scope,
  ].join("\n");
}

module.exports = { inspect, checkDeclaration, routes, seedRoles };
