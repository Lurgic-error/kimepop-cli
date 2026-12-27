const {
  FIELD_TYPES,
  ALL_ACTIONS,
  ACTION_TO_PERMISSION,
  RESERVED_FIELDS,
} = require("../utils/spec");
const { MAX_IDS, SEARCH_LIMIT } = require("../templates/core/utils/lookupLimits");

/**
 * The spec reference written to every project at docs/_generated/KIMEPOP.md.
 *
 * Lists come from utils/spec.js wherever it exports them (field types,
 * actions, permissions, reserved fields). What utils/spec.js does not export
 * as a list — the field options and the route each action maps to — is
 * described here, and tests/kimepopReference.test.js fails when either falls
 * out of step with normalizeField or ALL_ACTIONS, so a new option cannot
 * ship undocumented.
 */

const FIELD_OPTIONS = Object.freeze({
  required: "Must be present on create. Enforced by the create validator, the entity and the schema. Shorthand: `name:string!`.",
  array: "The field holds a list of the type. Defaults to `[]`. Shorthand: `tags:string[]`.",
  values: "Allowed values of an `enum` field (required for `enum`). Shorthand: `category:enum(ICT,Furniture)`.",
  ref: "Model an `objectId` field points at (required for `objectId`). Shorthand: `office:objectId(office)`.",
  default: "Value applied when the create request omits the field.",
  dynamicDefault: "Use `now` for UTC date or timestamp fields, `today` for dateOnly, or `uuid` for a random UUID. Applies to omitted fields on create.",
  computed: "A versioned formula with `op`, `args` and optional `rounding` for server-calculated decimal or dateOnly values.",
  index: "Adds a single-field index. Index only what is queried (§7.6).",
  unique: "Adds a unique index; implies `index`.",
  trim: "Trims `string`, `text` and `email` values. On by default for those types; set `false` to keep whitespace.",
  lowercase: "Lowercases the value on save (mongoose `lowercase`).",
  min: "Smallest allowed number. Checked by the entity and the schema.",
  max: "Largest allowed number. Checked by the entity and the schema.",
  minLength: "Shortest allowed string (after trimming). Checked by the entity and the schema.",
  maxLength: "Longest allowed string. Checked by the entity and the schema.",
  pattern: "A RegExp literal each value must match, e.g. `pattern: /^[A-Z]{3}-\\d+$/`. Checked by the entity.",
  immutable: "Mongoose refuses to change the stored value once the record exists.",
  internal: "Server-owned and persisted: never accepted from a request, never in request schemas. Set it from a use case.",
  inputOnly: "Accepted and validated on create, never persisted or returned (a plaintext password). Strip it in the create use case. Cannot combine with `internal`.",
  updatable: "Default `true`. `false` makes the field settable on create only; the generic `PATCH /:id` answers 400 if it is sent. Authored use cases may still change it through `entity.update()`.",
  parent: "Marks the field holding the parent record's id in a sub-module (a `string` or `ref` field; normalised as a `ref` to the parent). Implies `required` and `updatable: false`. A sub-module spec declares exactly one; create answers 422 when the parent does not exist.",
  to: "Module path a `ref` field points at (required for `ref`), e.g. `client` or `project/milestone`. Shorthand: `client:ref(client)!`, `approvers:ref(user)[]`. A ref holds the target's id string.",
  refStatus: "Written `status` in the spec: the statuses the referenced record must be in, e.g. `status: [\"active\"]`. Default: any status.",
  within: "Names another single `ref` field on this spec; the target's field of that name must equal this record's value (an engagement within its client).",
  copy: "`{ localField: targetField }` — each local field is generated as an `internal`, persisted field typed like its source and filled from the target.",
  mode: "With `copy`: `snapshot` (default) sets copies when the ref is set or changes; `sync` also rewrites them when the target changes. `sync` is refused on array refs.",
  onDelete: "`restrict` (default) refuses hard delete of the target while any record references it; `allow` permits it.",
  onArchive: "`allow` (default); `restrict` refuses archiving the target while non-archived records reference it.",
  check: "Default `true` on `ref`. `false` skips the existence, `status` and `within` checks; cannot combine with those or `copy`.",
  copyOf: "Set by kimepop, not declared: `{ ref, source }` on a field synthesised from a ref's `copy`.",
  description: "Human description, copied into the OpenAPI schema and docs/API.md.",
  example: "Example value for OpenAPI and the fixture value in the derived tests (number, integer, boolean, date, enum and string fields; an example of the wrong type, an unparseable date or a value outside an enum's `values` is ignored). Derived from the type when omitted — every `date` then gets the same instant, so give related fields examples that agree (`endsAt` after `startsAt`, an `internal` duration matching both) when the authored `validate` hook compares them. On an `array` field, give the list it holds (`[\"client:read\"]`) or one item of it.",
  searchable: "Includes the field in the model's text index. Only fields marked `searchable` are text-indexed.",
  filterable: "Accepted as an exact-match filter on `GET /` (list). Default `true` for `string`, `email`, `enum`, `boolean`, `objectId` and `ref`; `false` elsewhere. Applies to `updatable: false` and parent fields too; every persisted, non-internal field is sortable.",
  inList: "Default `true`. Reserved for list projections; no generator reads it yet.",
});

