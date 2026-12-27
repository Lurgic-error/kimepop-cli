# Upgrading

## Unreleased

### Transactions, typed arrays and fixture examples

Not in 3.3.2. Once released, `kimepop upgrade` refreshes core and
`kimepop generate` rewrites the derived files; nothing authored has to change.

- **`findAll({ session })` is safe inside a transaction.** On a session the
  repository now runs its page query and its count one after the other. Issued
  together, the count could reach MongoDB ahead of the query that starts the
  transaction and fail with `NoSuchTransaction` ("Failed to list ..."). Without
  a session the two still run together.
- **Retryable transaction errors reach the driver.** `handleRepositoryError`
  and `handleServiceError` rethrow untouched any error labelled
  `TransientTransactionError` or `UnknownTransactionCommitResult`. Wrapped in a
  `SystemError`, a write conflict was not retried by `session.withTransaction`
  and surfaced as a 500. Code that matched on the `SystemError` such a conflict
  used to become will now see the driver's own error.
- **Array fields of `number`, `integer`, `boolean` and `date` are coerced
  element by element** by the request validators. `Number([1])` is `1` and
  `Number([1, 2])` is `NaN`, so these fields could not be created through the
  API and the derived validators test failed against its own fixture. An
  optional array field sent a single value now answers 400 ("must be a list")
  from the entity's field rule instead of a 500.
- **A field's `example` is its fixture value in the derived tests** for
  `date`, `boolean` and `enum` fields, as it already was for numbers and
  strings. Give `startsAt` and `endsAt` examples that agree and an authored
  `validate` rule comparing them passes the derived entity tests; the same
  goes for an `internal` field computed from others.

Archive followed by restore can move a record out of a terminal status; see
"Statuses and transitions" in `docs/_generated/KIMEPOP.md`.

## 3.3.2 — OpenAPI, fixture and index fixes

