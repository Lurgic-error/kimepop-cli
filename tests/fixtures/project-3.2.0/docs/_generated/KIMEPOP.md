<!-- kimepop:generated — do not edit. Derived from kimepop. Re-run `kimepop generate` after changing it. -->

# kimepop spec reference

Every module is driven by one spec file. This page lists what a spec may say.
It is regenerated on every `kimepop generate`; do not edit it.

## Spec file

Each module has `src/modules/<module>/<entity>.spec.js` (a sub-module:
`src/modules/<module>/<sub>/<entity>.spec.js`) exporting a plain object:

```js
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
```

After editing it run `kimepop generate <module>`. Everything under
`_generated/`, `tests/_generated/` and `docs/API.md` is rewritten; authored
files are not. The module README keeps following the spec until someone edits it.

The framework owns these field names; a spec may not declare them:
`_id`, `__v`, `id`, `status`, `isArchived`, `archivedAt`, `archivedBy`, `archiveReason`, `createdAt`, `createdBy`, `lastModifiedAt`, `lastModifiedBy`, `version`, `metadata`.

## Field types

| Type | Stored as | OpenAPI |
|---|---|---|
| `string` | `String` | string |
| `text` | `String` | string |
| `email` | `String` | string / email |
| `number` | `Number` | number |
| `integer` | `Number` | integer |
| `boolean` | `Boolean` | boolean |
| `date` | `Date` | string / date-time |
| `enum` | `String` | string |
| `objectId` | `Schema.Types.ObjectId` | string |
| `json` | `Schema.Types.Mixed` | object |
| `attachment` | `attachmentSchema` | Attachment |
| `actor` | `actorSnapshotSchema` | ActorSnapshot |

`actor` fields use the snapshot shape from `kimepop.config.js`.
`attachment` fields hold attachment metadata, never file contents.

## Field options

- `required` — Must be present on create. Enforced by the create validator, the entity and the schema. Shorthand: `name:string!`.
- `array` — The field holds a list of the type. Defaults to `[]`. Shorthand: `tags:string[]`.
- `values` — Allowed values of an `enum` field (required for `enum`). Shorthand: `category:enum(ICT,Furniture)`.
- `ref` — Model an `objectId` field points at (required for `objectId`). Shorthand: `office:objectId(office)`.
- `default` — Value stored when the field is absent (mongoose `default`).
- `index` — Adds a single-field index. Index only what is queried (§7.6).
- `unique` — Adds a unique index; implies `index`.
- `trim` — Trims `string`, `text` and `email` values. On by default for those types; set `false` to keep whitespace.
- `lowercase` — Lowercases the value on save (mongoose `lowercase`).
- `min` — Smallest allowed number. Checked by the entity and the schema.
- `max` — Largest allowed number. Checked by the entity and the schema.
- `minLength` — Shortest allowed string (after trimming). Checked by the entity and the schema.
- `maxLength` — Longest allowed string. Checked by the entity and the schema.
- `pattern` — A RegExp literal each value must match, e.g. `pattern: /^[A-Z]{3}-\d+$/`. Checked by the entity.
- `immutable` — Mongoose refuses to change the stored value once the record exists.
- `internal` — Server-owned and persisted: never accepted from a request, never in request schemas. Set it from a use case.
- `inputOnly` — Accepted and validated on create, never persisted or returned (a plaintext password). Strip it in the create use case. Cannot combine with `internal`.
- `updatable` — Default `true`. `false` makes the field settable on create only; the generic `PATCH /:id` answers 400 if it is sent. Authored use cases may still change it through `entity.update()`.
- `parent` — Marks the field holding the parent record's id in a sub-module. Implies `updatable: false`. A sub-module spec declares exactly one; create answers 422 when the parent does not exist.
- `description` — Human description, copied into the OpenAPI schema and docs/API.md.
- `example` — Example value for OpenAPI and the derived tests. Derived from the type when omitted.
- `searchable` — Includes the field in the model's text index. Only fields marked `searchable` are text-indexed.
- `filterable` — Accepted as an exact-match filter on `GET /` (list). Default `true` for `string`, `email`, `enum`, `boolean` and `objectId`; `false` elsewhere. Applies to `updatable: false` and parent fields too; every persisted, non-internal field is sortable.
- `inList` — Default `true`. Reserved for list projections; no generator reads it yet.

## Statuses and transitions

- `statuses` — the lifecycle, e.g. `["draft", "active", "archived"]`. Adds a `status` field.
- `initialStatus` — where a new record starts. Must be listed in `statuses`; defaults to the first.
- `transitions` — `{ <from>: [<to>, ...] }`. The entity refuses any other move with 422. An absent or empty table means no workflow is declared yet: every move is allowed. Once the table has entries, a status mapped to `[]` or left out is terminal.
- `managedStatuses` — statuses only authored use cases may set. `PATCH /:id/status` answers 422 for them. Requires `statuses`.

Status changes go through `PATCH /:id/status` with `{ "status": "<next>", "reason": "<optional>" }`,
permission `<camel>:changeStatus`, event `<DOMAIN>_<ENTITY>_STATUS_CHANGED`.
The generic `PATCH /:id` rejects `status`. `archived` can only be reached
through `PATCH /:id/archive` (which requires a reason), never through `/status`.

