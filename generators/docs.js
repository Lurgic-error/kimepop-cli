/** Emits the §22 module README sections that are derivable from the spec. */

const { routePathOf } = require("../utils/modulePaths");
const { actionRoutePath } = require("../templates/core/utils/actionRoutes");
const { lookupAction } = require("../utils/customActions");
const { referencedByLabels } = require("./references");

const article = (word) => (/^[aeiou]/i.test(word) ? "an" : "a");

// Both the CLI and generated API guide consume these resolved routes.
function routeEntries(spec) {
  const { naming, actions, permissions, bulk } = spec;
  const base = `/api/v1/${routePathOf(spec)}`;
  const id = `{${naming.idField}}`;

  const rows = [];
  const add = (action, method, path, permission, description) =>
    rows.push({ action, method, path, permission, description });

  if (actions.includes("list")) {
    add("list", "GET", base, permissions.read, `List ${naming.camelPlural} (paginated, archived excluded)`);
  }
  if (actions.includes("find")) {
    add("find", "GET", `${base}/${id}`, permissions.read, `Get one ${naming.camelSingular}`);
  }
  if (actions.includes("create")) {
    add("create", "POST", base, permissions.create, `Create ${article(naming.camelSingular)} ${naming.camelSingular}`);
    if (bulk) add("create", "POST", `${base}/bulk`, permissions.create, `Create up to 100 ${naming.camelPlural}`);
  }
  if (actions.includes("update")) {
    add("update", "PATCH", `${base}/${id}`, permissions.update, `Update ${article(naming.camelSingular)} ${naming.camelSingular}`);
    if (bulk) add("update", "PATCH", `${base}/bulk`, permissions.update, `Update many ${naming.camelPlural}`);
  }
  if (actions.includes("archive")) {
    add("archive", "PATCH", `${base}/${id}/archive`, permissions.archive, "Archive (reason required)");
    if (bulk) add("archive", "PATCH", `${base}/bulk/archive`, permissions.archive, "Archive many");
  }
  if (actions.includes("restore")) {
    add("restore", "PATCH", `${base}/${id}/restore`, permissions.restore, "Restore an archived record");
    if (bulk) add("restore", "PATCH", `${base}/bulk/restore`, permissions.restore, "Restore many");
  }
  if (actions.includes("changeStatus")) {
    add("changeStatus", "PATCH", `${base}/${id}/status`, permissions.changeStatus, "Change status (transition rules enforced)");
  }
  if (actions.includes("delete")) {
    add("delete", "DELETE", `${base}/${id}`, permissions.delete, "Permanent delete (reason required) — restricted (§15.5)");
    if (bulk) add("delete", "DELETE", `${base}/bulk`, permissions.delete, "Permanent bulk delete — restricted");
  }

  // design §2 — the built-in lookup, routed before every custom action.
  const lookup = lookupAction(spec);
  if (lookup) {
    add(
      lookup.name,
      "GET",
      `${base}${actionRoutePath(lookup, id)}`,
      lookup.permission,
      `Resolve ids or prefix-search labels (\`?ids=\` or \`?q=\`)`
    );
  }

  for (const route of require("../utils/documentOptions").routes(spec)) {
    const summary = {
      unarchive:"Restore an archived record using the restore grant",
      export:"Download one CSV page with the record ID and ordered public columns",
      uploadFile:"Upload one attachment using multipart field file. Optionally send X-Kimepop-Parent-Version once with the reviewed positive record version. Invalid versions return 400. Reload and review the record after a 409 conflict",
      listFiles:"List active record attachments",
      downloadFile:"Download a verified attachment",
      deleteFile:"Delete an attachment with a reason",
    }[route.name];
    add(route.name,route.method,base+route.path.replace("{id}",id),route.permission,
      summary+(route.read ? ". Also requires "+route.read : ""));
    if (route.read) rows.at(-1).documentRead = true;
  }
  for (const action of spec.customActions || []) {
    add(
      action.name,
      action.method.toUpperCase(),
      `${base}${actionRoutePath(action, id)}`,
      action.permission,
      actionDescription(action)
    );
  }

  return rows;
}

function routeTable(spec) {
  const rows = routeEntries(spec).map(({ method, path, permission, description }) =>
    `| ${method} | \`${path}\` | \`${permission}\` | ${description} |`
  );
  return ["| Method | Path | Permission | Description |", "|---|---|---|---|", ...rows].join("\n");
}