Historical notes for existing installations. For this preview use the [local install instructions](../README.md#install-the-local-candidate).

Then, from a clean Git working tree in your existing project:

```bash
kimepop upgrade --dry-run
kimepop upgrade
kimepop doctor
npm test
```

No codemod is involved: only derived files change. A project on an earlier
release receives every change up to 3.3.2 in the same run. New projects created
with this CLI already contain these improvements.

### The single-record delete documents its reason

`DELETE /api/v1/<basePath>/{<entity>Id}` has always answered 400 without a
`reason` — `validateDelete<Entity>` requires one for the audit log (§15.5) —
but its OpenAPI operation declared only the path parameter. The derived
`<entity>.swagger.js` now defines `Delete<Entity>Request` (`{ reason: string }`,
required) and the operation carries it as a required JSON request body, the
same way the archive route documents its reason. The bulk delete already did.
The route's row in the derived `docs/API.md` now reads "reason required" too.

Runtime behaviour is unchanged. Run `kimepop generate` (or `kimepop upgrade`)
to refresh the derived files; until then `kimepop doctor` reports each module's
`_generated/<entity>.swagger.js` and `docs/API.md` as stale. Clients generated
from the OpenAPI document should be regenerated so their delete call sends the
body.

### Spec values the generator mishandled

Three fixes to derived files. After installing, run `kimepop generate` (or
`kimepop upgrade`) and `kimepop doctor`; nothing here needs a codemod.

- **A module `description` is written into the swagger tag as a quoted
  string.** One containing `: ` used to make swagger-jsdoc drop the module's
  tag and schemas with only a console warning. A `*/` in a description or an
  example can no longer close the `@swagger` comment either.
- **An array field's `example` may be the list it holds.**
  `example: ["client:read"]` now reaches the derived fixtures (it was replaced
  by `["value"]`, which a `pattern` then refused) and is documented on the
  array in OpenAPI. A single-item example still works.
- **A declared index on the first `display` field no longer collides with the
  automatic lookup index.** Both took MongoDB's default name, `<field>_1`, and
  the model failed at startup with "An existing index has the same name as the
  requested index". A declared index led by that field now replaces the
  automatic one; a partial or collated index cannot answer the lookup, so the
  automatic one is kept beside it — named `<field>_lookup` when the declared
  index has taken the default name.

  A database that started under 3.3.0 or 3.3.1 with such a spec already holds
  the automatic index as `<field>_1`, and MongoDB will not create your declared
  index over it. Drop it once and restart — unless the spec already gives its
  own index an `options.name`, in which case nothing changes:

  ```js
  db.invoices.dropIndex("number_1")
  ```

`kimepop doctor` gains **§7.6 No two indexes claim the same name**, and its
§9 wiring check now says which use cases and controllers are left over from
actions a spec no longer declares, rather than asking for them to be wired in.
See "Exposing fewer actions" in `docs/_generated/KIMEPOP.md`.

## 3.3.1 — copy-sync and lookup fixes

Historical notes for existing installations. For this preview use the [local install instructions](../README.md#install-the-local-candidate).

Then, from a clean Git working tree in your existing project:

```bash
kimepop upgrade --dry-run
kimepop upgrade
kimepop doctor
npm test
```

Review the report and complete any manual edits it identifies. A project on an
earlier release receives every change up to 3.3.1 in the same run. New projects
created with this CLI already contain these improvements.

### Copy-sync and lookup correctness fixes

Run `upgrade` again for projects already generated with 3.3.0. It refreshes
core and the derived relation files, then applies `use-cases-partial-writes`
to update, archive, restore, status-change and record-action use cases.
Recognised persistence calls gain `previous` (the original stored record);
updates also pass `changedFields`, including deliberately resolved copies.
This lets the repository persist the operation's changes without writing an
old label over a concurrent sync. Hand-edited calls that do not match are
reported as manual edits. `doctor` checks snapshot writes in modules with
synced copies and reports missing options.

Synced copies now record the source entity's version in a private
`_copyVersions` model field. Assigning a reference seeds its marker; each sync
atomically accepts only a newer source version for the same reference target.
The record's own `version` still changes only for normal edits. Existing rows
without markers acquire them on the next sync or reference assignment; this
does not backfill existing stale labels. Custom events followed by copy sync
must carry the persisted entity, including its positive integer `version`.
An intentional copy refresh that loses a race to a newer sync returns 409;
reload and retry it. Unrelated edits preserve the refreshed label without a
copy-related conflict.

Lookup search streams candidates in small batches and applies policies before
counting its 20 results. Denied candidates no longer hide later accessible
matches. The database search has a five-second execution limit; a timeout is
reported as an error rather than a successful empty result. Custom repositories
must support `searchPrefix(..., { stream: true })` as an async iterable without
limiting candidates to 20. The default non-streaming method still returns an
array capped at 20.

## 3.3.0 — relations

### What's new

A field can now declare `type: "ref"`: another module's record id, checked on
write, with an optional copied label kept in sync.

```js
display: "number",
fields: {
  number: "string!",
  client:     { type: "ref", to: "client", required: true,
                copy: { clientName: "name" }, mode: "sync" },
  engagement: { type: "ref", to: "engagement", within: "client",
                copy: { engagementCode: "code" } },
  owner:      { type: "ref", to: "staffMember", status: ["active"], onArchive: "restrict" },
},
```

`to` names the target module; `status` restricts the target's status;
`within` requires the target to sit inside another ref field's value on this
record; `copy` fills a generated, server-owned field from the target and,
with `mode: "sync"`, keeps it current when the target changes; `onDelete`
(default `restrict`) and `onArchive` (default `allow`) decide whether the
target may be hard-deleted or archived while this module still points at it;
`check: false` skips the existence/status/within checks. The spec-level
`display` option (a field name, or array of names) picks what labels a
record — every module now serves a built-in `GET /<plural>/lookup` for
resolving ids to labels. The label joins every display field in order,
space-separated, skipping empty ones; the first is the one `?q=` searches
and the schema indexes. See `docs/_generated/KIMEPOP.md`'s "References
between modules" section for the full reference, and the README's
"References between modules" section for a shorter tour.

### Order of operations

`kimepop upgrade` runs codemods in two phases around `generate`, in this
order (`utils/codemods/index.js`):

1. **Spec phase**, before `generate`: `submodule-parent-field`,
   `change-status-action`, then **`objectid-to-ref`** — converting an
   `objectId` field that points at a module in this project into a `ref`
   before anything downstream reads the spec. `change-status-action` only
   runs in a project whose `.kimepop/state.json` records no `kimepopVersion`
   of 3.1.0 or later: past that, an `actions` list without `changeStatus` is
   the developer's decision, and re-running `upgrade` leaves it alone.
2. **`kimepop generate`** — every module's `_generated/references.js`,
   `_generated/referencedBy.js` and `_generated/copySync.js` are written (or
   rewritten) from the (now converted) specs.
3. **Code phase**, after `generate`: the pre-3.3.0 codemods
   (`submodule-mount-order`, `routes-entity-name`, `routes-actions`,
   `register-change-status`, `controllers-pass-actor`, `use-cases-call-policy`,
   `submodule-parent-exists`), then, last and in this order,
   **`use-cases-resolve-references`**, **`use-cases-assert-not-referenced`**,
   **`handlers-copy-sync`**. `use-cases-resolve-references` runs after
   `submodule-parent-exists` deliberately: it replaces the 3.1.0/3.2.0
   sub-module parent check (a `parent: true` field is a `ref` now, so the
   parent's existence is one more thing `resolveReferences` checks) with the
   wiring the barrel now needs to supply, so the barrel's reference imports
   and `baseDeps` entries read exactly as the generator itself writes them.

### What each new codemod does

- **`objectid-to-ref`** (spec phase) rewrites `{ type: "objectId", ref: "x" }`
  or the shorthand `"objectId(x)!"` to `{ type: "ref", to: "x" }` /
  `"ref(x)!"` in a module's own `<entity>.spec.js`, but only when `x` names a
  module of this project (matched the same way the loader itself refuses an
  objectId on a kimepop module) — an `objectId` pointing at a collection
  kimepop knows nothing about is left exactly as it is.
- **`use-cases-resolve-references`** (code phase) injects a require of
  `_generated/references.js` and, inside `use-cases/index.js`'s `baseDeps`,
  `resolveReferences`/`resolveReferencesMany`; and, in each module's
  `create<Entity>.js` (+ bulk form) and `update<Entity>.js`, a call to it
  before the entity is built, merging the returned copy values into the
  data. A sub-module's `create<Child>.js` has its old
  `await assertParentExists(data.<parent>)` call replaced by the same
  mechanism, since the parent field is now itself a checked ref.
- **`use-cases-assert-not-referenced`** (code phase) injects a require of
  `_generated/referencedBy.js` and `assertNotReferenced` into `baseDeps`,
  and, in `archive<Entity>.js` and `delete<Entity>.js`, a call to it right
  after the policy is enforced and before anything is written. Bulk archive
  and bulk delete go through the single-record use case, so they are covered
  by it rather than separately. Only modules that some other module's ref
  actually restricts (`onDelete`/`onArchive: "restrict"`) are targeted.
- **`handlers-copy-sync`** (code phase) passes the module's derived
  `_generated/copySync.js` as `sync` to `buildMakeHandlers(...)` in
  `handlers/<entity>Handlers.js`. Only a module that itself declares a
  `mode: "sync"` ref is touched — everywhere else the derived file exports an
  empty subscription list and there is nothing to wire.

Like every kimepop codemod, each of the three code-phase ones is
all-or-nothing per file: either every snippet it looks for is found and the
edit lands, or nothing changes and the exact edit is printed for you to make
by hand. The report's **Manual edits** section names every file that needs
one, and its **Follow-ups** section names every file where an applied edit
leaves work behind (converting the stored `objectId` values, for instance).

### Converting `objectId` references (the Bitsmith fix)

Before 3.3.0, pointing at another module meant `{ type: "objectId", ref: "x"
}`, which maps to `Schema.Types.ObjectId` even though every kimepop id is a
UUID string — a real write with a UUID fails with a cast error, something
mocked repositories and 24-hex fixture ids can hide for a long time. 3.3.0's
loader now refuses an `objectId` field whose `ref` names a module in the
project ("use `ref(<module>)` — kimepop ids are strings"), and `upgrade`'s
`objectid-to-ref` codemod converts it for you.

**This is a schema and data change, not just a spec change.** The column was
an `ObjectId` and is now a `String`; nothing kimepop writes can tell which
already-stored values are meant to refer to a real record. Until you convert
the stored values, the checks read those records as referring to nothing: a
create or update that repeats the old (ObjectId-typed) value is refused as
"does not exist", and — the sharper edge — `assertNotReferenced` counts none
of them, so **the record they point at can still be deleted or archived** as
if nothing referred to it. Convert the column to strings before relying on
either guard (e.g. `$toString` in an aggregation pipeline, or a migration
script), and update the field's `example` in the spec too — the codemod
converts the field's type but not its example value, so it is left looking
like an ObjectId (`"507f1f77bcf86cd799439011"`) even though the field is now
a plain id string.

`upgrade`'s report calls this out as a follow-up for every converted field,
naming the fields and the module.

### Converting a plain-string reference and a hand-copied name field

3.3.0 does not convert a plain `string` field that happens to hold another
module's id — only `objectId` — because a `string` reference is
indistinguishable from an ordinary string field without knowing the
developer's intent (`kimepop doctor`'s `references.candidates` check flags
likely candidates, info-level, but never rewrites one for you). Convert one
by hand:

```js
// before
fields: { client: "string!", clientName: "string" },

// after
fields: {
  client: { type: "ref", to: "client", required: true,
            copy: { clientName: "name" }, mode: "sync" },
},
```

Then `kimepop generate <module>` and delete whatever hand-written code used
to set `clientName` from a loaded client record — `copy` with `mode: "sync"`
now fills it whenever the reference is set and rewrites it whenever the
target's `name` changes, so the old copying code becomes dead weight (and, if
left in place, a second writer racing the sync handler). Existing rows keep
their previously-stored `clientName` until the target next changes or the
reference is next set — nothing backfills it retroactively. A sync rewrite
never bumps `version` (refreshing a denormalised label is not an edit) and
publishes `COPIES_SYNCED` only when rows actually changed, so an unrelated
update to the target is not audited as a sync.

### `onDelete: "restrict"` is the new default — a breaking change

Every `ref` field defaults to `onDelete: "restrict"`: a hard delete of the
target module's record now answers 422 while any record (archived or not)
still references it, through the target's `_generated/referencedBy.js`. Any
delete flow that used to succeed because nothing checked this will start
refusing once a sibling module declares (or converts to) a `ref` pointing at
it. If dangling references are acceptable for a given relation, set
`onDelete: "allow"` on that `ref` field explicitly; `onArchive` already
defaults to `allow`, so archiving is unaffected unless you opt a field into
`onArchive: "restrict"` yourself.

### `GET /<plural>/lookup` replaces client-side lookups

Every module with a read permission now serves `GET /<plural>/lookup?ids=a,b`
(1–200 ids, archived records included, for rendering a label beside a stored
id) and `GET /<plural>/lookup?q=text` (case-insensitive prefix match on the
first `display` field, non-archived, max 20 results) — built entirely from
core, no authored files, permission `<entity>:read`. Each result's `label` is
every `display` field joined with a space, in order, empty ones skipped. If a client used to page
through the first 100 (or more) records to build a local id→name map, point
it at this endpoint instead; it stays correct past record 100 and honours the
caller's policy (a record they may not see is left out rather than failing
the request).

