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
- `fields` — Field declarations: `{ <name>: { type, ...options } }` or `{ <name>: "<type>" }`.
- `statuses` — The status lifecycle (see below). Omit for an entity with no workflow.
- `initialStatus` — Status a new record starts in. Defaults to the first status.
- `transitions` — Allowed moves between statuses (see below).
- `managedStatuses` — Statuses only authored use cases may set (see below).
- `actions` — Which generated actions exist (see below). Defaults to all of them.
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
