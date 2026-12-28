# Kimepop Community

Generate a Node.js or Go API from a module specification using the command line or a local graphical interface.

[All existing features are free](docs/COMMUNITY.md) under the [MIT licence](LICENSE). No Kimepop account, activation or hosted subscription is required.

[Install Node.js CLI](#install-kimepop-node) · [Install Go CLI](#install-kimepop-go) · [Graphical interface](#local-project-builder) · [Node.js quick start](#nodejs-quick-start) · [Go quick start](#go-quick-start)

<a id="install-the-local-candidate"></a>

## Install Kimepop

Choose either edition or install both to work with both languages in the same project builder. You can install directly from the [GitHub prerelease](https://github.com/Lurgic-error/kimepop-cli/releases/tag/v0.5.0-rc.7) without cloning this repository.

**Check downloads before installing.** The release archives are unsigned. Compare the SHA-256 hash of each downloaded file with its entry in [SHA256SUMS](https://github.com/Lurgic-error/kimepop-cli/releases/download/v0.5.0-rc.7/SHA256SUMS). Stop if they differ. A match checks file integrity but does not authenticate the publisher.

| System | Replace `FILE` with the downloaded filename |
| --- | --- |
| macOS | `shasum -a 256 FILE` |
| Linux | `sha256sum FILE` |
| Windows PowerShell | `Get-FileHash FILE -Algorithm SHA256` |

### Install Kimepop Node

Install Node.js 20.19 or later with npm. Download [kimepop-3.4.6.tgz](https://github.com/Lurgic-error/kimepop-cli/releases/download/v0.5.0-rc.7/kimepop-3.4.6.tgz) and verify it as described above. Keep the archive compressed. From your download folder, run

```sh
npm install -g ./kimepop-3.4.6.tgz
kimepop --version
```

Expect `3.4.6`. npm installs the GitHub archive and may download dependencies. This version is available from GitHub only.

### Install Kimepop Go

With Go 1.26 or later, install the CLI from the release tag.

```sh
go install github.com/Lurgic-error/kimepop-cli/cmd/kimepop-go@v0.5.0-rc.7
kimepop-go --version
```

Expect `0.5.0-rc.7`. If your shell cannot find `kimepop-go`, add the directory printed by `go env GOBIN` to your `PATH`. If that output is empty, use the `bin` directory inside the path printed by `go env GOPATH`.

**Prefer a prebuilt executable?** Download one ZIP, verify it, then extract `kimepop-go` (`kimepop-go.exe` on Windows) into a directory on your `PATH`. Run `kimepop-go --version` to check the installation. You still need Go 1.26 or later to build and run generated services.

| System | Intel / AMD 64-bit | ARM 64-bit |
| --- | --- | --- |
| macOS | [amd64](https://github.com/Lurgic-error/kimepop-cli/releases/download/v0.5.0-rc.7/kimepop-go-0.5.0-rc.7-darwin-amd64.zip) | [arm64](https://github.com/Lurgic-error/kimepop-cli/releases/download/v0.5.0-rc.7/kimepop-go-0.5.0-rc.7-darwin-arm64.zip) (Apple silicon) |
| Linux | [amd64](https://github.com/Lurgic-error/kimepop-cli/releases/download/v0.5.0-rc.7/kimepop-go-0.5.0-rc.7-linux-amd64.zip) | [arm64](https://github.com/Lurgic-error/kimepop-cli/releases/download/v0.5.0-rc.7/kimepop-go-0.5.0-rc.7-linux-arm64.zip) |
| Windows | [amd64](https://github.com/Lurgic-error/kimepop-cli/releases/download/v0.5.0-rc.7/kimepop-go-0.5.0-rc.7-windows-amd64.zip) | [arm64](https://github.com/Lurgic-error/kimepop-cli/releases/download/v0.5.0-rc.7/kimepop-go-0.5.0-rc.7-windows-arm64.zip) |

<details>
<summary>Build either CLI from the source archive</summary>

Download and verify [kimepop-source.tar.gz](https://github.com/Lurgic-error/kimepop-cli/releases/download/v0.5.0-rc.7/kimepop-source.tar.gz). Extract it and run the commands for your edition from the extracted source root.

- Node.js 20.19+ with npm — `npm ci && npm pack && npm install -g ./kimepop-3.4.6.tgz`
- Go 1.26+ — `go install ./cmd/kimepop-go`

</details>

## Local project builder

For the graphical interface, launch the local console. Install both CLIs on your `PATH` to generate both Node.js and Go projects here.

```sh
kimepop gui --port 0
```

Open the local address printed in the terminal. The `--port 0` option picks a free port. Keep the builder local and open only trusted folders.

1. Explore the **inventory-api** example or select **New project**. Choose Node.js or Go and select SQLite for a local demo.
2. In **Modules**, add a module or select one to edit its fields. Use **Configure** for permissions, workflows and endpoints. **Schema** shows how modules relate.
3. Select **Generate project** and extract the ZIP. Open the extracted folder with **Open project**, then follow **Set up project** to install dependencies, configure the database and start the server.

For the standalone Go designer without Node.js, run

```sh
kimepop-go gui --designer --port 0
```

Open the printed address to design and generate a Go project. Extract the ZIP and follow its `README.md` to run the service. Press Ctrl+C in the terminal to stop either builder.

See the [project builder walkthrough](docs/GUI.md#start-here) for more options. From a source checkout, run `npm ci` and `npm run gui` to launch the console.

## Quick start

These independent examples each create an API with an `item` module and a local SQLite database. No database server or Docker is required. To run both, start in the same parent folder in two separate terminals. Use fresh project names and keep each server running while you try it.

**Local development only.** Both examples use development authentication, which grants all permissions on the local service. Configure authentication before deploying.

### Node.js quick start

In PowerShell, replace `cp .env.example .env` with `Copy-Item .env.example .env`.

```sh
kimepop create-project inventory --db sqlite
cd inventory
kimepop add-module item --fields 'name:string!'
npm install
cp .env.example .env
npm run migrate
npm run dev
```

Open [Node.js API docs](http://127.0.0.1:3000/docs) or use the address printed by the server.

### Go quick start

```sh
kimepop-go --offline new orders --db sqlite
cd orders
kimepop-go add-module item --fields 'name:string!'
```

Start the service on port 3001. The first build may download Go dependencies.

**macOS and Linux**

```sh
APP_ENV=development AUTH_MODE=dev DB_DRIVER=sqlite DATABASE_URL=app.db PORT=3001 go run .
```

**Windows PowerShell** (run in the `orders` folder and close this session when finished)

```powershell
$env:APP_ENV = 'development'
$env:AUTH_MODE = 'dev'
$env:DB_DRIVER = 'sqlite'
$env:DATABASE_URL = 'app.db'
$env:PORT = '3001'
go run .
```

Open [Go API docs](http://127.0.0.1:3001/docs).

### Try either API

In the API docs, run `POST /api/v1/items` with this JSON body.

```json
{"name":"Notebook"}
```

Expect `201 Created`. Run `GET /api/v1/items` and look for `Notebook` in the response. You can also open the list directly for [Node.js](http://127.0.0.1:3000/api/v1/items) or [Go](http://127.0.0.1:3001/api/v1/items). Press Ctrl+C in each server terminal when finished.

## Explore Kimepop

Browse the [feature index](docs/PLATFORM-REGISTER.md) or start with [relational storage and queries](docs/RUNTIME-ROADMAP.md) or [generated administration and forms](docs/GENERATED-ADMIN.md).

Search locally with `kimepop-go handbook "relational"` or `kimepop handbook "relational"`. Browse [task walkthroughs](docs/DEVELOPER-TASKS.md), [SQL reports](docs/ADVANCED-QUERIES.md), [signed packages](docs/MARKETPLACE.md) and [service qualification](docs/SERVICE-QUALIFICATION.md).

**Go edition** · [Install and use kimepop-go](docs/GO.md) to generate standalone
Go APIs with PostgreSQL by default. The [database guide](docs/GUI.md#database-support)
covers SQLite, MySQL, MongoDB, SQL Server and Oracle. Import static Kimepop specs with
`import-node` and install the optional IAM preset with `add-iam`. From this
checkout, run `go install ./cmd/kimepop-go` with Go 1.26 or later.
For a service with external identity, mutual TLS and explicit access policies,
start with `kimepop-go new pricing --enterprise`. Review the
[enterprise configuration](docs/GO.md#enterprise-service-setup) and the
[compatibility tests and migration differences](docs/GO-PARITY.md).
To create multiple independent services at once, try the
[workspace example](docs/GO-WORKSPACES.md). See the
[files, publication, CSV and decimal guide](docs/GO.md#managed-files-publication-and-csv-exports)
and the optional [Kubernetes chart](deploy/README.md).
Try the [data example](examples/go-data/README.md) for a walkthrough. This build
includes [managed migrations and hybrid storage](docs/GO.md#relationships-and-sql-storage).

`kimepop` generates Express services with MongoDB or a SQL store, built on Clean Architecture,
Domain-Driven Design, the repository pattern and event-driven side effects —
with archive-first data handling, actor snapshots and audit logging wired in
from the first command.

The point is not the first hour of scaffolding. It is that **one spec file
stays the source of truth**: change a field and the schema, entity rules,
request validators, OpenAPI document, event constants, API reference and tests
all follow.

### Working with existing projects

The project name in the header opens the project switcher. Select **Guide** for steps specific to a draft, an open folder or a workspace. For a workspace, start with the service marked as the IAM owner. Existing projects have a source review before changes are written.
Node.js accepts `--db mongodb|postgres|mysql|sqlite`.

Use **Console → Service architecture** to [choose embedded or standalone IAM](docs/GUI.md#choose-service-boundaries) and group modules into services. Both CLIs accept `build-design` for saved GUI designs. See [guided backfills and recovery](docs/GUI.md#guided-field-migrations) before changing existing records.

For [gapless numbering and reservations](docs/GUI.md#gapless-numbers-and-reservations),
choose **sequence → Numbering** in the editor or declare
`serial:sequence(gapless,reserveUntil:approved,voidOn:cancelled)` with
matching statuses in either CLI. For existing sequences, [preview and backfill
numbers](docs/GUI.md#backfill-existing-numbers) from **Numbering → Backfill** or run
`kimepop backfill-numbers ticket.serial` or `kimepop-go backfill-numbers ticket.serial`.
A database write requires a separate reviewed approval.

## Node.js with MongoDB and Docker Compose

Use the installed Node.js command. This example uses a local MongoDB replica set and Docker Compose.

```bash
kimepop create-project fims
cd fims && npm install && cp .env.example .env
docker compose up -d mongo mongo-init

kimepop add-module asset --domain assetManagement \
  --fields "name:string!,category:enum(ICT,Furniture,Vehicle)!,acquiredOn:date!,value:number" \
  --statuses "draft,active,disposed,archived"

npm run dev
```

When the server reports that it is listening, open the `docs` address from
the log. The default is `http://localhost:3000/docs` when port 3000 is
available. In the project builder, use **Console → Server → Swagger UI**
to follow the assigned port. [Try an endpoint](docs/GUI.md#test-an-api-route)
on the running service. The asset module at `/api/v1/assets` includes
permissions, pagination, archive and restore, audit records and tests.

## The spec

Each module owns one `<entity>.spec.js`:

```js
module.exports = {
  name: "asset",
  domain: "assetManagement",
  basePath: "assets",
  fields: {
    name:        { type: "string", required: true, index: true },
    category:    { type: "enum", values: ["ICT", "Furniture", "Vehicle"], required: true },
    acquiredOn:  { type: "date", required: true },
    value:       { type: "number", min: 0 },
    custodian:   { type: "ref", to: "employee", status: ["active"] },
  },
  statuses: ["draft", "active", "disposed", "archived"],
  initialStatus: "draft",
  transitions: {
    draft:    ["active", "archived"],
    active:   ["disposed", "archived"],
    disposed: ["archived"],
    archived: ["active"],
  },
  managedStatuses: ["disposed"],
};
```

Edit it, then:

```bash
kimepop generate asset
```

Go and Node.js share [42 field types](docs/GUI.md#fields). Use
`kimepop field-types` for CLI examples or search the GUI by name or purpose.
For example, `lines:object(sku:string!,price:money(18,2)!)[]` defines a list
of line items with exact amounts and currency codes. Upgrade older Node.js
projects before using the new types.

Per-field options include
`required`, `array`, `unique`, `index`, `searchable`, `min`/`max`,
`minLength`/`maxLength`, `pattern`, `default`, `description`, `example`,
`updatable` and `parent`. `updatable: false` locks a field after create — the
generic `PATCH /:id` answers 400 if it is sent, though an authored use case
may still change it through `entity.update()`. `parent: true` marks the field
holding the parent record's id in a sub-module spec (implies
`updatable: false`); create answers 422 when the parent does not exist.

A spec with `statuses` gets a `changeStatus` action for free:
`PATCH /:id/status` with `{ status, reason? }`, its own permission
(`<camel>:changeStatus`) and an audited `<DOMAIN>_<ENTITY>_STATUS_CHANGED`
event. The generic `PATCH /:id` always rejects `status`, and `archived` is
only reached through the archive endpoint. `managedStatuses` lists statuses
that even `/status` refuses (422) — only an authored use case calling
`entity.changeStatus()` may set them. The full list of spec options is
generated per project at `docs/_generated/KIMEPOP.md`.

## Custom actions

Standard CRUD covers most of a module. For the rest — `issue`, `recordPayment`,
`cancel` — declare `customActions` beside `actions`:

```js
statuses: ["draft", "issued", "partiallyPaid", "paid", "cancelled", "archived"],
customActions: {
  issue: {
    method: "PATCH", path: "issue",
    from: ["draft"], to: "issued",
    set: { issuedOn: "now" },
    event: "ISSUED",
  },
  recordPayment: {
    method: "POST", path: "payments",
    from: ["issued", "partiallyPaid"], to: ["paid", "partiallyPaid"],
    input: {
      amount: { type: "number", required: true, min: 0.01 },
      method: "enum(cash,bank,mobile)!",
      paidOn: "date",
    },
    event: "PAYMENT_RECORDED",
  },
  cancel: {
    method: "PATCH", path: "cancel",
    from: ["draft", "issued"], to: "cancelled",
    input: { reason: "string!" },
    set: { cancelReason: "input.reason" },
    uses: ["sale"], transaction: true,
    event: "CANCELLED",
  },
  eligible: {
    target: "query", path: "eligible",
    input: { periodFrom: "date!", periodTo: "date!" },
    uses: ["sale"],
  },
}
```

`kimepop generate` turns each entry into a route, a permission
(`<entity>:<action>`, or `<entity>:read` for a query), an audited
`<DOMAIN>_<ENTITY>_<EVENT>` event, an OpenAPI entry, and three authored files
under `actions/<action>/`: `<action>.hook.js` (the business logic — yours to
write), the use case and the controller (both generated once, like every
other authored file). A status named in any action's `to` becomes managed —
reachable only through that action, never through the generic `PATCH /:id` or
`PATCH /:id/status`. It is still set by create when it is `initialStatus`, and
by restore (which returns a record to `initialStatus`).

A `record` action (the default `target`) loads the record, checks the policy,
applies `from`/`to` and `set`, calls the hook, then writes and publishes; a
`collection` action skips the record steps; a `query` action is read-only and
publishes nothing. `uses: ["sale"]` injects `saleRepository`, `saleServices`
and `saleActions` into the hook and use case; a `saleActions` call validates
its input and runs the record policy, `from` preconditions and events, but not
the route permission. `transaction: true` wraps the write in `withTransaction`
and publishes after commit. The full key reference
— `target`, `method`, `path`, `from`, `to`, `input`, `set`, `uses`,
`transaction`, `event`, `permission`, `name` — and the hook contract are in
`docs/_generated/KIMEPOP.md`, generated per project. See
[docs/UPGRADING.md](docs/UPGRADING.md) for wiring actions into an existing
project and moving a hand-written endpoint into the spec.

## References between modules

A `ref` field holds another module's record id and is checked on write —
existence, the target's status, "inside the same parent" — instead of being
hand-written in a use case:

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

`to` is the target module's path; `status` restricts which of its statuses
qualify; `within` requires the target to sit inside another ref field's
value (an engagement within its client); `copy` generates a persisted,
`internal` field for each `{ localField: targetField }` pair, filled when the
reference is set and, with `mode: "sync"`, kept current whenever the target
changes; `onDelete` (default `restrict`) and `onArchive` (default `allow`)
say whether the target may be hard-deleted or archived while this module
still points at it; `check: false` skips the existence/status/within checks
for a plain foreign id kimepop shouldn't reason about.

`create`, bulk create, `update` and any custom action whose hook changes a
reference call the checks before the entity is built; a failed check answers
422 naming the field (`client c9 does not exist`,
`owner s2 must be active (is inactive)`). `archive` and `delete` refuse with
422 while a `restrict`-ing reference still points at the record
(`patient p1 is referenced by 14 sales, 3 appointments`). Everything is
derived per module into `_generated/references.js`, `_generated/referencedBy.js`
and `_generated/copySync.js` — never hand-written.

`display` (a field name, or array of names) picks what labels a record for
clients: the spec's first required `string`/`text`/`email` field by default,
else the id field. The label joins every display field in order,
space-separated, skipping empty ones — `display: ["fullName", "email"]` gives
`"Grace Mushi grace@example.org"` — and the first is the one `?q=` searches
and the schema indexes.
Every module carries a built-in `GET /<plural>/lookup?ids=a,b` (1–200 ids,
archived included) and `GET /<plural>/lookup?q=acme` (case-insensitive prefix
of the first display field, non-archived, max 20), permission `<entity>:read`,
answering `{ success, message, data: [{ id, label, status?, isArchived }] }`
with policy-denied records left out — replacing a client that used to page
through the first 100 records to resolve a name. See `docs/_generated/KIMEPOP.md`'s "References between
modules" section for the full option reference, and
[docs/UPGRADING.md](docs/UPGRADING.md) for converting an existing `objectId`
or plain-string reference.

## Project-level declarations

Core assumes no business domain, so anything specific to yours is declared in
`kimepop.config.js` at the project root:

```js
module.exports = {
  actor: {
    employeeId: { type: "string", index: true },
    office:     { type: "string", index: true },
  },
};
```

Those fields are derived into the actor snapshot's reducer, its mongoose
sub-schema, its OpenAPI definition and its indexes. A project that declares
nothing gets `userId`, `fullName` and `email` — which is the right default for
a system with no org chart.

## What a spec change produces

| From the spec | Into |
|---|---|
| fields, indexes | `_generated/schema.js` — mongoose fields, §7.4 base fields, §7.6 indexes |
| field constraints | `_generated/fieldRules.js` — entity-level invariants |
| fields, statuses | `_generated/validators.js` — request shaping, pagination caps, sort whitelist |
| domain, actions | `_generated/events.js` — `<DOMAIN>_<ENTITY>_<ACTION>` constants |
| actions | `_generated/permissions.js` — `<entity>:<action>` |
| `ref` fields | `_generated/references.js` — existence/status/within checks and copy values |
| every spec's `ref` fields | `_generated/referencedBy.js` — refuses archive/delete while referenced |
| `ref` fields with `mode: "sync"` | `_generated/copySync.js` — subscriptions that keep copies current |
| everything | `_generated/<entity>.swagger.js` — OpenAPI for every route, plus `GET /lookup` |
| everything | `docs/API.md` — field table, transition table, route table, References/Referenced by |
| everything | `tests/_generated/` — real assertions, not stubs |

## Generated vs authored

Derived files live under `_generated/` and are rewritten on every run.
Everything else — use-case bodies, the entity's `validate` hook, policies,
handler subscribers, your README — is written once and never touched again.

That split is what makes the generator worth running on day 200 as well as
day 1. See [docs/generated-vs-authored.md](docs/generated-vs-authored.md).

## Commands

| Command | Purpose |
|---|---|
| `kimepop create-project <name>` | A project that starts, connects, authenticates and serves docs |
| `kimepop add-module <name>` | Write a spec and generate every layer from it |
| `kimepop add-sub-module <module> <name>` | A sub-module inside a module (§4.2); auto-mounted |
| `kimepop generate [module]` | Re-apply specs — all modules when no name is given |
| `kimepop inspect` | Show project, database, embedded identity and module names |
| `kimepop validate` | Check static specs, links and route mounts without writing |
| `kimepop graph [--dot]` | Print relationships as JSON or a Graphviz diagram |
| `kimepop routes` | List declared module endpoints, actions and permissions |
| `kimepop permissions matrix` | Compare declared route grants across seed roles |
| `kimepop permissions explain --actor ACTOR --module MODULE --action ACTION [--grants CSV] [--claims JSON] [--record JSON]` | Check route grants and record scope offline with synthetic facts |
| `kimepop workflow show <module>` | Read the initial state, transitions and managed statuses |
| `kimepop workflow check <module> <from> <to>` | Check a transition in the declared graph |
| `kimepop doctor` | Run the enterprise acceptance checklist; exits non-zero on failure |
| `kimepop upgrade` | Bring an existing project to the installed kimepop version |

Aliases: `new`, `m`, `g`. The writing commands accept `--dry-run` and
`--force` (`upgrade` takes `--dry-run` and `--allow-dirty` instead); the
spec-writing ones also take `--fields`, `--domain`, `--statuses`, `--singular`
and `--plural`.

Run the [read-only inspection commands](docs/PLATFORM-CAPABILITIES.md#inspect-a-generated-service)
inside one generated service. They work offline. A route declaration or a
workflow edge does not prove that a running service will grant access.

## kimepop doctor

The acceptance checklist as a command, so "is this module ready?" has an
answer rather than a discussion:

```
Module: asset
  PASS  §25    Has a module spec
  PASS  §4.1   Exports a build function and a basePath
  PASS  §25    Generated files match the spec
  PASS  §15.2  Every route carries a permission — 6 permissions
  PASS  §7.6   Model applies the base index set
  PASS  §16.3  Lifecycle events write audit records
  PASS  §22.1  Every route is documented — 7 paths documented
  PASS  §21.1  Has derived and authored tests — 4 derived, 1 authored
  PASS  §22    Has a README
  PASS  §19.1  No console.* in module code
```

It re-runs the generators in memory and diffs, so a hand-edited `_generated/`
file is reported rather than quietly lost on the next run. Unfinished
authored work — a stub `validate` hook, a test file that is all `it.todo`, an
untouched policy, a placeholder README — is reported as `TODO` by default;
`kimepop doctor --strict` turns those into failures instead, for CI once a
module is meant to be done. `--no-exit-code` always exits 0, for a report you
want to read without failing the calling script.

## kimepop upgrade

Update the CLI before creating a new project or upgrading an existing one:

```bash
npm install -g ./kimepop-3.4.6.tgz
kimepop --version
```

New projects use the installed CLI's templates. Existing projects receive the
improvements only after you run the following from their clean Git working tree:

```bash
kimepop upgrade --dry-run
kimepop upgrade
kimepop doctor
npm test
```

Review the upgrade report and complete any manual edits it identifies.

Brings an existing project to the kimepop version you have installed:
refreshes `src/core/`, regenerates every module from its spec, and patches
authored files where it finds the exact code an older kimepop generated,
falling back to a listed manual edit rather than leaving a project broken.
`kimepop upgrade --dry-run` runs the real upgrade against a temporary copy of
the project and reports what would change — files added or changed, codemod
before/after snippets, and what `doctor` would report afterwards — without
writing anything inside the project. See
[docs/UPGRADING.md](docs/UPGRADING.md) for what changed release by release.

## What you get in every generated project

- **Runs immediately** — config module, MongoDB connection with graceful
  shutdown, helmet/cors/mongo-sanitize, JWT authentication (with a guarded
  local `AUTH_MODE=dev`), correlation IDs, structured logging, Docker Compose
  with a single-node replica set for transactions.
- **Auto-mounted modules** — a directory under `src/modules` with an
  `index.js` is discovered and mounted; nothing to register.
- **Archive-first** — soft archive with a mandatory reason, actor snapshots on
  every mutation, restore, and hard delete restricted and audited.
- **Optimistic concurrency** — entities own `version`; a losing concurrent
  writer gets `409` rather than silently overwriting.
- **Audit trail** — generated Node repositories append metadata in the business
  transaction. The console can retain authorized event snapshots with
  S3 Object Lock.
- **Consistent envelopes** — `{ success, message, data, meta }` and
  `{ success: false, message, error: { code, details } }` everywhere, with a
  typed error taxonomy behind them.

## Requirements

Node 20.19+ and PostgreSQL, MySQL, SQLite or MongoDB 6+. Generated business
writes require transactions. On MongoDB use a replica set or mongos.
Standalone MongoDB supports reads but generated repositories refuse writes
before changing any data. Existing apps should back up first, validate their
deployment topology, run `kimepop upgrade --dry-run`, then review and apply
`kimepop upgrade` on a clean branch. Keep existing users, signing keys and
role assignments. Test a write and its history before promotion.

For a fresh, isolated MongoDB fixture run `docker compose up -d mongo mongo-init`
inside the generated project. Wait for `docker compose exec mongo mongosh
--quiet --eval 'db.hello().isWritablePrimary'` to return true. When running
the API on the host, use `MONGO_URI=mongodb://127.0.0.1:27017/app?replicaSet=rs0&directConnection=true`
in `.env`. Give each service its own database. The generated compose API
already uses the internal address. Local Docker settings are for development.
Production needs authenticated database connections, verified TLS and
separate deployment approval. Initialize a new IAM administrator only on an
empty installation. Existing accounts require no reseeding.

## Contributing

Read [the contribution guide](CONTRIBUTING.md) and [security policy](SECURITY.md).

## Licence

[MIT](LICENSE)