/** Route each action is served at, relative to the module's mounted path. */
const ACTION_ROUTES = Object.freeze({
  find: { single: "GET /:id", bulk: null },
  list: { single: "GET /", bulk: null },
  create: { single: "POST /", bulk: "POST /bulk" },
  update: { single: "PATCH /:id", bulk: "PATCH /bulk" },
  archive: { single: "PATCH /:id/archive", bulk: "PATCH /bulk/archive" },
  restore: { single: "PATCH /:id/restore", bulk: "PATCH /bulk/restore" },
  delete: { single: "DELETE /:id", bulk: "DELETE /bulk" },
  changeStatus: { single: "PATCH /:id/status", bulk: null },
});

const MODULE_OPTIONS = Object.freeze([
  ["name", "Required. The entity name; drives the id field (`<camel>Id`), events, files and routes."],
  ["singular", "Override the derived singular (`--singular`). Use it when inflection reads wrong."],
  ["plural", "Override the derived plural (`--plural`). A name whose singular equals its plural is refused — set one of these."],
  ["domain", "Business domain. Prefixes event names: `<DOMAIN>_<ENTITY>_<ACTION>` (omitted when it equals the entity)."],
  ["basePath", "URL segment the module mounts at under `/api/v1`. Defaults to the kebab-case plural. A sub-module mounts at `/api/v1/<parent path>/<basePath>`."],
  ["description", "One-line purpose; used in the README, docs/API.md and the OpenAPI tag description."],
  ["businessContext", "Longer context for the README's Business Context section."],
  ["display", "Field name or array of `string`/`text`/`email` field names. A record's lookup `label` joins every display field in order, space-separated, skipping empty ones; the first is the one `GET /lookup?q=` prefix-searches and the schema generator indexes. Default: the first required `string`/`text`/`email` field, else the id field."],
  ["fields", "Field declarations: `{ <name>: { type, ...options } }` or `{ <name>: \"<type>\" }`; the string form also takes the `--fields` shorthand (`\"enum(a,b)!\"`, `\"string[]\"`)."],
  ["statuses", "The status lifecycle (see below). Omit for an entity with no workflow."],
  ["initialStatus", "Status a new record starts in. Defaults to the first status."],
  ["transitions", "Allowed moves between statuses (see below)."],
  ["scenarios", "Fictional workflow rule examples with explicit expected outcomes. Keep sensitive facts out of scenarios."],
  ["softDelete", "Enable recoverable removal with a version and trashReason. Restore retains a simple status. Managed workflows, archived status, custom storage, numbered records and nested modules are excluded."],
  ["ruleLibrary", "Versioned rule definitions shared through explicit field mappings. Review affected consumers when publishing a new version."],
  ["schedule", "Deadline checks for a workflow. Declare the version, first run, interval and retry limits. Generated Go services run these checks through the separate deadlines worker."],
  ["existingTable", "Go PostgreSQL only. Maps selected columns of an existing table to read-only List and Find routes. Node.js rejects this option."],
  ["contextPolicy", "Versioned access rules for role, tenant, organization, purpose, assignment and field permissions. A matching denial wins. On Node.js use a top-level business module with record actions."],
  ["storage", "Use `relational` for a typed table on SQLite or PostgreSQL. Declare 1–40 scalar fields and use relational targets for checked foreign keys. Review and apply the migration revision before startup."],
  ["relations", "Name one-hop expansions on relational list and detail routes. Set module, via and fields, with forward for an outgoing reference or limit for a reverse collection. Request named relations with expand."],
  ["recordScope", "Limit a top-level business module to its creator (`creator`) or to the participants in its assigned workflow (`assigned`). The issuer supplies identity and assignments."],
  ["iam", "Reserved identity-module marker. Business record scopes cannot be applied to IAM modules."],
  ["workflowPolicy", "Optional rules for declared workflow transitions. The generator validates them against the module’s transitions and custom actions."],
  ["managedStatuses", "Statuses only authored use cases may set (see below)."],
  ["actions", "Which generated actions exist (see below). Defaults to all of them."],
  ["idempotencySeconds", "Optional retry window for individual JSON creates and updates. Use a whole number from 1 to 2,592,000 seconds on a business module with Find and at least one of Create or Update enabled. Send a new `Idempotency-Key` for each operation and reuse it only for an identical retry within the window. Omit this option to disable replay."],
  ["customActions", "Custom endpoints beyond the standard set, keyed by camelCase action name: `{ issue: { from: [\"draft\"], to: \"issued\", set: { issuedOn: \"now\" }, event: \"ISSUED\" } }`. Keys: `target` (record | collection | query), `method`, `path`, `from`, `to`, `input`, `set`, `uses`, `transaction`, `event`, `permission`, `name`."],
  ["indexes", "Extra indexes: `[{ fields: { status: 1, office: 1 }, options: { unique: true } }]`. MongoDB names an index after its keys, so one that shares its keys with another index needs `options.name`; `kimepop doctor` reports a clash."],
  ["bulk", "Default `true`. `false` omits the `/bulk` routes and use cases."],
  ["permissions", "Override permission names by permission action, e.g. `{ read: \"inventory:view\" }`. Default `<camel>:<action>`."],
]);

