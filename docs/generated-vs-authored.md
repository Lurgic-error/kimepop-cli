# Generated vs authored files

A scaffolder that can only run once stops helping the moment the domain
changes — which is to say, immediately. kimepop splits its output so that
regeneration is always safe.

## The rule

| | Where | On `kimepop generate` |
|---|---|---|
| **Derived** | any path containing a `_generated` segment, plus `docs/API.md` | always rewritten |
| **Authored** | everything else | written once, never touched |

Derived files carry a banner:

```js
/* kimepop:generated — do not edit.
   Derived from asset.spec.js. Re-run `kimepop generate` after changing the spec. */
```

`kimepop doctor` re-runs the generators in memory and compares the result with
what is on disk, so a hand-edited derived file is reported as stale rather
than silently overwritten on the next run.

## Project level

```
kimepop.config.js                    AUTHORED  project-wide declarations
src/core/_generated/actorSnapshot.js DERIVED   from kimepop.config.js
src/docs/_generated/actor.swagger.js DERIVED   from kimepop.config.js
docs/_generated/KIMEPOP.md           DERIVED   the spec reference, from utils/spec.js
AGENTS.md, CLAUDE.md                 AUTHORED  written once if missing (CLAUDE.md is `@AGENTS.md`)
.kimepop/state.json                  AUTHORED  hashes of authored files kimepop wrote; commit it
```

`docs/_generated/KIMEPOP.md` is the field types, field options, action/route
table and module options every spec may use, generated from `utils/spec.js`
and `generators/kimepopReference.js` so it cannot drift from what the
generator actually accepts. It is written by `create-project`, `add-module`,
`add-sub-module`, `add-iam`, `generate` and `upgrade` alike, the same as
`permissions.registry.js` below.

`AGENTS.md` and `CLAUDE.md` are each written once, when that file is
missing — `create-project` writes both, and `upgrade` adds whichever one a
project that predates them lacks, leaving an existing one alone. `CLAUDE.md`'s only content is `@AGENTS.md`, so
Claude Code and any agent that only reads `AGENTS.md` see the same guidance.

### `.kimepop/state.json` and re-rendering an untouched authored file

