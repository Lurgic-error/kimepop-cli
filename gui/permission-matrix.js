// Offline operator preview only. No live identity, external issuer or record
// is queried. Never use these rows as authorization or persist the seed.
const fs = require("node:fs");
const path = require("node:path");
const { isDeepStrictEqual } = require("node:util");
const { UserError } = require("../utils/project");
const { seedRoles } = require("../commands/inspectPermissions");
const { hasPermission } = require("../templates/core/utils/authorize");
const { readComparisonJSON } = require("./web/api-diff.mjs");
const { annotate, checkedRoutes } = require("./permission-example");

const stock = {
  name: "administrator",
  description: "Full access to every module.",
  permissions: ["*"],
  isSystem: true,
};
const fields = new Set(Object.keys(stock));
const keys = new Set(["action", "archiveScope", "revision", "consoleOrigin"]);
function readJSON(root, files, name) {
  const bytes = files.get(name)?.data;
  if (!bytes?.length || bytes.length > 1 << 20) throw Error();
  const stat = fs.lstatSync(path.join(root, name));
  if (!stat.isFile() || stat.nlink !== 1) throw Error();
  return readComparisonJSON(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}

function savedRoles({ root, design, info }, { files, sources }) {
  const go = design.runtime === "go";
  const dir = (go ? "internal/" : "src/") + "modules/roles/";
  const seed = dir + "seed/roles.json";
  try {
    if (!info.iam) {
      if (files.has(seed) || [...sources.values()].some((s) => s.spec.domain === "iam")) throw Error();
      // No local seed to match. In particular, a separate issuer's seed
      // cannot be substituted for the selected service's declarations.
      return { seed: null, roles: [] };
    }
    const rows = readJSON(root, files, seed);
    if (!Array.isArray(rows) || rows.length > 128) throw Error();
    // Require the same names, grants and wildcards as the CLI. Reject
    // additional policy constructs rather than ignoring their meaning.
    // An explicit empty role list is valid under Go's checkSeed. Keep
    // Node's requirement for at least one role on an installed issuer.
    const grants = go && rows.length === 0 ? new Map() : seedRoles(files.get(seed).data);
    const catalogue = go ? readJSON(root, files, dir + "permissions.json") : [];
    if (!Array.isArray(catalogue) || !catalogue.every((entry) => typeof entry === "string" && entry))
      throw Error();
    const registered = go ? new Set(catalogue) : null;
    if (registered && (!registered.has("*") || registered.size !== catalogue.length)) throw Error();
    const names = new Set();
    const roles = rows.map((row, i) => {
      const key = row.name.normalize("NFC").toLowerCase();
      const assigned = grants.get(row.name);
      if (
        names.has(key) ||
        Object.keys(row).some((name) => !fields.has(name)) ||
        (row.description !== undefined && typeof row.description !== "string") ||
        (row.isSystem !== undefined && typeof row.isSystem !== "boolean") ||
        !assigned ||
        assigned.length > 1024 ||
        (registered && assigned.some((grant) => grant !== "*" && !registered.has(grant)))
      )
        throw Error();
      names.add(key);
      return { label: isDeepStrictEqual(row, stock) ? stock.name : "Role " + (i + 1), assigned };
    });
    return { roles, seed };
  } catch {
    throw new UserError(
      "Check the saved role seed in " +
        seed +
        ". Use distinct roles and explicit grants" +
        (go ? " from the generated permissions.json" : "") +
        ", then refresh API documentation.",
    );
  }
}

function matrix(context, d) {
  if (Object.keys(d).some((key) => !keys.has(key)))
    throw new UserError("Use the permission matrix for the selected service only.");
  const { info, design, revision } = context;
  annotate(info, design);
  const saved = checkedRoutes(context);
  const { seed, roles } = savedRoles(context, saved);
  const supported = info.routes.filter((route) => route.example);
  if (supported.length * Math.max(roles.length, 1) > 10000)
    throw new UserError("Use the local permissions matrix CLI for more than 10,000 decisions.");
  const rows = [];
  for (const route of supported) {
    const { action, required } = route.example;
    try {
      saved.verify(route, route.example);
    } catch {
      // Neither source diagnostics nor a partial result are public.
      throw new UserError(
        "The matrix needs matching saved policies and generated routes. Review the service source, regenerate and refresh.",
      );
    }
    const record = { module: route.module, action, required };
    if (!roles.length) rows.push({ ...record, role: null, decision: "unassigned" });
    for (const { label, assigned } of roles) {
      const allowed = required.every((grant) => hasPermission(assigned, grant));
      rows.push({ ...record, role: label, decision: allowed ? "allow" : "deny" });
    }
  }
  return { revision, seed, roles: roles.length, excluded: info.routes.length - supported.length, rows };
}
module.exports = { matrix };
