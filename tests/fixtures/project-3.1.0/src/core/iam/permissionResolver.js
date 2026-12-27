const { hasPermission } = require("../utils/authorize");

/**
 * Turns a user's roles and direct grants into the permission list an access
 * token carries (CLAUDE.md §15.2).
 *
 * Wildcards are deliberately NOT expanded here. `authorize()` already knows
 * how to interpret `*` and `resource:*`, and this codebase has twice been
 * bitten by two places deriving the same thing independently. A role granting
 * `*` resolves to `["*"]`, and the matcher does the rest.
 */

const isGrantList = (value) =>
  Array.isArray(value) && value.every((entry) => typeof entry === "string");

const isObjectLike = (value) => value !== null && typeof value === "object";

function resolvePermissions({
  roles = [],
  directPermissions = [],
  roleCatalogue = {},
} = {}) {
  const granted = new Set();

  const safeRoles = Array.isArray(roles) ? roles : [];
  const safeCatalogue = isObjectLike(roleCatalogue) ? roleCatalogue : {};
  const safeDirectPermissions = Array.isArray(directPermissions) ? directPermissions : [];

  for (const role of safeRoles) {
    const grants = safeCatalogue[role];
    if (!isGrantList(grants)) continue;
    for (const grant of grants) granted.add(grant);
  }

  if (isGrantList(safeDirectPermissions)) {
    for (const grant of safeDirectPermissions) granted.add(grant);
  }

  // Sorted so an unchanged permission set produces an unchanged token payload.
  return [...granted].sort();
}

/**
 * Expands wildcards against a known catalogue. For display only — an admin
 * screen showing what a role actually confers. Never use this to make an
 * access decision; `authorize()` is the authority.
 *
 * Always returns an array, never a boolean. An empty array means no match.
 * Do not use this in conditional branches expecting a boolean; use `if
 * (expandPermissions(...).length > 0)` if testing for match. The only
 * authoritative access decision is made by `authorize()`.
 */
function expandPermissions(granted = [], catalogue = []) {
  const known = Array.isArray(catalogue) ? catalogue : [];
  const out = new Set();

  for (const permission of known) {
    if (hasPermission(granted, permission)) out.add(permission);
  }

  return [...out].sort();
}

module.exports = { resolvePermissions, expandPermissions };