`.kimepop/state.json` records a sha256 of every authored file kimepop wrote,
keyed by its project-relative path. It is how "written once, never touched"
can still special-case some files: as long as a file's content on disk still
matches the hash kimepop recorded, nobody has touched it, and
`kimepop generate` keeps regenerating it from the spec — the moment someone
edits it, the hash stops matching and it freezes exactly like every other
authored file. Three files/groups get this treatment
(`commands/generate.js`'s `rewritableFileGroups`):

- A module's `README.md`, on its own.
- The **reference-wiring group**, as a single atomic unit:
  `use-cases/index.js` (the barrel) together with
  `use-cases/create<Entity>.js` (and its bulk form), `update<Entity>.js`,
  `archive<Entity>.js` and `delete<Entity>.js`. A ref appearing on this
  module or a sibling can leave a use case needing to destructure a new
  dependency (`resolveReferences`, `assertNotReferenced`) that only the
  barrel actually supplies (`generators/useCases.js`'s `generateUseCaseIndex`
  composes `baseDeps` and calls `require("./create<Entity>.js")(baseDeps)`).
  So the group moves together: **every member already on disk must be
  untouched, or none of them re-render this run** — re-rendering the use
  case without the barrel, or the barrel without the use case, would leave
  the two disagreeing at runtime (`assertNotReferenced is not a function`)
  rather than merely out of date. `kimepop doctor`'s `references.wired`
  check reports the resulting gap and names `kimepop upgrade`; its
  `wiring.dependencies` check is a second, more general net — it flags any
  use case that destructures a name its barrel does not supply, wiring
  mismatch or not.
- Each custom action's own use case (`actions/<name>/<key>.js`), independently
  of the group above and of every other action. It carries the same
  `resolveReferences` wiring for a record action, but has none of the
  barrel's coupling: its dependencies come from the always-regenerated
  `_generated/actions.js`, never through `use-cases/index.js` (see "Why use
  cases and controllers are authored" below), so re-rendering it can never
  disagree with anything else.

The codemods that patch authored files during `kimepop upgrade` do not
consult this file — they decide whether to touch an authored file by matching
the exact snippet an older kimepop generated inside it, which works whether
or not that file was ever recorded. `kimepop upgrade`
instead uses `.kimepop/state.json` at the end of a run, to record which
authored files — the project skeleton, every module's scaffold, use cases,
controllers, barrels, README — still equal what the installed kimepop would
generate for them right now, so a project upgraded from before this file
existed gets one written rather than staying unrecorded forever.
`.kimepop/state.json` must be committed with the project; a fresh clone
without it would treat every README as hand-edited.

`src/core/` is otherwise framework-owned and replaced wholesale on upgrade —
including `src/core/_generated/actorSnapshot.js` itself, which ships inside
`templates/core` as a zero-declaration default and is overwritten along with
everything else. What actually makes the declaration survive is ordering:
`createProject` runs `applyProjectConfig` *after* rendering `templates/core`,
so the file is immediately re-derived from `kimepop.config.js` (which is
authored and, unlike everything else `--force` touches, never overwritten).
Swap that order and the upgrade would silently revert every project's actor
snapshot to no declared fields.

## IAM (when `kimepop add-iam` is installed)

```
src/modules/roles/seed/roles.json                    AUTHORED  role definitions, edited freely
src/modules/roles/_generated/permissions.registry.js DERIVED   every permission, from every module spec
```

`permissions.registry.js` is unlike a per-module derived file: it is derived
from *every* spec in the project, not just `roles.spec.js`'s own, so it is
re-emitted by `generate`, `add-iam`, `add-module` and `add-sub-module` alike
(via the shared `commands/emitPermissionRegistry.js`) rather than only when
the `roles` module itself is regenerated. `kimepop doctor` validates
`seed/roles.json`'s roles against it — a role granting a permission no
module defines fails the check.

## A module, annotated

```
src/modules/asset/
├── asset.spec.js                    AUTHORED  the source of truth
│
├── _generated/                      DERIVED   never edit
│   ├── schema.js                              mongoose fields + indexes
│   ├── fieldRules.js                          entity field invariants
│   ├── validators.js                          request shaping
│   ├── events.js                              event name constants
│   ├── permissions.js                         permission constants
│   ├── actions.js                             custom-action registry (incl. GET /lookup)
│   ├── references.js                          ref checks + copy values (design §2)
│   ├── referencedBy.js                        refuses archive/delete while referenced
│   ├── copySync.js                            keeps `mode: "sync"` copies current
│   └── asset.swagger.js                       OpenAPI for every route
│
├── entities/asset.js                AUTHORED  cross-field business rules
├── models/assetModel.js             AUTHORED  hooks, virtuals, statics
├── repositories/                    AUTHORED  extra queries
├── use-cases/*.js                   AUTHORED  business orchestration
├── controllers/*.js                 AUTHORED  HTTP mapping
├── validators/index.js              AUTHORED  wraps the derived validators
├── policies/asset.policy.js         AUTHORED  ownership and scope rules
├── handlers/assetHandlers.js        AUTHORED  notifications, side effects
├── routes/                          AUTHORED  extra routes, upload middleware
├── actions/<action>/                AUTHORED  one custom action, below
│   ├── <action>.hook.js                       business logic — yours to write
│   ├── <action><Entity>.js                    use case, generated once
│   └── <action><Entity>Controller.js          controller, generated once
├── index.js                         AUTHORED  composition root
├── README.md                        AUTHORED  business context
│
├── docs/API.md                      DERIVED   field/transition/route tables,
│                                              References + Referenced by (design §3)
└── tests/
    ├── _generated/*.test.js         DERIVED   mechanical guarantees,
    │                                          actions.test.js, references.test.js included
    └── asset.test.js                AUTHORED  business scenarios
```

Every module has `_generated/actions.js` — empty and frozen when the spec
declares no `customActions`, so `routes/assetRoutes.js` can always require
it. `actions/` exists only when the spec declares `customActions`. Each entry
under `customActions` gets its own `actions/<action>/` directory the first
time `kimepop generate` runs, and like every other authored file its three
files are written once and never touched again — the business logic belongs
in the hook, not in `_generated/actions.js`, which only composes the hook,
use case and controller together and derives the route, permission and event
from the spec.

## Where to make a change

| You want to | Edit |
|---|---|
| Add or change a field | `asset.spec.js`, then `kimepop generate asset` |
| Add a status or transition | `asset.spec.js` |
| Add a cross-field rule | the `validate` hook in `entities/asset.js` |
| Change what an operation does | the matching file in `use-cases/` |
| Change the HTTP shape | the matching file in `controllers/` |
| Add an ownership or scope rule | `policies/asset.policy.js` |
| Send a notification on an event | `handlers/assetHandlers.js` |
| Add an endpoint beyond CRUD | `customActions` in `asset.spec.js`, then the new `actions/<action>/<action>.hook.js` |
| Add a route `customActions` cannot express (e.g. a file upload) | `routes/assetRoutes.js` and a hand-written controller |
| Add a query the repository lacks | `repositories/assetRepository.js` |

If the answer is "edit something in `_generated/`", the spec is missing an
expressive feature. Change the spec format and the generator, not the output.

## Why use cases and controllers are authored

They are generated once, complete and working — the correct repository calls,
the entity lifecycle call, event publication after persistence, optimistic
concurrency. But they are where business logic lands, so they are yours from
the moment they exist. Adding an approval step to `updateAsset` must never be
undone by a `generate` run.

Two consequences to know about:

- Adding an action to `actions` generates the new use case and controller
  files. `controllers/index.js` is authored and stays exactly as it was, so
  you must add the new entry to it yourself — `kimepop doctor` fails when a
  controller is not referenced by its barrel, so a forgotten entry is caught
  rather than silently producing a missing route. `use-cases/index.js` needs
  no such hand edit: it is in the reference-wiring group above, so as long as
  nobody has touched it, `kimepop generate` re-renders it with the new
  action's use case wired in on its own. **Editing `use-cases/index.js`
  yourself takes the whole reference-wiring group out of automatic wiring for
  good** — from then on, a new action, or a ref this module or a sibling
  gains, will leave `create`/`update`/`archive`/`delete` (and the new action's
  own entry) needing wiring that nothing will add for you either, and
  `kimepop doctor` (`wiring` for a missing barrel entry, `references.wired`
  for missing reference wiring) reports it, naming `kimepop upgrade`.
- Changing an existing action's *shape* does not rewrite a file you may have
  edited. Delete the file and re-run to get the current template back;
  `--force` does the same across the whole module and will discard your edits.

A `customActions` entry is the exception: adding one to the spec never needs
a hand edit to a barrel. `_generated/actions.js` requires each action's hook,
use case and controller directly from `actions/<action>/`, not through
`use-cases/index.js` or `controllers/index.js`, so those two files stay
untouched — `kimepop generate` is enough, and `kimepop doctor` has no barrel
wiring to catch here because there is none to miss. A record action's own
use case still carries `resolveReferences` when the module has a checked
ref, though, and — being outside the reference-wiring group above — it keeps
following the spec on its own even while `create`/`update` do not;
`kimepop doctor`'s `references.wired` checks it the same way it checks
create/update.

## Upgrading the framework itself

`src/core/` is copied from the CLI's `templates/core`, and `create-project`
always overwrites it. To pick up framework fixes in an existing project,
re-run `kimepop create-project` over it with `--force`, or copy `templates/core`
across by hand and run `kimepop generate` afterwards.