### Accepted limitation: checks are not atomic outside a transaction

`resolveReferences`/`resolveReferencesMany` and `assertNotReferenced` run as
plain queries, not inside a transaction, unless the use case they run in is
already transactional. A target archived or deleted between the check and
the write can still end up referenced (or, in the delete/archive direction, a
referencing record can still be created in the gap). A record or collection
action with `transaction: true` passes its `session`, so its checks join
that transaction; a plain create/update/archive/delete does not. This is a
known, accepted limitation of the design, not a bug to work around.

### New `kimepop doctor` checks

- **`generated.current`** now compares **every** derived file, not just the
  per-module `_generated/*` set — it now also covers all six
  `tests/_generated/*.test.js` files (including the new
  `references.test.js`) and `docs/API.md`. Two things that were previously
  silent now fail it: (1) a project that hand-edited a derived test file
  directly, and (2) a module whose `docs/API.md`/`entity.test.js` predate a
  fix to the permissive-transitions table (any module scaffolded with
  `add-module --statuses` before this release regenerated it) — both cases
  are fixed by running `kimepop generate` (or `kimepop generate <module>`)
  once.
- **`references.wired`** reports a module whose `create`/`update`/bulk-create
  use cases don't call `resolveReferences`/`resolveReferencesMany`, or whose
  `archive`/`delete` use cases don't call `assertNotReferenced` — the normal
  fix is `kimepop upgrade`, named in the check's own detail. The one case
  `upgrade` cannot fix is a **hand-edited custom record action's own use case**
  (`actions/<action>/<action><Entity>.js`, e.g. `actions/issue/issueInvoice.js`):
  no codemod rewrites an edited action use
  case, so the check instead prints the exact dependency, constant and call
  to add by hand — or delete the file and run `kimepop generate` to have it
  written again from the current template (losing any hand edits to it).