// design §1 — one entry per key `customActions.<name>` may carry, keyed the
// same way `utils/customActions.js#ACTION_KEYS` validates them.
// tests/kimepopReference.test.js scans utils/customActions.js for every
// `raw.<key>` it reads and fails if this object and that scan disagree.
const CUSTOM_ACTION_OPTIONS = Object.freeze([
  ["output", "Authored query and collection actions can declare 1–16 public scalar response fields in `data`. Wrong types, missing required fields and extra keys fail before event publication."],
  ["projection", "For `builtin: records` GET queries, declare `filters` (1–4 required alias-to-field equalities), `columns` (1–8 public response aliases), and `limit` (1–50). Requires the action grant, enabled List and its read permission. Returns `{ items, truncated }`."],
  ["builtin", "Record query, workflow catalog (`workflow`, GET query), declared destinations and terminal flag (`transitions`, GET with one required `stage` from the declared statuses), or module event (`publish`, POST collection with a required reason of up to 180 characters). Requires an explicit permission."],
  ["target", "`record` → `/:id/<path>`; `collection` → `/<path>`; `query` → `GET /<path>`. Default `record`."],
  ["method", "`POST` or `PATCH` for record/collection; a query is always `GET`. Default `PATCH` for record, `POST` for collection."],
  ["path", "One kebab-case segment. Default: kebab-case of the action name."],
  ["from", "Statuses the record must be in (record only). Default: no precondition."],
  ["to", "Status or statuses the action produces (record only). Default: status unchanged."],
  ["input", "Fields in the existing shorthand or object form — the request body for record/collection, the query string for a query. Default: none."],
  ["set", "Per declared field: `\"now\"`, `\"actor\"`, `\"input.<field>\"`, a number, boolean or null, or `{ literal: <value> }`. Default: none."],
  ["uses", "Module paths (e.g. `sale`, `project/milestone`) whose repository, services and actions are injected. Default: none."],
  ["transaction", "Wrap the action in `withTransaction` and publish its events after commit. Default `false`."],
  ["event", "Upper-snake past-tense suffix → `<DOMAIN>_<ENTITY>_<EVENT>`. Required for record/collection; forbidden for a query."],
  ["permission", "Override the permission name. Default `<entity>:<action>` for record/collection, `<entity>:read` for a query."],
  ["name", "Override the use-case/controller key. Default `<action><Singular>`."],
]);