From an authored use case:

```js
const previous = await assetRepository.findById(assetId);
await enforcePolicy(assertCanAccessAsset(actor, previous), "You may not access this asset.");
const entity = makeAsset(previous).changeStatus("disposed", actor, reason);
const updated = await assetRepository.updateById(assetId, entity.toObject(), {
  expectedVersion: previous.version,
});
eventsHandler.publish(AssetEvents.STATUS_CHANGED, makeEvent({ /* ... */ }));
```

## Actions

`actions` lists what the module exposes. Unknown names are refused. When
`statuses` exist the default includes `changeStatus`, and an explicit list
must name it to keep the `/status` endpoint. `changeStatus` without
`statuses` is refused. `:id` is the module's id field, e.g. `:assetId`.

| Action | Routes | Permission |
|---|---|---|
| `find` | `GET /:id` | `<camel>:read` |
| `list` | `GET /` | `<camel>:read` |
| `create` | `POST /`, `POST /bulk` | `<camel>:create` |
| `update` | `PATCH /:id`, `PATCH /bulk` | `<camel>:update` |
| `archive` | `PATCH /:id/archive`, `PATCH /bulk/archive` | `<camel>:archive` |
| `restore` | `PATCH /:id/restore`, `PATCH /bulk/restore` | `<camel>:restore` |
| `delete` | `DELETE /:id`, `DELETE /bulk` | `<camel>:delete` |
| `changeStatus` | `PATCH /:id/status` | `<camel>:changeStatus` |

`<camel>` is the camelCase singular, e.g. `asset:create`. Routes are bound
to controllers by exact key (`createAsset`, `createAssets`, `changeAssetStatus`, …);
a controller with any other name is not routed — register custom routes by hand.
A controller for an action the spec does not declare is not routed either, even
with an exact name: it has no permission to authorize against.

## Custom actions

`customActions` declares endpoints beyond the standard set — a status move,
a cross-module operation, a read-only query — keyed by camelCase action name:

```js
customActions: {
  issue: { from: ["draft"], to: "issued", set: { issuedOn: "now" }, event: "ISSUED" },
  cancel: {
    from: ["draft", "issued"], to: "cancelled",
    input: { reason: "string!" }, set: { cancelReason: "input.reason" },
    uses: ["sale"], transaction: true, event: "CANCELLED",
  },
  eligible: { target: "query", input: { periodFrom: "date!", periodTo: "date!" } },
},
```

- `target` — `record` → `/:id/<path>`; `collection` → `/<path>`; `query` → `GET /<path>`. Default `record`.
- `method` — `POST` or `PATCH` for record/collection; a query is always `GET`. Default `PATCH` for record, `POST` for collection.
- `path` — One kebab-case segment. Default: kebab-case of the action name.
- `from` — Statuses the record must be in (record only). Default: no precondition.
- `to` — Status or statuses the action produces (record only). Default: status unchanged.
- `input` — Fields in the existing shorthand or object form — the request body for record/collection, the query string for a query. Default: none.
- `set` — Per declared field: `"now"`, `"actor"`, `"input.<field>"`, a number, boolean or null, or `{ literal: <value> }`. Default: none.
- `uses` — Module paths (e.g. `sale`, `project/milestone`) whose repository, services and actions are injected. Default: none.
- `transaction` — Wrap the action in `withTransaction` and publish its events after commit. Default `false`.
- `event` — Upper-snake past-tense suffix → `<DOMAIN>_<ENTITY>_<EVENT>`. Required for record/collection; forbidden for a query.
- `permission` — Override the permission name. Default `<entity>:<action>` for record/collection, `<entity>:read` for a query.
- `name` — Override the use-case/controller key. Default `<action><Singular>`.

Each action gets its own authored files under `actions/<name>/`:
`<name>.hook.js` (business logic), `<key>.js` (use case) and
`<key>Controller.js`, composed by the derived `_generated/actions.js`
registry. The hook is called with a `ctx` shaped by the action's target and
returns what the use case merges into the write:

| Target | `ctx` | Returns |
|---|---|---|
| `record` | `{ record, input, actor, session, correlationId }` | `undefined` or `{ changes?, status?, meta?, events? }` |
| `collection` | `{ input, actor, session, correlationId }` | `{ data, meta?, events? }` |
| `query` | `{ input, actor, correlationId }` | `{ data, meta? }` |

A record hook's `changes` may never carry `status`, `isArchived`,
`archivedAt`, `archivedBy` or `archiveReason` — declare `to` (or return
`status`) instead, so the transition table and the archived guard still
apply. `events` entries are `{ name, entity?, metadata? }` with a full event
name; they publish after the write, or after commit when `transaction: true`.
Such extra events are audited only if their names are in some module's event
constants (`BILLING_SALE_RELEASED` is, when the sale module declares a
`RELEASED` event); any other name is published but never audited. Each
module's handlers audit every event in its own constants, and
`custom({ subscribe })` to another module's event runs this module's audit
middleware too, so that event is audited once per subscribing module.