- **`wiring.dependencies`** is a more general, textual safety net: any use
  case that destructures a name (e.g. `resolveReferences`,
  `assertNotReferenced`) its own barrel does not supply is reported, whether
  or not the mismatch has anything to do with references.
- **`handlers.sync`** reports a module that declares a `mode: "sync"` ref but
  whose `handlers/<entity>Handlers.js` does not pass `sync:` to
  `buildMakeHandlers(...)` — `kimepop upgrade`'s `handlers-copy-sync` codemod
  fixes it.
- **`references.candidates`** (info, never part of the exit code) flags a
  plain, public `string` field named like another module (`client`) or like
  its id (`clientId`) as a possible reference worth converting to `ref` by
  hand — see "Converting a plain-string reference" above.

### Also worth knowing

- An `objectId` field **inside a `customActions` entry's `input`** is not
  touched by `objectid-to-ref` — only fields in a spec's top-level `fields`
  are converted. A custom action that accepts a foreign id through its input
  keeps whatever type it already declared.
- `use-cases-resolve-references`'s `noNameClash` guard refuses to touch a use
  case that already mentions one of the names it would introduce anywhere in
  scope — `copies`, `applied` (in `update<Entity>.js`) or `index` (in the
  bulk create's loop) — even when the match is an unrelated local, such as
  `const copies = Number(data.copies || 1)` or a field literally named
  `applied`. `upgrade` cannot tell the two apart, so it reports the file as a
  manual edit rather than risk shadowing a binding the developer meant; the
  printed instructions still tell you exactly what to add.
- The snippet-matching engine every codemod is built on has a known blind
  spot: a regex literal such as `/[{]/` or `/["]/` is read as a stray brace or
  an unterminated string, because telling a regex literal from division needs
  a real parser, which the engine deliberately is not. This is not specific
  to the relations codemods — it applies to any codemod reading a file that
  contains one. The failure mode is always safe: a misread block ends in "no
  match" or an unbalanced brace, either of which the codemod reports as a
  manual edit rather than writing something wrong; it never applies an
  incorrect edit.

## 3.2.0 — custom actions

Run, from a clean git working tree in your project:

    npx kimepop@3.2.0 upgrade --dry-run   # read the report
    npx kimepop@3.2.0 upgrade
    npx jest && npx kimepop doctor

A project still on 3.0.0 receives the [3.1.0 changes](#310--the-safety-release)
in the same run — `upgrade` always brings a project to the installed version
in one pass, not one release at a time.

### What's new

A module spec can now declare `customActions`: endpoints beyond the standard
`find/list/create/update/archive/restore/delete` set, each yielding a routed,
authorised, validated, audited, documented endpoint with nothing hand-wired
but its own business logic. A short example:

```js
customActions: {
  issue: {
    from: ["draft"], to: "issued",
    set: { issuedOn: "now" },
    event: "ISSUED",
  },
},
```

`kimepop generate` turns that into a route (`PATCH /:id/issue`), a permission
(`invoice:issue`), an audited `INVOICE_ISSUED` event, an OpenAPI entry, and
three authored files under `src/modules/invoice/actions/issue/`:
`issue.hook.js` (business logic — yours to fill in), `issueInvoice.js` (the
use case, generated once), and `issueInvoiceController.js` (the controller,
generated once). See `docs/_generated/KIMEPOP.md`'s "Custom actions" section
for every `customActions` key (`target`, `method`, `path`, `from`, `to`,
`input`, `set`, `uses`, `transaction`, `event`, `permission`, `name`).

### What `upgrade` does

The codemod `routes-actions` runs after `routes-entity-name` and adds two
lines to each module's `routes/<entity>Routes.js`: a require of
`_generated/actions.js` and, in the `buildMakeRoutes({ ... })` call, the
action controllers merged with the CRUD ones and the action routes. Without
it, a `customActions` entry is generated but never routed. Like every
code-phase codemod, it is all-or-nothing per file — either every snippet it
looks for is found and both edits land, or nothing changes and the exact edit
is printed for you to make by hand:

```js
const { actionControllers, actionRoutes } = require("../_generated/actions");
// ...
buildMakeRoutes({
  controllers: { ...controllers, ...actionControllers },
  makeControllerCallback,
  // ...
  actions: actionRoutes,
  // ...
});
```

Hand-written actions are left untouched — `upgrade` never rewrites a route,
controller or use case you wrote yourself. See the recipe below to move one
into the spec when you're ready.

### The hook contract

Every action's business logic lives in `actions/<action>/<action>.hook.js`,
written once and never regenerated. `applySpec` writes it with a stub body:
a record hook returns `undefined` (or throws `BusinessRuleError` to refuse
with 422), a collection or query hook throws
`BusinessRuleError("<action> is not implemented yet.")` until you fill it in,
so an unfinished action answers 422, never a silent empty 200.

| Target | `ctx` | Returns |
|---|---|---|
| record | `{ record, input, actor, session, correlationId }` | `undefined` or `{ changes?, status?, meta?, events? }` |
| collection | `{ input, actor, session, correlationId }` | `{ data, meta?, events? }` |
| query | `{ input, actor, correlationId }` | `{ data, meta? }` |

A record hook's `changes` may never carry `status`, `isArchived`,
`archivedAt`, `archivedBy` or `archiveReason` — status moves through the
returned `status` (or the action's single `to`) so `changeStatus()` and the
transition table still apply, and archive fields only move through the
archive/restore endpoints. `events` entries are `{ name, entity?, metadata? }`
and publish after the write (after commit, with `transaction: true`).

### Permissions

Each action gets its own permission — `<entity>:<action>` for a record or
collection action, `<entity>:read` for a query — unless the spec overrides it
with `permission`. A role needs the exact grant, or the wildcard
`<entity>:*` (or `*`), to call it; `kimepop doctor` reports a role that grants
a permission no module (including no action) declares.

### Moving a hand-written action into the spec

`kimepop doctor` lists hand-routed controllers — ones exported from
`controllers/index.js` that are neither a standard action nor a declared
`customActions` key — as INFO, with a pointer back to this section. To fold
one in:

1. Add it under `customActions` in the module's spec, with the same `path`
   and `method` the hand-written route already uses, and a `permission`
   (reuse the existing one so no role needs re-granting).
2. `kimepop generate <module>` — this writes the new action's authored files
   and wires its route, permission, event and OpenAPI entry.
3. Move the business logic out of the hand-written use case and into
   `actions/<action>/<action>.hook.js`.
4. Delete the hand-written route, controller, use case, validator and swagger
   block, and remove their entries from `use-cases/index.js` and
   `controllers/index.js`.
5. Grant the new permission to whichever roles need it (skip this step if you
   reused the existing permission name in step 1).
6. `npx jest` and `kimepop doctor` — doctor no longer lists the controller as
   hand-routed, and `stub.actionHook` (under `--strict`) confirms the hook
   isn't still the generated stub.

### Breaking changes

None — a project without `customActions` is unaffected beyond the routes
codemod above, which every module needs regardless of whether it declares any
actions (a module with none still gets an empty, frozen
`_generated/actions.js`, and `buildMakeRoutes` is called with `actions: []`).

## 3.1.0 — the safety release

Run, from a clean git working tree in your project:

    npx kimepop@3.1.0 upgrade --dry-run   # read the report
    npx kimepop@3.1.0 upgrade
    npx jest && npx kimepop doctor

`upgrade` refreshes `src/core/`, regenerates every module, and patches authored
files where it finds the code 3.0.0 generated. Anything it could not patch is
listed with the exact edit to make. It never touches `src/app.js`, `src/config/`,
`src/middleware/` or `kimepop.config.js`.

### Breaking changes

1. `PATCH /<resource>/:id` rejects `status` (400). Use `PATCH /<resource>/:id/status`
   with `{ status, reason? }`, or — for statuses listed in `managedStatuses` — an
   authored use case calling `entity.changeStatus()`. Seed scripts that set status
   through the generic update must change.
2. Sub-module URLs move from `/<parent>/<folder>` to `/<parent>/<child plural>`,
   matching the generated docs.
3. Roles need `<entity>:changeStatus` to use the new endpoint; `upgrade` lists roles
   that grant `<entity>:update` without it.
4. Controller keys route only on an exact name (`updateInvoice`, never
   `updateInvoiceStatus`). A hand-written controller that relied on a prefix match
   must be routed by hand. Controllers outside the spec's declared actions are
   never auto-routed either, even with an exact name: a hand-written
   `changeAppointmentStatus` in a spec without `changeStatus`, or `findInvoice` in
   a create-only module, has no permission to authorize against, so
   `buildMakeRoutes` skips it (fail-closed) instead of serving it unauthorized.
   Route such controllers by hand, with their own `authorize(...)`.
5. A spec whose singular equals its plural fails to load — set `singular` or
   `plural`. A sub-module spec needs a `parent: true` field; `upgrade` adds it.
   An explicit `parent: true, updatable: true` is refused.
6. **Legacy sub-module records.** 3.0.0 never stored the parent of a sub-module
   record (mongoose strict mode dropped it). When `upgrade` has to *add* the
   parent field to a sub-module spec, it adds it as `"required": false`, so
   those records can still be updated, archived, restored and have their
   status changed, and it lists a follow-up in the report: backfill the parent
   on existing records, then set `required: true` on that field and run
   `kimepop generate <module>/<sub-module>`. When the spec already had a field
   named after the parent, `upgrade` only marks it `parent: true` and leaves
   its `required` flag as it was — if it is required and old records lack the
   value, backfill before updating them.
7. **Sub-module create use cases take more dependencies.** `create<Child>` and
   `create<Children>` now receive the parent repository (e.g.
   `projectRepository`) plus `BusinessRuleError` and `ValidationError`, and
   refuse a missing parent (422) or a parent id that is not a non-empty string
   (400). Single-record use cases (find, update, changeStatus, archive,
   restore, delete) receive the module policy and `enforcePolicy`. Hand-built
   unit tests that construct these factories directly must pass the new
   dependencies, e.g.
   `buildCreateMilestone({ ...deps, projectRepository: { findById: async () => ({}) }, BusinessRuleError, ValidationError })`.
8. **Policies are enforced.** Use cases call
   `await enforcePolicy(assertCanAccess<Entity>(actor, record), "...")`: a
   policy that throws or returns `false` (sync or async) now denies with 403.
   The 3.0.0 stub returns `true`, so nothing changes until a rule is written.

### Recommended manual edit

Generated `update<Entity>`, `archive<Entity>`, `change<Entity>Status` and
`delete<Entity>` controllers now spread `httpRequest.params` *after*
`httpRequest.body`, so a body field named like the id cannot override the id in
the URL. `upgrade` does not rewrite existing controllers for this; make the
same swap by hand in each of those controllers:

```js
const { invoiceId, ...changes } = validate({
  ...httpRequest.body,
  ...httpRequest.params,
});
```

### Also in the report

- **Follow-ups** — edits `upgrade` made that leave you something to do (the
  legacy-record backfill above).
- A module that already defines `change<Entity>Status` by hand is left without
  the generated `changeStatus` action and reported as a manual decision, so
  the project never registers `PATCH /:id/status` twice.
- `upgrade --dry-run` previews on a copy of the project and refuses a project
  containing a symlink whose target is absolute or outside it.
- Route files gain `entityName` and `entityPlural` (`routes-entity-name`), so a
  module with an irregular `--plural` keeps its list and bulk routes. Without
  `entityPlural`, `buildMakeRoutes` takes the plural from a `list<X>` key only
  when X inflects back to the singular or a bulk key `create<X>`, `update<X>`, …
  exists, so a hand-written `listOverdueInvoices` is never mistaken for it.

### New

- `managedStatuses`, `updatable: false`, `parent: true` spec options.
- `kimepop doctor --strict` fails on unfinished authored work (stub validate hooks,
  `it.todo`-only tests, untouched policies, placeholder READMEs); without it they are
  reported as TODO.
- `AGENTS.md` / `CLAUDE.md` and `docs/_generated/KIMEPOP.md` in every project.
- `operationId` on every generated route.

## 3.0.0 — the actor snapshot became domain-neutral

`makeActorSnapshot` previously captured six fields, three of which assumed an
organisation: `employeeId`, `designation` and `office`. Core now captures
`userId`, `fullName` and `email`, and anything further is declared per project.

### Step 1 — refresh `src/core/`

`kimepop generate` only ever touches a module's own files and the project-level
declarations in `kimepop.config.js`; it never rewrites `src/core/`, which is
copied verbatim only by `create-project`. An existing project that skips this
step and jumps straight to declaring fields keeps its pre-3.0.0
`src/core/utils/actorSnapshot.js`, its old fixed sub-schema, and
`applyBaseIndexes` still indexing `createdBy.employeeId` — the newly generated
data module in `src/core/_generated/` would be an orphan nothing reads.

Re-run `create-project` over the existing directory with `--force`, from the
parent directory of your project, exactly as you'd first create it:

```bash
kimepop create-project <your-project-dir> --force
```

`create-project` always replaces `src/core/` in full — that is how framework
fixes reach an existing project, `--force` or not. `--force` additionally
replaces every existing file under the app skeleton (`src/app.js`,
`src/config/index.js`, `src/middleware/*`, `src/modules/index.js`, and so on)
with the current template, so if you hand-edited any of those, save your
changes first and reapply them after. The one exception is
`kimepop.config.js`: it is never overwritten by `--force`, so your actor
declaration survives this step even before you touch it in Step 2. Nothing
under `src/modules/` is touched by `create-project` at all.

### Step 2 — declare your fields

If your project relied on `employeeId`, `designation` or `office`, declare
them in `kimepop.config.js`:

```js
module.exports = {
  actor: {
    employeeId:  { type: "string", index: true },
    designation: { type: "string" },
    office:      { type: "string", index: true },
  },
};
```

```bash
kimepop generate
```

This regenerates `src/core/_generated/actorSnapshot.js` and
`src/docs/_generated/actor.swagger.js` from the declaration, and every
module's `_generated/` files that reference the actor snapshot.

Declaring these fields also affects local development: under
`AUTH_MODE=dev` (the default outside production), `src/config/index.js`
populates each declared field on the fixed dev user from a
`DEV_USER_<FIELD>` environment variable (e.g. `employeeId` ->
`DEV_USER_EMPLOYEE_ID`), falling back to a placeholder value if unset. A 2.x
project's local `DEV_USER_EMPLOYEE_ID` (or an equivalent hardcoded value)
keeps working once the field is declared; skipping Step 2 means it reads as a
placeholder instead of failing loudly.

### If you do not declare them

Two things happen, and neither is reversible by tooling.

**New writes stop carrying the dropped fields.** Rows written before the
upgrade keep their data; rows written after do not have those keys at all. Any
report that groups audit history by `createdBy.employeeId` will see a gap
starting at the upgrade, not an error.

**The old index is not removed.** Mongoose creates indexes but never drops
them, so `createdBy.employeeId` survives on every collection until you clear
it deliberately:

```js
await assetModel.syncIndexes();
```

Run that per model, in a maintenance window — `syncIndexes()` drops every index
not in the current schema, so confirm your schema is the one you want first.

`kimepop doctor` reports a generated actor snapshot or actor OpenAPI schema
that has drifted from `kimepop.config.js`. It cannot tell you that stored data
uses a field you stopped declaring: doctor reads the filesystem, not the
database. That check is this document.