/**
 * An action's precondition and outcome for API.md: `draft → issued`,
 * `→ cancelled` when only `to` is declared, `requires status draft` when only
 * `from`, null when neither.
 */
function fromToText(action) {
  if (action.from && action.to) return `${action.from.join(", ")} → ${action.to.join(", ")}`;
  if (action.to) return `→ ${action.to.join(", ")}`;
  if (action.from) return `requires status ${action.from.join(" or ")}`;
  return null;
}

/** `"<name> — <from/to>"` for a record action with a precondition/outcome, else `"<name>"`. */
function actionDescription(action) {
  const fromTo = fromToText(action);
  return fromTo ? `${action.name} — ${fromTo}` : action.name;
}

/** `"field ← now|actor|input.x|<literal JSON>"`, joined by `, `; `—` when empty. */
function formatActionSet(action) {
  if (!action.set.length) return "—";
  return action.set
    .map((s) => {
      let value;
      if (s.source === "now" || s.source === "actor") value = s.source;
      else if (s.source === "input") value = `input.${s.value}`;
      else value = JSON.stringify(s.value);
      return `${s.field} ← ${value}`;
    })
    .join(", ");
}

/** The §3 "Actions" section — one row per custom action, omitted entirely when there are none. */
function actionsTable(spec) {
  if (!spec.customActions || !spec.customActions.length) return "";
  const base = `/api/v1/${routePathOf(spec)}`;
  const id = `{${spec.naming.idField}}`;

  const rows = spec.customActions.map((action) => {
    const route = `${action.method.toUpperCase()} ${base}${actionRoutePath(action, id)}`;
    const fromTo = fromToText(action) || "—";
    const uses = action.uses.length ? action.uses.join(", ") : "—";
    const event = action.eventName ? `\`${action.eventName}\`` : "—";
    return `| \`${action.name}\` | \`${route}\` | \`${action.permission}\` | ${fromTo} | ${formatActionSet(action)} | ${uses} | ${action.transaction ? "yes" : "no"} | ${event} |`;
  });

  return `
## Actions

| Action | Route | Permission | From → To | Sets | Uses | Transaction | Event |
|---|---|---|---|---|---|---|---|
${rows.join("\n")}
`;
}

/** The filters and sort keys GET <base> accepts — read from the same lists the validator uses. */
function listQuery(spec) {
  if (!spec.actions.includes("list")) return "";
  const filters = [
    ...spec.queryableFields.filter((f) => f.filterable).map((f) => f.name),
    ...(spec.statuses ? ["status"] : []),
  ];
  const code = (names) => names.map((n) => `\`${n}\``).join(", ");
  return `
Filters on \`GET /api/v1/${routePathOf(spec)}\`: ${filters.length ? code(filters) : "none"}.
Sortable by: ${code(spec.sortableFields)}.
`;
}

function fieldTable(spec) {
  if (!spec.fields.length) {
    return "_No domain fields declared yet. Add them to the spec and re-run `kimepop generate`._";
  }
  const rows = spec.fields.map((f) => {
    const type = f.array ? `${f.type}[]` : f.type;
    const constraints = [];
    if (f.values) constraints.push(f.values.join(" \\| "));
    if (f.ref) constraints.push(`ref: ${f.ref}`);
    if (f.min !== undefined) constraints.push(`min ${f.min}`);
    if (f.max !== undefined) constraints.push(`max ${f.max}`);
    if (f.minLength !== undefined) constraints.push(`≥ ${f.minLength} chars`);
    if (f.maxLength !== undefined) constraints.push(`≤ ${f.maxLength} chars`);
    if (f.unique) constraints.push("unique");
    // design §3 — a ref's constraint is the module it points at; the
    // References section below carries the rest (checks, copies, guards).
    if (f.type === "ref") constraints.push(`→ \`${f.target || f.to}\``);
    // A copy field is not a field a client fills: it mirrors one on the target.
    if (f.copyOf) constraints.push(`copied from \`${f.copyOf.ref}.${f.copyOf.source}\``);
    // §13 — an inputOnly field (e.g. a plaintext password) is accepted and
    // validated on create, but nothing persists it: it is not a stored
    // field, so it must not be listed here as if it were one.
    if (f.inputOnly) constraints.push("**request only — not stored**");
    if (f.classification) constraints.push("**restricted** · separate field permissions");
    // The parent reference and `updatable: false` fields are fixed at
    // creation: the generic PATCH refuses them (generators/validators.js).
    if (f.parent) constraints.push("parent reference");
    else if (!f.updatable && !f.inputOnly && !f.internal) constraints.push("set on create only");
    return `| \`${f.name}\` | ${type} | ${f.required ? "yes" : "no"} | ${constraints.join(", ") || "—"} | ${f.description || ""} |`;
  });
  return [
    "| Field | Type | Required | Constraints | Notes |",
    "|---|---|---|---|---|",
    ...rows,
  ].join("\n");
}