With `transaction: true` the hook's `session` is the transaction's: pass it
to every repository call. The MongoDB driver may retry a transaction callback on
transient errors, so a transactional hook must be safe to run more than once —
put external side effects (email, HTTP calls) in event handlers, which run after
commit. On a standalone MongoDB (no replica set) the action runs once without a
transaction and `session` is `null`.

Inside a transactional hook, call another module's action with the session
and the correlation id:
`saleActions.releaseSale({ saleId, actor, input, session, correlationId })`.
Given a session, an action writes in it, starts no transaction of its own and
queues its events on `session.pendingEvents` — its own first, then those of
the actions it called; the calling action publishes them after commit, after
its own. Called without a session it publishes straight after its write.

An action refuses a session not opened by a kimepop action (one without
`session.pendingEvents`), before reading or writing, because the events it
queued would never be published or audited. A hand-written use case running its
own transaction takes on that job:

```js
const { result, events } = await withTransaction(mongoose, async (session) => {
  if (session) session.pendingEvents = [];
  const released = await saleActions.releaseSale({ saleId, actor, input: {}, session, correlationId });
  // ...this use case's own writes, each with { session }
  return { result: released, events: session ? session.pendingEvents : [] };
});
for (const e of events) eventsHandler.publish(e.eventName, e);
```

A status any action's `to` produces joins `managedStatuses` automatically:
it can no longer be set through the generic `PATCH /:id/status`, and the
refusal names the action that owns it. Such a status is still set by create
when it is `initialStatus`, and by restore (which returns a record to
`initialStatus`) — neither goes through the action.

Call another module's action through its injected `<x>Actions` (from
`uses`). The call runs its input validation, the record policy, `from`
preconditions and events, but not the route permission. The calling action's
own permission is what authorised the request.

## Policies

Each module has `policies/<entity>.policy.js` exporting
`assertCanAccess<Entity>(actor, record)`. Generated find, update, changeStatus,
archive, restore and delete use cases call it right after loading the record:

```js
await enforcePolicy(assertCanAccessAsset(actor, previous), "You may not access this asset.");
```

A policy may be sync or async. Return `true` or `false` (a strict boolean), or throw; `null`/`undefined` allow.
`enforcePolicy` (from `src/core`) awaits the result and turns `false` into a 403;
a thrown error propagates (an `AuthorizationError` answers 403). Build the
result with `Boolean(...)` — e.g. `return Boolean(actor && record.office === actor.office);` —
so a missing value denies instead of allowing. List use cases receive the actor but apply no scope yet.

## Module options

- `name` — Required. The entity name; drives the id field (`<camel>Id`), events, files and routes.
- `singular` — Override the derived singular (`--singular`). Use it when inflection reads wrong.
- `plural` — Override the derived plural (`--plural`). A name whose singular equals its plural is refused — set one of these.
- `domain` — Business domain. Prefixes event names: `<DOMAIN>_<ENTITY>_<ACTION>` (omitted when it equals the entity).
- `basePath` — URL segment the module mounts at under `/api/v1`. Defaults to the kebab-case plural. A sub-module mounts at `/api/v1/<parent path>/<basePath>`.
- `description` — One-line purpose; used in the README, docs/API.md and the OpenAPI tag description.
- `businessContext` — Longer context for the README's Business Context section.
- `fields` — Field declarations: `{ <name>: { type, ...options } }` or `{ <name>: "<type>" }`; the string form also takes the `--fields` shorthand (`"enum(a,b)!"`, `"string[]"`).
- `statuses` — The status lifecycle (see below). Omit for an entity with no workflow.
- `initialStatus` — Status a new record starts in. Defaults to the first status.
- `transitions` — Allowed moves between statuses (see below).
- `managedStatuses` — Statuses only authored use cases may set (see below).
- `actions` — Which generated actions exist (see below). Defaults to all of them.
- `customActions` — Custom endpoints beyond the standard set, keyed by camelCase action name: `{ issue: { from: ["draft"], to: "issued", set: { issuedOn: "now" }, event: "ISSUED" } }`. Keys: `target` (record | collection | query), `method`, `path`, `from`, `to`, `input`, `set`, `uses`, `transaction`, `event`, `permission`, `name`.
- `indexes` — Compound indexes: `[{ fields: { status: 1, office: 1 }, options: { unique: true } }]`.
- `bulk` — Default `true`. `false` omits the `/bulk` routes and use cases.
- `permissions` — Override permission names by permission action, e.g. `{ read: "inventory:view" }`. Default `<camel>:<action>`.

## kimepop.config.js

Project-level declarations live in `kimepop.config.js` at the project root.
`actor` adds fields to every actor snapshot (`createdBy`, `lastModifiedBy`,
`archivedBy`) beyond the core `userId`, `fullName` and `email`:

```js
module.exports = {
  actor: {
    employeeId: { type: "string", index: true, example: "EMP-4417" },
    office: { type: "string", index: true },
  },
};
```

Types: `string`, `number`, `boolean`, `date`. Only `index: true` fields are
indexed. Run `kimepop generate` after changing it.