const CUSTOM_ACTION_HOOK_CONTRACT = Object.freeze([
  ["record", "`{ record, input, actor, session, correlationId }`", "`undefined` or `{ changes?, status?, meta?, events? }`"],
  ["collection", "`{ input, actor, session, correlationId }`", "`{ data, meta?, events? }`"],
  ["query", "`{ input, actor, correlationId }`", "`{ data, meta? }`"],
]);

const code = (s) => `\`${s}\``;

function fieldTypesTable() {
  const rows = Object.entries(FIELD_TYPES).map(([type, def]) => {
    const openapi = def.openapi.$ref
      ? def.openapi.$ref.replace("#/components/schemas/", "")
      : [def.openapi.type, def.openapi.format].filter(Boolean).join(" / ");
    return `| ${code(type)} | ${code(def.mongoose)} | ${openapi} |`;
  });
  return ["| Type | Stored as | OpenAPI |", "|---|---|---|", ...rows].join("\n");
}

function fieldOptionsList() {
  return Object.entries(FIELD_OPTIONS)
    .map(([option, text]) => `- ${code(option)} — ${text}`)
    .join("\n");
}

function actionsTable() {
  const rows = ALL_ACTIONS.map((action) => {
    const route = ACTION_ROUTES[action];
    const routes = [route.single, route.bulk].filter(Boolean).map(code).join(", ");
    return `| ${code(action)} | ${routes} | ${code(`<camel>:${ACTION_TO_PERMISSION[action]}`)} |`;
  });
  return ["| Action | Routes | Permission |", "|---|---|---|", ...rows].join("\n");
}

function customActionOptionsList() {
  return CUSTOM_ACTION_OPTIONS.map(([option, text]) => `- ${code(option)} — ${text}`).join("\n");
}

function hookContractTable() {
  const rows = CUSTOM_ACTION_HOOK_CONTRACT.map(([target, ctx, returns]) => `| ${code(target)} | ${ctx} | ${returns} |`);
  return ["| Target | `ctx` | Returns |", "|---|---|---|", ...rows].join("\n");
}