/**
 * The §3 "References" section — one row per `ref` field, omitted entirely
 * when the module declares none. Everything a reader needs to predict a 422:
 * what is checked on write, what is copied, and what the target may no longer
 * do while this record points at it.
 */
function referencesTable(spec) {
  const refs = spec.refFields || [];
  if (!refs.length) return "";

  const code = (v) => `\`${v}\``;
  const rows = refs.map((ref) => {
    const checks = ref.check
      ? [
          "exists",
          ref.refStatus ? `status ${ref.refStatus.map(code).join(" or ")}` : null,
          ref.within ? `within ${code(ref.within)}` : null,
        ]
          .filter(Boolean)
          .join(", ")
      : `none (${code("check: false")})`;
    const copies = (ref.copy || []).length
      ? `${ref.copy.map((c) => `${code(c.local)} ← ${code(c.source)}`).join(", ")} (${ref.mode})`
      : "—";
    return `| ${code(ref.name)} | ${code(ref.target || ref.to)} | ${ref.array ? "yes" : "no"} | ${checks} | ${copies} | ${ref.onDelete} | ${ref.onArchive} |`;
  });

  return `
## References

| Field | Target | Many | Checks | Copies | On delete | On archive |
|---|---|---|---|---|---|---|
${rows.join("\n")}

Checks run on create, bulk create, update and any action whose hook changes a
reference — on the value in effect after the write, not on the change set.
A failed check answers 422 \`BUSINESS_RULE_ERROR\` naming the field.
`;
}

/**
 * The §3 "Referenced by" section — what other modules point at this one, and
 * what that stops this record from doing. Omitted when nothing references it.
 */
function referencedByTable(spec) {
  const entries = spec.referencedBy || [];
  if (!entries.length) return "";

  const code = (v) => `\`${v}\``;
  const rows = entries.map(
    (entry) =>
      `| ${code(entry.module)} | ${code(entry.field)}${entry.array ? " (many)" : ""} | ${entry.onDelete} | ${entry.onArchive} |`
  );
  const restricts = entries.some((e) => e.onDelete === "restrict" || e.onArchive === "restrict");
  // The refusal message, with this module's own labels — the same ones
  // _generated/referencedBy.js uses (CLAUDE.md — one derivation, one place).
  const exampleLabel = referencedByLabels(entries)[
    entries.findIndex((e) => e.onDelete === "restrict" || e.onArchive === "restrict")
  ];

  return `
## Referenced by

| Module | Field | On delete | On archive |
|---|---|---|---|
${rows.join("\n")}
${
  restricts
    ? `
A \`restrict\` entry refuses the operation with 422 while referring records
exist, naming how many: \`${spec.naming.camelSingular} <id> is referenced by 14 ${exampleLabel}\`.
A delete counts archived referrers too; an archive counts only live ones.
`
    : `
Every entry allows both operations, so nothing here blocks an archive or a
delete of ${article(spec.naming.camelSingular)} ${spec.naming.camelSingular} — the references are simply left dangling.
`
}`;
}

function lifecycle(spec) {
  if (!spec.statuses) {
    return "This entity has no workflow status. It tracks `isArchived` only (archive ⇄ restore).";
  }
  const lines = [
    `Statuses: ${spec.statuses.map((s) => `\`${s}\``).join(", ")}. Initial: \`${spec.initialStatus}\`.`,
    "",
  ];
  if (spec.managedStatuses.length) {
    lines.push(
      `Managed (set only by use cases): ${spec.managedStatuses.map((s) => `\`${s}\``).join(", ")}.`,
      ""
    );
  }
  if (spec.transitions) {
    lines.push("| From | Allowed next |", "|---|---|");
    for (const [from, targets] of Object.entries(spec.transitions)) {
      lines.push(
        `| \`${from}\` | ${targets.length ? targets.map((t) => `\`${t}\``).join(", ") : "_terminal_"} |`
      );
    }
    lines.push(
      "",
      "Transitions are enforced by the entity (§6.4). Any move not listed above throws a `BusinessRuleError` (422)."
    );
  }
  return lines.join("\n");
}

function eventList(spec) {
  const { naming, actions, bulk } = spec;
  const { generateEvents } = require("./events");
  const source = generateEvents(spec);
  const names = [...source.matchAll(/"([A-Z][A-Z0-9_]*)"/g)].map((m) => m[1]);
  return names.map((n) => `- \`${n}\``).join("\n");
}

/** The generated API reference — always overwritten. */
function generateApiDoc(spec) {
  const { naming } = spec;

  return `# ${naming.singular} — API reference

${spec.description}

## Fields

${fieldTable(spec)}

Every record additionally carries the framework's base fields (§7.4):
\`${naming.idField}\`, \`isArchived\`, \`archivedAt\`, \`archivedBy\`, \`archiveReason\`,
\`createdAt\`, \`createdBy\`, \`lastModifiedAt\`, \`lastModifiedBy\`, \`version\`, \`metadata\`${
    spec.statuses ? ", `status`" : ""
  }.
${referencesTable(spec)}${referencedByTable(spec)}
## Status lifecycle

${lifecycle(spec)}

## Routes

${routeTable(spec)}
${listQuery(spec)}
All routes require authentication. Permissions are checked by \`authorize()\`
before the controller runs (§11.2).
${actionsTable(spec)}
## Permissions

${Object.values(spec.permissions)
  .map((p) => `- \`${p}\``)
  .join("\n")}

## Events published

${eventList(spec)}

Every payload follows the §12.2 envelope: \`eventId\`, \`eventName\`, \`actor\`,
\`entity\`, \`previous\`, \`changes\`, \`reason\`, \`metadata\`, \`correlationId\`,
\`occurredAt\`.

## Response shapes

Success (§17.1) — \`{ success, message, data, meta? }\`.
Failure (§17.2) — \`{ success: false, message, error: { code, details } }\`.
Lists carry \`meta: { page, limit, total, pages, hasNext, hasPrev }\` (§17.3).
`;
}

/** The authored README — written once, then it is yours. */
function generateModuleReadme(spec) {
  const { naming } = spec;

  return `# ${naming.singular} Module

## Purpose

${spec.description}

## Business Context

${spec.businessContext || "> _Document the business problem this module solves, the stakeholders, and any compliance drivers._"}

## Main Entities

- **${naming.singular}** — aggregate root, identified by \`${naming.idField}\`.

## Value Objects

- **ActorSnapshot** — \`createdBy\`, \`lastModifiedBy\`, \`archivedBy\`.

## Business Rules

> _Rules that cannot be expressed as a field constraint go in the \`validate\`
> hook in \`entities/${naming.camelSingular}.js\`. Document them here._

## Status Lifecycle

${lifecycle(spec)}

## Routes, Permissions and Events

See [\`docs/API.md\`](./docs/API.md) — generated from
\`${naming.camelSingular}.spec.js\` and always current.

## Policies and Access Scope

> _Ownership and scope rules (§15.3) live in \`policies/${naming.camelSingular}.policy.js\`._

## Events Handled

> _Subscriptions to other modules' events go in \`handlers/\`._

## Audit Logs Produced

Every lifecycle event writes an audit record via the audit middleware wired
in \`handlers/${naming.camelSingular}Handlers.js\` (§16.3).

## Dependencies

> _List other modules or external services this one calls._

## Testing Notes

- \`tests/_generated/\` is derived from the spec and re-written on every
  \`kimepop generate\`. Do not edit it.
- \`tests/${naming.camelSingular}.test.js\` is yours — put domain rules,
  workflow scenarios and integration tests there.

## Known Constraints

> _Document anything a future maintainer would be surprised by._
`;
}

module.exports = {
  generateApiDoc,
  generateModuleReadme,
  routeTable,
  routeEntries,
  listQuery,
  fieldTable,
  lifecycle,
  actionsTable,
  referencesTable,
  referencedByTable,
};