function generateKimepopReference() {
  return `# kimepop spec reference

Every module is driven by one spec file. This page lists what a spec may say.
It is regenerated on every \`kimepop generate\`; do not edit it.

## Spec file

Each module has \`src/modules/<module>/<entity>.spec.js\` (a sub-module:
\`src/modules/<module>/<sub>/<entity>.spec.js\`) exporting a plain object:

\`\`\`js
module.exports = {
  name: "asset",
  domain: "assetManagement",
  fields: {
    name: { type: "string", required: true, maxLength: 120 },
    category: { type: "enum", values: ["ICT", "Furniture"], required: true },
    serialNumber: { type: "string", unique: true, updatable: false },
  },
  statuses: ["draft", "active", "disposed", "archived"],
  initialStatus: "draft",
  transitions: { draft: ["active"], active: ["disposed", "archived"], disposed: [], archived: ["active"] },
  managedStatuses: ["disposed"],
  actions: ["find", "list", "create", "update", "archive", "restore", "changeStatus"],
};
\`\`\`

After editing it run \`kimepop generate <module>\`. Everything under
\`_generated/\`, \`tests/_generated/\` and \`docs/API.md\` is rewritten; authored
files are not. Three exceptions keep following the spec while untouched:

- the module README, on its own;
- the reference-wiring group, together, as one atomic unit: the use-cases
  barrel (\`use-cases/index.js\`) and the use cases it wires — create, the
  bulk create, update, archive, delete. If any member already on disk has
  been edited (the barrel included), none of them re-render this run
  (\`kimepop doctor\` reports the resulting gap and names
  \`kimepop upgrade\`), because the barrel is what actually supplies a new
  dependency like \`resolveReferences\` to the use cases it calls — one
  re-rendering without the other would leave a use case destructuring a
  dependency its own barrel never provides;
- each custom action's own use case (\`actions/<name>/<key>.js\`), on its
  own, independently of the wiring group above and of every other action —
  its dependencies come from \`_generated/actions.js\`, never the use-cases
  barrel, so nothing about it can disagree with anything else.

The framework owns these field names; a spec may not declare them:
${[...RESERVED_FIELDS].map(code).join(", ")}.

## Field types

${fieldTypesTable()}

\`actor\` fields use the snapshot shape from \`kimepop.config.js\`.
\`attachment\` fields hold attachment metadata, never file contents.

## Field options

${fieldOptionsList()}

## Statuses and transitions

- ${code("statuses")} — the lifecycle, e.g. \`["draft", "active", "archived"]\`. Adds a \`status\` field.
- ${code("initialStatus")} — where a new record starts. Must be listed in \`statuses\`; defaults to the first.
- ${code("transitions")} — \`{ <from>: [<to>, ...] }\`. The entity refuses any other move with 422. An absent or empty table means no workflow is declared yet: every move is allowed. Once the table has entries, a status mapped to \`[]\` or left out is terminal.
- ${code("managedStatuses")} — statuses only authored use cases may set. \`PATCH /:id/status\` answers 422 for them. Requires \`statuses\`.

Status changes go through \`PATCH /:id/status\` with \`{ "status": "<next>", "reason": "<optional>" }\`,
permission \`<camel>:changeStatus\`, event \`<DOMAIN>_<ENTITY>_STATUS_CHANGED\`.
The generic \`PATCH /:id\` rejects \`status\`. \`archived\` can only be reached
through \`PATCH /:id/archive\` (which requires a reason), never through \`/status\`.

Archive does not consult \`transitions\`: a record in any status can be
archived (its status becomes \`archived\` when \`statuses\` lists it, and is
left alone otherwise), and restore returns the record to \`initialStatus\`,
not to the status it was archived from. Archive followed by restore therefore
moves a record out of a terminal status — an invoiced time entry back to
\`draft\`, a converted enquiry back to \`new\`. Where a status must stay
final, leave \`archive\` and \`restore\` out of \`actions\`, or refuse the
move in the authored archive use case (\`previous.status\` is known there,
before \`entity.archive()\`).

From an authored use case:

\`\`\`js
const previous = await assetRepository.findById(assetId);
await enforcePolicy(assertCanAccessAsset(actor, previous), "You may not access this asset.");
const entity = makeAsset(previous).changeStatus("disposed", actor, reason);
const updated = await assetRepository.updateById(assetId, entity.toObject(), {
  expectedVersion: previous.version,
  previous,
});
eventsHandler.publish(AssetEvents.STATUS_CHANGED, makeEvent({ /* ... */ }));
\`\`\`

## Actions

\`actions\` lists what the module exposes. Unknown names are refused. When
\`statuses\` exist the default includes \`changeStatus\`, and an explicit list
must name it to keep the \`/status\` endpoint. \`changeStatus\` without
\`statuses\` is refused. \`:id\` is the module's id field, e.g. \`:assetId\`.

${actionsTable()}

\`<camel>\` is the camelCase singular, e.g. \`asset:create\`. Routes are bound
to controllers by exact key (\`createAsset\`, \`createAssets\`, \`changeAssetStatus\`, …);
a controller with any other name is not routed — register custom routes by hand.
A controller for an action the spec does not declare is not routed either, even
with an exact name: it has no permission to authorize against.

### Exposing fewer actions

\`kimepop add-module\` scaffolds a use case and a controller for every
standard action, and authored files are never deleted for you. So after
removing an action from \`actions\` (or setting \`bulk: false\`) and running
\`kimepop generate <module>\`:

1. delete that action's files from \`use-cases/\` and \`controllers/\`;
2. remove its entries from \`controllers/index.js\` (\`use-cases/index.js\`
   follows the spec by itself while it is untouched).

\`kimepop doctor\` lists exactly which files and entries are left over.

To start a top-level module with only some actions, skip \`add-module\`:
write \`<entity>.spec.js\` into an empty \`src/modules/<module>/\` folder and
run \`kimepop generate <module>\`. Only the declared actions are scaffolded,
and the module is mounted like any other.

## Custom actions

\`customActions\` declares endpoints beyond the standard set — a status move,
a cross-module operation, a read-only query — keyed by camelCase action name:

\`\`\`js
customActions: {
  issue: { from: ["draft"], to: "issued", set: { issuedOn: "now" }, event: "ISSUED" },
  cancel: {
    from: ["draft", "issued"], to: "cancelled",
    input: { reason: "string!" }, set: { cancelReason: "input.reason" },
    uses: ["sale"], transaction: true, event: "CANCELLED",
  },
  eligible: { target: "query", input: { periodFrom: "date!", periodTo: "date!" } },
},
\`\`\`

${customActionOptionsList()}

Each action gets its own authored files under \`actions/<name>/\`:
\`<name>.hook.js\` (business logic), \`<key>.js\` (use case) and
\`<key>Controller.js\`, composed by the derived \`_generated/actions.js\`
registry. The hook is called with a \`ctx\` shaped by the action's target and
returns what the use case merges into the write:

${hookContractTable()}

A record hook's \`changes\` may never carry \`status\`, \`isArchived\`,
\`archivedAt\`, \`archivedBy\` or \`archiveReason\` — declare \`to\` (or return
\`status\`) instead, so the transition table and the archived guard still
apply. \`events\` entries are \`{ name, entity?, metadata? }\` with a full event
name; they publish after the write, or after commit when \`transaction: true\`.
Such extra events are audited only if their names are in some module's event
constants (\`BILLING_SALE_RELEASED\` is, when the sale module declares a
\`RELEASED\` event); any other name is published but never audited. Each
module's handlers audit every event in its own constants, and
\`custom({ subscribe })\` to another module's event runs this module's audit
middleware too, so that event is audited once per subscribing module.

With \`transaction: true\` the hook's \`session\` is the transaction's: pass it
to every repository call. The MongoDB driver may retry a transaction callback on
transient errors, so a transactional hook must be safe to run more than once —
put external side effects (email, HTTP calls) in event handlers, which run after
commit. On a standalone MongoDB (no replica set) the action runs once without a
transaction and \`session\` is \`null\`.

Repository reads take \`{ session }\` as the writes do (\`findById\`,
\`findOne\`, \`findAll\`, \`findByIds\`, \`countWhere\`; \`exists\` and
\`count\` take none and read outside the transaction), and each runs one
operation at a time on it: \`findAll({ session })\` issues its page query and
then its count, so it is safe as the first operation of a transaction.
MongoDB allows no more: never \`Promise.all\` calls that share a session —
await them in turn. A driver error labelled \`TransientTransactionError\` or
\`UnknownTransactionCommitResult\` (a write conflict, a failover) passes
through \`handleRepositoryError\` and \`handleServiceError\` untouched so the
driver can retry the transaction; do not catch and wrap it inside the callback.

Inside a transactional hook, call another module's action with the session
and the correlation id:
\`saleActions.releaseSale({ saleId, actor, input, session, correlationId })\`.
Given a session, an action writes in it, starts no transaction of its own and
queues its events on \`session.pendingEvents\` — its own first, then those of
the actions it called; the calling action publishes them after commit, after
its own. Called without a session it publishes straight after its write.

An action refuses a session not opened by a kimepop action (one without
\`session.pendingEvents\`), before reading or writing, because the events it
queued would never be published or audited. A hand-written use case running its
own transaction takes on that job:

\`\`\`js
const { result, events } = await withTransaction(mongoose, async (session) => {
  if (session) session.pendingEvents = [];
  const released = await saleActions.releaseSale({ saleId, actor, input: {}, session, correlationId });
  // ...this use case's own writes, each with { session }
  return { result: released, events: session ? session.pendingEvents : [] };
});
for (const e of events) eventsHandler.publish(e.eventName, e);
\`\`\`

A status any action's \`to\` produces joins \`managedStatuses\` automatically:
it can no longer be set through the generic \`PATCH /:id/status\`, and the
refusal names the action that owns it. Such a status is still set by create
when it is \`initialStatus\`, and by restore (which returns a record to
\`initialStatus\`) — neither goes through the action.

Call another module's action through its injected \`<x>Actions\` (from
\`uses\`). The call runs its input validation, the record policy, \`from\`
preconditions and events, but not the route permission. The calling action's
own permission is what authorised the request.

## References between modules

A \`ref\` field holds another module's record id and is checked on write.
Existence, the target's status and "inside the same parent" are declared in
the spec rather than hand-written in a use case:

\`\`\`js
display: "number",
fields: {
  number: "string!",
  client:     { type: "ref", to: "client", required: true,
                copy: { clientName: "name" }, mode: "sync" },
  engagement: { type: "ref", to: "engagement", within: "client",
                copy: { engagementCode: "code" } },
  approvers:  "ref(user)[]",
  owner:      { type: "ref", to: "staffMember", status: ["active"], onArchive: "restrict" },
  externalId: { type: "ref", to: "legacyInvoice", check: false },
},
\`\`\`

See "Field options" above for \`to\`, \`status\`, \`within\`, \`copy\`, \`mode\`,
\`onDelete\`, \`onArchive\` and \`check\`. A ref is stored as a string (kimepop
ids are uuids, never ObjectIds), filterable by exact id on \`GET /\`, and
documented as \`type: string\` with \`x-kimepop-ref: <target module>\`.

Three derived files carry it, and \`kimepop generate\` rewrites all three
whenever any spec in the project changes:

| File | What it does |
|---|---|
| \`_generated/references.js\` | \`resolveReferences\` / \`resolveReferencesMany\` — the checks, and the values for the \`copy\` fields |
| \`_generated/referencedBy.js\` | \`assertNotReferenced\` — refuses a delete or archive while other modules point here |
| \`_generated/copySync.js\` | the subscriptions that keep \`mode: "sync"\` copies current |

### Where the checks run

- **create**, **bulk create** and **update** call \`resolveReferences\` before
  the entity is built, on the value in effect after the write — so an update
  that touches one field does not re-check a reference it left alone, and one
  that moves a \`within\` partner does re-check the reference that depends on
  it. A failure is 422 \`BUSINESS_RULE_ERROR\` naming the field.
  Ordinary missing links report \`client c9 does not exist\`.
  For \`status\` or \`within\` checks, only callers allowed to find the target
  can see its status or related ID. The record policy must explicitly return
  true and the detail must be public. Otherwise the message is
  \`owner reference is unavailable\`, including missing or archived targets.
  A valid link still works with the source write permission alone.
- **A custom action** calls it too, but only when its hook's \`changes\`
  include a ref field.
- **archive** and **delete** (single and bulk) call \`assertNotReferenced\`
  before the write: \`patient p1 is referenced by 14 sales, 3 appointments\`.
  A delete counts archived referrers as well; an archive counts only live
  ones, and only for refs declaring \`onArchive: "restrict"\`.
- **Queries** and collection actions check nothing.

Checks and writes are only atomic inside a transaction. A record or
collection action with \`transaction: true\` passes its \`session\`, so its
checks join it.

### Copies

\`copy: { clientName: "name" }\` generates \`clientName\` as an \`internal\`,
persisted field typed like the target's \`name\`: the server fills it when the
reference is set or changes, it is \`readOnly\` in the OpenAPI record schema
and absent from every request schema. With \`mode: "sync"\` a change to the
target rewrites it — without moving \`version\`, so nobody gets a 409 over a
label they did not touch — and publishes \`<DOMAIN>_<ENTITY>_COPIES_SYNCED\`
when rows actually changed.

The repository stores a private source-version marker per synced reference;
delayed or duplicate events cannot replace copies from a newer source version.
Generated snapshot writes pass \`previous\` so only changed values are stored.
Authored updates that write a complete entity must do the same and pass
\`changedFields: Object.keys(applied)\`, where \`applied\` includes the intended
changes and the copies returned by reference resolution. This preserves a
concurrent label refresh while still writing deliberately reassigned copies.

Converting a hand-copied name field: drop the field from \`fields\`, declare
it as the ref's \`copy\` instead, and delete the code that used to set it.

\`\`\`js
// before
fields: { client: "string!", clientName: "string" },
// after
fields: { client: { type: "ref", to: "client", required: true,
                    copy: { clientName: "name" }, mode: "sync" } },
\`\`\`

Existing rows keep their stored value until the target next changes (with
\`mode: "sync"\`) or the reference is next set.

### \`GET /<plural>/lookup\`

Every module with a read permission carries this query, built from core — no
authored files:

\`\`\`
GET /api/v1/invoices/lookup?ids=a,b   1 to ${MAX_IDS} ids, archived included
GET /api/v1/invoices/lookup?q=acme    case-insensitive prefix of the first
                                      display field, non-archived, max ${SEARCH_LIMIT}
\`\`\`

Exactly one of \`ids\` or \`q\` (400 otherwise), permission \`<camel>:read\`,
answering \`{ success, message, data: [{ id, label, status?, isArchived }] }\`.
Each record passes the module policy; a record the caller may not see is
omitted rather than refused. The ${SEARCH_LIMIT}-result limit counts only records
that pass the policy; candidates stream in batches under a database time limit.
\`label\` joins every \`display\` field in order, space-separated, with empty
ones skipped (see "Module options") — \`display: ["fullName", "email"]\`
answers \`"Grace Mushi grace@example.org"\`. Only the first display field is
searched by \`q\`, and the schema generator indexes it — unless
the field is already indexed, or an entry in \`indexes\` leads with it. A
partial or collated index cannot answer the search, so the automatic index is
kept beside one of those.

Use it instead of listing a page of 100 to resolve names on the client.

### Testing them

\`tests/_generated/references.test.js\` drives all of this from the spec. It
passes an optional \`repositories\` override — \`resolveReferences({ next,
previous, repositories })\`, \`assertNotReferenced({ id, operation,
repositories })\` and \`handle(event, { repositories })\` — so the checks run
against in-memory records with no database. Nothing in the application passes
it; the derived files fall back to the real repositories.

## Policies

Each module has \`policies/<entity>.policy.js\` exporting
\`assertCanAccess<Entity>(actor, record)\`. Generated find, update, changeStatus,
archive, restore and delete use cases call it right after loading the record:

\`\`\`js
await enforcePolicy(assertCanAccessAsset(actor, previous), "You may not access this asset.");
\`\`\`

A policy may be sync or async. Return \`true\` or \`false\` (a strict boolean), or throw; \`null\`/\`undefined\` allow.
\`enforcePolicy\` (from \`src/core\`) awaits the result and turns \`false\` into a 403;
a thrown error propagates (an \`AuthorizationError\` answers 403). Build the
result with \`Boolean(...)\` — e.g. \`return Boolean(actor && record.office === actor.office);\` —
so a missing value denies instead of allowing.

Generated list use cases pass a visibility predicate to \`repository.findVisible\`.
It checks each sorted candidate against the same public record used for detail
reads. A denial excludes the record from the page, the total and the page count.
Other errors abort the read. The generated allow-all stub leaves visibility
unchanged until you write a policy. Keep the rule free of side effects.
Exact totals require checking every matching candidate, even for page one.
Use top-level inclusion or exclusion fields for a narrower list projection.

For existing projects, run \`kimepop upgrade --dry-run\` and review the list edits
before applying \`kimepop upgrade\`. Custom lists need manual review. Direct
repository calls such as \`findAll\` do not receive an actor or apply a policy.

## Module options

${MODULE_OPTIONS.map(([option, text]) => `- ${code(option)} — ${text}`).join("\n")}

## kimepop.config.js

Project-level declarations live in \`kimepop.config.js\` at the project root.
\`actor\` adds fields to every actor snapshot (\`createdBy\`, \`lastModifiedBy\`,
\`archivedBy\`) beyond the core \`userId\`, \`fullName\` and \`email\`:

\`\`\`js
module.exports = {
  actor: {
    employeeId: { type: "string", index: true, example: "EMP-4417" },
    office: { type: "string", index: true },
  },
};
\`\`\`

Types: \`string\`, \`number\`, \`boolean\`, \`date\`. Only \`index: true\` fields are
indexed. Run \`kimepop generate\` after changing it.
`;
}

module.exports = {
  generateKimepopReference,
  FIELD_OPTIONS,
  ACTION_ROUTES,
  MODULE_OPTIONS,
  CUSTOM_ACTION_OPTIONS,
  CUSTOM_ACTION_HOOK_CONTRACT,
};
