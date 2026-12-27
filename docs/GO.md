# Kimepop for Go

`kimepop-go` is a standalone Go CLI that generates Go HTTP services. The
binary embeds the templates and runtime. Both generation and the resulting
service run without Node.js. The generated project has its own Go module,
source code and dependency checksums.

## Local project builder

Run `kimepop-go gui` to open the console. Use `--designer` for the embedded editor alone. The [project builder guide](GUI.md)
covers typed objects, arrays, existing projects, MongoDB and MySQL setup,
database constraints and rollback. Existing-project editing uses the Node.js host.

For an interrupted GUI save, use `kimepop-go source-history` in the original folder.
Compare one save with `kimepop-go source-history --id SAVE_ID`. Only an unconfirmed
save is eligible for `kimepop-go recover-source SAVE_ID ../recovered`. Both commands
use the matching local Node.js console installation and the original operator’s
private journal. [Review the recovery procedure](PLATFORM-OWNERSHIP.md#recover-reviewed-files-into-a-separate-folder)
before choosing a new destination outside the project.

## Choosing a service profile

For a new service with restricted access, use `kimepop-go new pricing --enterprise`.
The flag sets `enterprise` in `kimepop.json`. Both profiles default to PostgreSQL.
The examples below that use development authentication require the standard profile.

| Control | Standard | Enterprise |
|---|---|---|
| JWT authentication | Required outside explicit local development | Always required for protected HTTP routes |
| Issuer and audience | Optional | Set both `JWT_ISSUER` and `JWT_AUDIENCE` |
| Record and action policies | Route permissions plus authored rules | Deny until you implement `domain.Permit` |
| `TRUST_PROXY=true` | Warns at startup | Refused at startup |
| `AUTH_MODE=dev` | Development on loopback only | Refused at startup |

## Enterprise service setup

Version 0.4 changes enterprise authentication and storage. Create a separate
deployment for each tenant and service audience. Use a database or isolated
schema and credentials owned by that deployment. The SQL adapter binds the
store to the tenant and audience on initialization. It rejects other scopes,
standard clients and adoption of populated, unscoped records or audits.
This guard runs at open time. Use database privileges and network policy to
isolate workloads, including any older clients that predate the guard.

1. Create the project with `kimepop-go new pricing --enterprise`, add modules
   and write failing tests for each domain decision. Implement `Permit` and
   `Validate` under `internal/domain/<module>`. Include locality, assignment,
   purpose and access to related records in both read and write tests.
2. Supply `DATABASE_URL`, `TENANT_ID`, `SERVICE_PURPOSE`, `JWT_ISSUER` and a
   service-specific `JWT_AUDIENCE`. Set `JWT_PUBLIC_KEYS` to a JSON object
   mapping each key ID to an unpadded base64url encoding of its raw 32-byte
   Ed25519 public key. Keep signing keys with the identity provider. Roll out
   old and new public keys together, switch issuers to the new key, wait for
   outstanding tokens to expire and roll out the reduced set.
3. Mount PEM files at `TLS_CERT_FILE`, `TLS_KEY_FILE` and `TLS_CA_FILE`.
   Use a narrow trust root for clients. The API requires TLS 1.3 and a verified
   client certificate even for probes. Set `HOST` and `PORT` as needed, then
   start the API with `go run .`. Check `/health` and database readiness at
   `/ready`. Start a separate delivery worker as described below.
4. Verify the real issuer and network configuration with a permitted and a
   denied request. Authentication uses EdDSA bearer tokens with a known
   `kid`, matching `iss`, `aud`, `tenantId`, `purpose`, nonempty `sub` and
   `jti`, and `iat` and `exp` at most 15 minutes apart. Supply `permissions`
   as an array. For `principalType=human`, the issuer must enforce MFA and
   include `mfa` in `amr`. For `principalType=service`, allow the subject in
   the space-separated `SERVICE_SUBJECTS` and grant exact permissions.
   Revoke by token ID with `go run . revoke <jti>`. This blocks subsequent
   use across replicas sharing the database. Never pass the token itself.

Enterprise uses the external issuer exclusively. Local password endpoints,
development access and IAM seeding are disabled. A custom record action,
status change or hard delete requires a human other than the creator and
last editor. This applies even to custom record actions without a status
change. Enforce any additional approval rules and AI restrictions in the
domain. Review how the issuer classifies identities and how ingress restricts
client certificates. Certificate authentication and signed token checks are
independent.

Before switching an existing project, back up data, upgrade, reconcile
custom startup files, regenerate and review every policy, including preserved
rules that may still grant access. Migrate data into an empty scoped target
with an explicit ownership and provenance review. Test the migration and
fallback on isolated copies. Keep the original service and database paired
for rollback and reconcile writes made since cutover.

## Install and run

From the repository root with Go 1.26 or later, run

```sh
go install ./cmd/kimepop-go
```

Make sure your Go binary directory is on PATH. To choose the installation
directory explicitly, use `GOBIN="$HOME/.local/bin" go install ./cmd/kimepop-go`.

```sh
kimepop-go new inventory
cd inventory
kimepop-go m asset --domain assetManagement \
  --fields 'name:string!,category:enum(ICT,Furniture,Vehicle)!,acquiredOn:date!,value:number' \
  --statuses 'draft,active,disposed,archived'
kimepop-go add-sub-module asset repair --fields 'description:text!'
kimepop-go doctor
go test ./...
```

PostgreSQL is the default. Set `DATABASE_URL` to an existing database where the
service can create tables and indexes. To start a new local PostgreSQL 17
database with the generated Compose file, run

```sh
export POSTGRES_PASSWORD="$(openssl rand -hex 24)"
docker compose up -d --wait postgres
export DATABASE_URL="postgres://app:${POSTGRES_PASSWORD}@127.0.0.1:5432/app?sslmode=disable"
APP_ENV=development AUTH_MODE=dev go run .
```

Keep the original password for the lifetime of that volume. The example disables
TLS for a local loopback connection. For a quick SQLite run without Docker,
use `env -u DATABASE_URL DB_DRIVER=sqlite APP_ENV=development AUTH_MODE=dev go run .`.
You can also choose SQLite when creating a project with `--db sqlite`.
The SQLite file defaults to `app.db`. Changing drivers selects a different
database and leaves the existing data in place.

### MySQL and MongoDB document services

Choose `--db mysql` or `--db mongodb` on `new` or `init` for a standard Go
service. Give each service and tenant a dedicated database and credentials.
Supply `DATABASE_URL` privately. MySQL needs a Go driver DSN and InnoDB.
MongoDB needs a URI naming the database and a replica set or `mongos`
for transactions.

Review `kimepop-go migrate plan` and use `kimepop-go migrate apply` with a
migration identity to install the `kp_documents` table or collection and
its bucket index. Switch to the runtime credentials for that database and
run `kimepop-go migrate verify` before seeding or starting the service.
For an older project, [review the runtime upgrade](#import-and-upgrade)
before enabling new features. Back up the entire document store together.

These two profiles support [encrypted scalar fields](PLATFORM-DOCUMENT-PROTECTION.md).
Use `kimepop-go add-iam` for [local accounts](#standard-identity-and-access)
in the service or a separate issuer. Enable [managed record files](#record-files)
with `--files`, and [record history](#audit-evidence) with `auditTrail`.
[Tracked numbering](#calculation-snapshots-and-sequence-lifecycles) supports
gapless allocation, reservations and voids. For existing sequences, pause
writers, regenerate with tracking enabled and review the number backfill
before resuming writes.

Physical query and unique indexes need a separate review
after the base schema exists. In **Indexes**, choose **Inspect database**
and **Review migration**. The equivalent Go commands use the Node.js CLI
companion. Run `kimepop-go indexes plan MODULE`, resolve conflicts, stop
writers and confirm a backup. Set `KIMEPOP_MIGRATION_ACTOR` to the operator
ID and use `kimepop-go indexes apply MODULE --approve DIGEST` with the
current plan digest. Check `kimepop-go indexes status MODULE` afterward.
The installer accepts up to 10,000 records and 32 indexes per module, with
up to eight eligible public scalar fields per index. Protected modules or
more complex definitions need a custom migration.

These drivers support [opt-in retry receipts](PLATFORM-RESOURCE-REPLAY.md).
They exclude the enterprise profile, relational storage, actor indexes,
encrypted equality searches, replica reads, summary projections and
asynchronous or consent-gated custom actions.

### SQL Server and Oracle document services

Choose `--db sqlserver` or `--db oracle` on `new` or `init`. Each generated
standard service links its selected driver directly. Use a dedicated
service database or schema. These profiles use JSON documents, optimistic
revisions and transactional audit writes. Queries scan bounded collections.
Benchmark the expected collection sizes and concurrency before selection.

```sh
kimepop-go new catalog --db sqlserver
cd catalog
kimepop-go m products -f 'name:string!'
kimepop-go migrate plan
# Supply DATABASE_URL privately for the migration principal.
kimepop-go migrate apply
# Switch to runtime credentials on the same service schema.
kimepop-go migrate verify
APP_ENV=development AUTH_MODE=dev go run .
```

The Microsoft driver takes a SQL Server URL. The Oracle driver takes an
Oracle URL with the service name. Configure encrypted connections and trusted
certificates through the driver. Keep connection strings out of command lines.
Use a migration identity for the initial table and index. Oracle commits
DDL implicitly. If installation is interrupted, inspect the table and index
and have the schema owner complete the reviewed plan. Applying again checks
the existing table, its primary key and bucket index. Verification and API
startup issue no DDL. The runtime needs metadata visibility and CRUD grants
on the service table. Ensure the principal resolves the owner's schema.
For Oracle set CURRENT_SCHEMA to the owner on every connection. The service
locks a reserved control row before each transaction, including reads.
This serializes work across instances sharing that service schema and bounds
the lock wait to five seconds. This design favors isolation for small
collections over throughput. Keep every writer on the same managed repository.
The generated scope includes the project name, so renaming a service needs
an explicit data migration.

SQL Server and Oracle exclude enterprise and local IAM services, managed file
storage, record history endpoints, sequence fields, encrypted fields,
custom indexes, replica reads, idempotency receipts,
summary projections and durable workers. Choose PostgreSQL for the full
enterprise workflow. Use vendor backup, restore and migration tooling for
these profiles. The CLI refuses an unsupported migration or driver switch.
The PostgreSQL Compose and SQLite quick-start commands apply only to the
corresponding projects.

In a second terminal, try

```sh
curl -fsS http://127.0.0.1:3000/health
curl -fsS http://127.0.0.1:3000/api/v1/assets \
  -H 'Content-Type: application/json' \
  -d '{"name":"Printer","category":"ICT","acquiredOn":"2026-01-01","value":150}'
curl -fsS 'http://127.0.0.1:3000/api/v1/assets/lookup?q=Pri'
```

Open `/docs` for the local Swagger UI. Fetch the OpenAPI document from
`/docs.json` or `/openapi.json`. The generated `docs/API.md` lists routes,
fields, permissions, reverse references and audit events. To change the
default `/api/v1` prefix for modules and IAM, set `API_PREFIX` to an absolute
path such as `/services/v2`. The served document follows this setting.
Use `CORS_ORIGINS` for a comma-separated list of allowed browser origins.
Allowed origins can send `If-Match`, `Idempotency-Key` and `Prefer` and read
`ETag` and `Preference-Applied` when provided. The server still checks
credentials, permissions and required headers on the actual request.

## Working with specs

| Command | Effect |
|---|---|
| `create-project NAME` or `new NAME` | Creates a new directory. Use `--force` only to refresh an existing matching Go project. |
| `add-module NAME` or `m NAME` | Adds a JSON spec, Go model, hooks and tests. |
| `add-sub-module PARENT NAME` | Mounts a nested resource and adds a required, immutable parent reference. |
| `add-iam` | Adds users, roles, sessions, authentication routes and a role seed. |
| `import-node PATH` | Imports static declarations from a Node Kimepop project. |
| `generate [MODULE]` or `g [MODULE]` | Reads specs and refreshes generated code and docs. Accepts paths such as `asset/repair`. |
| `doctor` | Checks specs and generated files. `--strict` fails on unfinished hook comments. `--no-exit-code` reports problems without failing. |
| `upgrade` | Refreshes generated runtime files and runs generation. Requires a clean Git tree unless you specify `--allow-dirty`. Review dependencies and run `go mod tidy` after a runtime update. |

Writing commands accept `--dry-run`. The CLI finds `kimepop.json` by walking
up from the current directory. The project name determines its Go import path.
Set `database` or declare extra claims under `actor`, for example
`"actor":{"employeeId":{"type":"string","index":true}}`. The index applies to creation, modification and archive snapshots. The earlier `actorFields` array
of names is also supported. Regenerate after changes. Use `--singular` and `--plural` to override naming.

Edit `internal/modules/asset/asset.spec.json` and run `kimepop-go g asset`.
For example, replace the spec with the following to add a dedicated disposal
action. The existing repair module still uses the same parent.

```json
{
  "name": "asset",
  "domain": "assetManagement",
  "fields": {
    "name": { "type": "string", "required": true, "minLength": 2 },
    "category": { "type": "enum", "values": ["ICT", "Furniture", "Vehicle"], "required": true },
    "acquiredOn": { "type": "date", "required": true, "updatable": false },
    "value": { "type": "number", "min": 0 },
    "disposedAt": { "type": "date", "updatable": false }
  },
  "display": ["name"],
  "statuses": ["draft", "active", "disposed", "archived"],
  "initialStatus": "draft",
  "transitions": { "draft": ["active"], "active": ["disposed"] },
  "customActions": {
    "dispose": {
      "method": "PATCH",
      "path": "dispose",
      "from": ["active"],
      "to": "disposed",
      "set": { "disposedAt": "now" },
      "event": "DISPOSED"
    }
  }
}
```

- Fields accept objects or shorthand like `"name":"string!"` in JSON.
  The CLI shorthand accepts `!` for required and
  `[]` for arrays. Types include string, text, email, number, integer, boolean,
  date, enum, ref, objectId, json, attachment and actor. Dates accept RFC 3339
  or YYYY-MM-DD. Use `min`, `max`, `minLength`, `maxLength`, `pattern`,
  `default`, `index`, `unique` and `updatable` to refine a field.
- Use `immutable` for values fixed after creation, `internal` for server-owned
  fields, `inputOnly` for transient create input and `inList: false` to omit
  fields from lists. Internal fields can still appear on reads. Declare a
  compound index with `"indexes":[{"fields":{"region":1,"name":1},"options":{"unique":true}}]`.
- A scalar `owner:ref(person)!` requires a person record. The JSON field uses
  `"type": "ref", "to": "person"`. Add a `status` array to constrain the
  target. `onDelete` defaults to `restrict`, and `onArchive` defaults to
  `allow`. Each accepts either value. Use `"friends":"ref(person)[]"` for
  arrays. Set `check` to false to skip target validation. Use `"within":"client"`
  to ensure both records refer to the same client.
- Set `"copy":{"ownerName":"fullName"}` on a scalar reference to copy the
  person's full name into a generated, server-owned field. A snapshot stays
  fixed until the reference changes. Set `"mode":"sync"` to propagate changes
  to the source field in the same transaction.
- Use `actions` to select built-ins from list, find, create, update, archive,
  restore, delete and changeStatus. Set `bulk` to false to omit bulk routes.
  An optional `permissions` map overrides action permissions. List, find and
  lookup share `read`.
- Custom record actions use PATCH or POST. Declare optional `input` fields
  using the same field objects. In `set`, use `now`, `actor` or `input.fieldName`.
  Wrap constant strings, objects and arrays in a single `literal` key, such as
  `"set":{"category":{"literal":"standard"}}`. Numbers, booleans and null
  can be written directly when the field accepts them. A target status becomes managed and cannot be reached
  via the generic status endpoint.
- Set `target` to `query` for a GET or `collection` for a collection command.
  Supply array parameters by repeating the key, as in `?labels=a%2Cb&labels=c`.
  This yields two labels, `a,b` and `c`. A comma within a value is preserved.
  Use `true` or `false` for booleans and decimal syntax for numbers.
  Declare dependencies with `"uses":["person"]`. Edit `action_<name>.go`
  to use `ctx.Input`, `ctx.Actor`, `ctx.Record`, `ctx.Find` and `ctx.List`.
  For large dependencies use
  `rows, more, err := ctx.ListPage("person", filters, page, limit)`.
  Pass a `map[string]string` of equality filters, page 1–1,000,000 and limit
  1–100. This reads active records in ID order, applies the same access rules
  and projection as `ctx.List`, and stops after the next visible row.
  Existing calls to `ctx.List` still collect all visible matches.
  Return results through `ctx.Data` and `ctx.Meta` for queries and collections.
  For record actions, set `ctx.Changes` and choose `ctx.Status` when `to`
  lists multiple outcomes. Return `core.Reject("reason")` for a business rule
  violation. Commands can use `ctx.Call` to run another use case. All writes
  share a transaction even when the imported spec omits `transaction`.
- `hooks.go` contains the record policy, typed `Validate(Entity)` and the
  original `Apply` hook. Use `OnEvent` in `events.go` for post-commit work.
  Ordinary regeneration preserves authored Go files. Explicit `--force` on
  add or generate resets hooks in scope. `add-iam --force` also replaces
  the IAM specs and seed. Keep edits out of generated runtime and `*_gen*` files.

## Import and upgrade

Run these commands from a new Go project to reuse an existing Node project.

```sh
kimepop-go import-node ../node-project --dry-run
kimepop-go import-node ../node-project
kimepop-go doctor
go test ./...
```

The importer parses static CommonJS object literals in `src/modules/**/*.spec.js`,
actor declarations in `kimepop.config.js` and the IAM role seed when present.
It rejects executable expressions and module collisions. Port authored JavaScript
policies, handlers and custom logic into Go hooks and test them before use.
Review inferred legacy actions, local references and parent links. Backfill
missing parent keys before requiring them. Database migration from MongoDB is separate. Node upgrade codemods apply only
to JavaScript projects.

For an existing Go project, review `kimepop-go upgrade --dry-run`, then run
`kimepop-go upgrade`, `kimepop-go doctor` and `go test ./...`. The upgrade
refreshes runtime files and merges dependencies. It replaces the unchanged
0.1, 0.2 or 0.3 starter. Commit `.kimepop/state.json` with the project. It tracks
authored file hashes so untouched module guides can follow spec edits. If you customized `main.go`, merge the new bootstrap and
configuration wiring manually from a fresh project before enabling IAM.

## Standard identity and access

SQLite, PostgreSQL, MySQL and MongoDB support local accounts for an embedded or
standalone issuer. SQL Server and Oracle still require external authentication.
For a MySQL or MongoDB project created before local identity support, run the
upgrade checks above before adding IAM. The upgrade can update an unmodified
document starter. Merge customized startup files manually to retain schema
checks, bootstrap support and service configuration. MySQL needs InnoDB.
MongoDB needs a replica set or mongos. Apply and verify the document schema
before seeding. Use a separate database and credentials per service and tenant.

By default an external issuer supplies tokens. For local accounts, run
`kimepop-go add-iam`. Review `internal/modules/roles/permissions.json`
and edit `internal/modules/roles/seed/roles.json` before bootstrapping.
The default administrator has all permissions. Choose an empty IAM database,
set the database environment described above and use a password of at least
12 characters. The following example uses zsh and reads it without echo.

```zsh
export IAM_ADMIN_EMAIL=admin@example.org
export JWT_SECRET="$(openssl rand -hex 32)"
read -rs 'admin_password?Administrator password '
printf '%s\n' "$admin_password" | go run . seed-iam
unset admin_password
unset AUTH_MODE
go run .
```

Keep the signing secret stable and supply it through the environment.
IAM requires it even in development. The bootstrap refuses to overwrite
existing users or roles. Under `/api/v1/auth`, POST `login` with `email`
and `password`, POST `refresh` with `refreshToken`, GET `me`, POST
`change-password` or POST `logout`. Refresh tokens rotate. Reusing a
spent token revokes the session family. Password changes revoke sessions.
All four local issuer adapters share login budgets across replicas of the same
service. An unsuccessful attempt consumes both network and account limits.
Each 15-minute window allows 100 network attempts and 10 per account and
network pair. A successful login refunds its reservation once. A failed refund
retains the stricter budget. Keep time synchronized across replicas. Custom
repositories without this capability use a process-local fallback.

## API behavior and storage

Standard development mode grants all permissions. It requires both development flags
and binds to loopback. For standard authentication provide a random `JWT_SECRET` of at
least 32 bytes. The server expects an HS256 bearer token from your issuer
with expiry, `sub` or `userId`, and a string array of `permissions` such as
`["asset:read","asset:create"]`. A wildcard grants all route permissions.
Use `JWT_ISSUER` and `JWT_AUDIENCE` to constrain the tokens.
The actor snapshot retains userId, fullName, email and declared scalar claims.
Development overrides include `DEV_USER_ID`, `DEV_USER_NAME`, `DEV_USER_EMAIL`
and `DEV_USER_EMPLOYEE_ID` for a declared employeeId.

Lists support page, limit (1–100), comma-separated sort fields (prefix with
`-` for descending), status and scalar filters. Use `includeArchived=true`
for all records or `isArchived=true` for archived records alone. Lookup accepts up to 200 IDs via
`?ids=a,b` including archived records, or `?q=prefix` for up to 20 active
matches on the first display field. Record policies apply before pagination.

Lists include exact `meta.total` and `meta.pages` by default. When the client
needs only next and previous navigation, send the single header
`Prefer: count=none`. A successful response includes
`Preference-Applied: count=none` and `meta.page`, `limit`, `hasNext` and
`hasPrev`. The service stops reading once it finds one more authorized row.
Deep pages, selective policies and database sorting can still be expensive.
Omit the header to request exact counts again.

Sorting accepts public persisted fields and creation and modification timestamps.
A trusted wrapper may opt additional persisted fields into `Module.ExtraSortable`.
Never allow request parameters to choose this list or sort by secrets.

Writes return a version. Include that value in the next mutation to reject
stale edits with HTTP 409. Bulk create and update accept `{"items":[...]}`
with up to 100 objects. Include the entity ID on update. Bulk archive,
restore and delete accept `{"ids":[...],"reason":"..."}`. Arrays of objects
from earlier Go projects also work. Use
`PATCH /{id}/status` with a status, `PATCH /{id}/archive` with a reason,
and `PATCH /{id}/restore` with an empty object to restore the initial status.
Send a nonempty `reason` with DELETE. Starting with 0.4 the standard profile
allows authorized deletion of active records. Enterprise also requires prior
archival and independent review. Restrict delete permissions before upgrading.

Default client addresses come from the TCP connection. When deployed behind
a proxy, set `TRUST_PROXY` to the trusted proxy CIDRs. Hop counts require a
fixed network path. Verify that the edge replaces untrusted forwarding headers.
The SQL login budget allows 100 attempts per network key and 10 per network and account pair in 15 minutes. Successful requests refund their reservation. Refresh
tokens rotate. Password changes invalidate old refresh credentials at commit.
The response reports incomplete session cleanup through `sessionsRevoked`.
Previously issued access tokens can remain usable for up to 15 minutes.

## Architecture and persistence

Each module has a typed entity and authored rules under `internal/domain/<key>`.
Implement `Validate` there and enforce tenant, actor and assignment checks in
`Permit`. Query and collection actions have no current record. List and lookup
apply the find policy per record. Pair a negative and positive test for each
decision. Keep authoritative values such as price ceilings in the domain and
use explicit currency units and integer minor units or an exact decimal type.

`internal/application/<key>` owns a typed `Reader` interface. For a declared
dependency on `client`, an action can inject `client.Reader{Context: ctx}`
from the module adapter into its use case. Its `FindByID` checks the dependency
and policy in the current transaction. Enterprise nested reads and writes require the target action permission. Define additional business-specific ports
in the consuming package. Keep HTTP, SQL, messaging and third-party SDKs in
adapters. The generated architecture test checks the dependency graph.


`internal/schema` defines the spec and field rules. `internal/application`
implements use cases against `Repository` and `Tx` interfaces.
`internal/identity` handles passwords and tokens. `internal/core` exposes
the HTTP adapter and types for authored hooks. `internal/store` implements
SQL persistence. `main.go` wires them together. Record events include
public snapshots, changes, actor and correlation ID. Treat the audit table
as sensitive. In-process subscribers run after commit and have no retry queue.

Register ordered subscribers before serving requests with
`m.Subscribe("ASSET_CREATED", handler1, handler2)` and check the returned
error. The module's `OnEvent` runs once before subscribers. Each receives a
separate snapshot. Pass an optional `core.ActionMiddleware` to `core.Handler`
to wrap individual module keys and action names after the permission check.
Bulk create emits one count event. Other bulk writes emit one event per item.

The SQL adapter stores records in `kp_records` as PostgreSQL JSONB or SQLite
JSON text and creates expression indexes. Each write and its `kp_audit`
entry share one transaction. PostgreSQL serialization and deadlock errors
can retry the transaction up to three times. Keep external calls out of hooks. Copy synchronization happens in that transaction
and preserves the dependent record’s user-edit version. Index translations
support sparse indexes, simple equality and string-type partial predicates, and
English strength-2 case folding via SQL lower(). SQL case folding can differ
from MongoDB collation. PostgreSQL text indexes use a simple GIN search vector.
SQLite uses an expression index without full-text query equivalence. Startup creates missing indexes. Removing an
index, changing constraints on existing data, or backfilling fields requires
an explicit database migration. For another database implement
`core.Repository` and `core.Tx` and wire the adapter into `main.go`.

## Delivery and recovery

Enterprise writes queue version 1 notifications alongside the record and
audit. They carry `schemaVersion`, `eventId`, `name`, `module`, `occurredAt`
and applicable `id`, `version` and `tenantId`. Fetch business data through
an authorized API. Local authentication audits are excluded from delivery.
Standard projects can opt in through `store.WithOutbox` and custom wiring.

Run `go run . outbox-worker` with the enterprise configuration, a worker
client certificate and `OUTBOX_URL` set to an HTTPS receiver without user
information, query or fragment. Each JSON POST has an `Idempotency-Key`
equal to the event ID. Only 2xx acknowledges delivery. Acknowledgement
deletes the pending row. A crash can repeat a delivery and workers may
deliver out of order. The HTTP timeout is 20 seconds and leases last one
minute. Failed attempts back off exponentially and stop after eight failures.

Monitor outstanding count, age, failed deliveries and quarantined events.
Inspect `SELECT event_id, attempts, due FROM kp_outbox WHERE attempts >= 8`.
After fixing the cause, run `go run . outbox-requeue <event-id>` and verify
the receiver's committed result. In a receiving service use
`db.Consume(ctx, consumer, eventID, handler)` with inbox tables enabled.
Commit local effects through the supplied transaction. Acknowledge only
after success. Use a separate outbox for further external effects. Define
retention for deduplication records against your replay and recovery windows.

For an independent audit check, run `go run . audit-checkpoint` and capture
stdout in a new protected file. Require a successful exit before accepting
the file. Sign or seal it under separate custody outside the database.
Run `go run . audit-verify < checkpoint` with the trusted file on the same
database engine after recovery. The check covers rows visible at checkpoint
time, including duplicate counts. It allows later inserts. It cannot prove
the authenticity of an untrusted checkpoint or detect omissions before
capture. It sorts the audit table and streams hashes. Budget for this work
and check the database's JSON representation before a major upgrade.

Rehearse backup, restore and rollback with writers and workers stopped.
Verify scope, checkpoint, records, pending deliveries, revocations and inbox
markers before admitting requests. After restoring an older copy, reconcile
changes after the backup, including revoked credentials and downstream
effects. Measure recovery time and data loss against service objectives.

## Testing

For a new rule or a bug in an existing module, write a focused failing test
in the module’s `hooks_test.go`. Each module includes a working example
that checks validation and error propagation. Run it, implement the smallest necessary change,
rerun the test, then refactor with the full suite passing. Regenerate and
run `go test ./...` to verify that authored behavior survives generation.

From the generator repository, run `go test -count=1 ./...` and `go vet ./...`.
The suite builds generated projects and exercises their HTTP APIs on SQLite.
Set `KIMEPOP_TEST_POSTGRES` to a test DSN with schema creation permissions
to run the same tests on PostgreSQL. Each run creates and drops isolated
schemas. With Node dependencies installed, set `KIMEPOP_NODE_PARITY=1` to
generate a Node fixture and compare its documented module routes and
permissions with the imported Go project's OpenAPI document. Use
`GOFLAGS=-race` to run generated child test processes under the race detector too.

Set `KIMEPOP_POSTGRES_BIN` to a PostgreSQL binary directory containing
`initdb` and `pg_ctl` for the disposable cold restore drill. The generator
repository includes `scripts/verify-go.sh` for the full local gate.

## Declaration reference

| Module options | Effect |
|---|---|
| `name`, `singular`, `plural`, `basePath` | Select entity names and the route segment. Child modules inherit the parent path. |
| `domain`, `description`, `businessContext` | Set the event prefix and explain the resource and its use. |
| `fields`, `display`, `indexes` | Define the record, lookup labels and compound indexes. |
| `statuses`, `initialStatus`, `transitions`, `managedStatuses` | Define state, allowed transitions and states reserved for business actions. |
| `workflowPolicy` | Optional versioned rules, transition guards and calendar. The compiler rejects private or unknown record facts in conditions. |
| `actions`, `permissions`, `bulk`, `customActions` | Select operations, grants, batch routes and explicit extensions. |

Each field has a `type`. Supported values are `string`, `text`, `email`,
`number`, `integer`, `boolean`, `date`, `enum`, `objectId`, `json`,
`attachment`, `actor` and `ref`.

| Field options | Effect |
|---|---|
| `dynamicDefault` | On create, fill an omitted scalar using `now` for a UTC `date` or `timestamp`, `today` for `dateOnly`, or `uuid` for a random version 4 UUID. Updates preserve these values unless explicitly edited. Existing rows require a separate migration. |
| `array`, `required`, `default`, `values` | Set multiplicity, presence, fallback and enum choices. |
| `min`, `max`, `minLength`, `maxLength`, `pattern` | Bound numbers, lengths and string formats. |
| `trim`, `lowercase` | Normalize strings before validating them. |
| `internal`, `inputOnly` | Reserve a stored field for the server or accept a transient creation input. |
| `immutable`, `updatable`, `parent` | Prevent changes, control ordinary updates or mark the owning record. |
| `filterable`, `inList`, `searchable` | Configure equality filters, list projection and search metadata. |
| `index`, `unique` | Request an index or a uniqueness constraint. |
| `description`, `example` | Document a value. Derived fixtures prefer a valid example, including individual array elements. |
| `to`, `check`, `status`, `within` | Identify the target and constrain existence, state and shared ownership. The legacy `ref` option on objectId identifies a model during import. |
| `copy`, `mode`, `onArchive`, `onDelete` | Configure snapshots or synchronization and guards against dangling references. |

Routes below are relative to the module path. The registry in each module's
`Definition` binds its routes and hooks. The generator never routes undeclared actions.

| Action | Method and relative path |
|---|---|
| `list` | GET / |
| `find` | GET /{id} |
| `lookup` | GET /lookup when list or find is enabled |
| `create` | POST / |
| `update` | PATCH /{id} |
| `archive` | PATCH /{id}/archive |
| `restore` | PATCH /{id}/restore |
| `changeStatus` | PATCH /{id}/status |
| `delete` | DELETE /{id} |

A custom action's `target`, `name`, `method` and `path` select the operation.
A built-in operation requires an explicit grant and preserves authored hooks on regeneration. Choose one of these `builtin` values.

- `workflow` returns the declared statuses and initial status on GET.
- `transitions` accepts one required GET query parameter named `stage`, such as `?stage=draft`. Its value must be a declared status. The response includes `stage`, `destinations` and a boolean `terminal`. These are workflow definitions. The service checks record access and permissions when performing a transition.
- `publish` accepts a POST collection event with a required reason of up to 180 characters.
- `records` runs a filtered GET query over authorized, active records. Enable the module’s `list` action. The caller needs both the list grant and the action grant. The `projection` maps public request and response names to module fields. Use 1–4 required equality filters, 1–8 public scalar columns and a limit of 1–50 rows. Filters accept filterable strings, enums and booleans. Masked, hidden and permission-protected fields cannot be projected.

For example, with a filterable string field `code` and a public integer `quantity`, use this mapping in a `records` query.

```json
{
  "projection": {
    "filters": { "refCode": "code" },
    "columns": { "units": "quantity", "label": "code" },
    "limit": 20
  }
}
```

The request must provide `?refCode=...` exactly once. The result contains `items` and `truncated`. The latter becomes true when at least one more authorized record matches.

Set `permission` for its grant and `event` for its audit event. Declare
`input`, permissible `from` and `to` states, `set` assignments and `uses`
dependencies. The `transaction` option cannot disable atomic command execution.
Creation sets createdBy and lastModifiedBy. Archive sets archived status if
declared. Restore clears the archive metadata and resets status to initialStatus.

Policies return a Go `bool`. To deny an operation, return false. A transactional
hook may run more than once. Run repository operations one at a time and use
`ctx.Call` to join the current transaction. This validates inputs and applies
record policy. The standard profile relies on the calling route for permission
checks. Enterprise additionally requires the target permission. The service
buffers events during the transaction, records mutation audits atomically
and invokes subscribers after commit. Queries produce no mutation event.

In standard modules the create and update validators project the declared
request fields. Extra keys and server-owned fields are ignored. A single
record's URL determines its identifier. Enterprise and IAM writes reject
unknown or protected fields. Use separate negative tests for each profile.

A record or collection hook can append `core.HookEvent` values to
`ctx.Events`. Supply a nonempty `Name` and optional `Entity` and `Metadata`.
The updated record is the default entity for record actions. The primary
event carries `ctx.Meta`. Additional events are audited only when their
names match a module's declared route events. Others are local notifications
to the emitting module and have no durable delivery guarantee. Observers
receive the parent event, its additional notifications and then nested
events after commit. A rollback discards all three groups. Keep sensitive
data out of metadata and custom payloads. Managed states are protected from
direct changes even when create and restore set one as the initial state.

## Contracts to preserve during an upgrade

Run `upgrade --dry-run` and check the role warnings. A role that can update a
record may still lack permission for status changes. Decide which roles should
receive that grant before changing the seed. Upgrading leaves those grants intact.
Archive does not consult `transitions`. Restore returns to `initialStatus`.
For related fields in generated fixtures, set explicit examples that satisfy
the business rule, such as an `endsAt` later than `startsAt`.

The resolver checks the reference values after the write would be applied,
including changes to the owning field of a scoped reference. It checks newly
added array IDs and preserves an unchanged snapshot. Clearing a reference
clears its copies. Keep the referenced service's private data out of snapshots.

The service transaction starts before the first repository operation. A list
can be that first operation. Use the action context for nested calls. Hooks
cannot inject an external session or publish an uncommitted notification.
Register `SubscribeFrom` during startup to observe declared events from
another non-IAM module in the same service. The handler receives identifiers,
version, event name and timing. Load any needed business data through the owning
module's authorization checks. Required delivery to another service goes
through the transactional outbox.

If startup code was customized, pass `modules.ActorDateFields` into
`core.Auth.ActorDateFields` alongside `ActorFields`. A verified date claim
then becomes a UTC time in the snapshot. Missing declared attributes serialize
as null. These settings do not grant permissions or authenticate a caller.

## Managed files, publication and CSV exports

Enable features per module. Existing modules keep their routes after an upgrade.
For a new project, run the following command from its root.

```sh
kimepop-go m report -f 'title:string!,amount:decimal(21,2)!,currency:enum(TZS,USD)!' \
  --files --export title,amount,currency --publication --unarchive
```

For an existing service, back up the database, review `kimepop-go upgrade --dry-run`,
upgrade the runtime, then edit the module spec and run `kimepop-go g`.
Workspace module specs accept the same keys. For example, merge the
following settings into a report with these fields and the standard actions.

```json
{
  "files": true,
  "exportFields": ["title", "amount", "currency"],
  "unarchive": true,
  "lockPublished": true,
  "statuses": ["draft", "published", "archived"],
  "customActions": {
    "publish": {"from":"draft", "to":"published", "event":"PUBLISHED"},
    "unpublish": {"from":"published", "to":"draft", "event":"UNPUBLISHED"}
  }
}
```

The `--publication` preset emits these editable record actions. Both destinations
are managed. Generic status changes cannot bypass their permissions.
The preset sets `lockPublished` to block ordinary updates while published.
Apply equivalent restrictions to any additional custom actions you author.
Setting `unarchive` to true adds `PATCH /{reportId}/unarchive`. It uses the restore grant, policy and event.
It clears the archive fields and returns to the initial state. Archive and
restore retain their original URLs. Publication does not grant anonymous access.

### Record files

Set `files` to true to require the following operations in addition to
`find`. Each requires the parent read grant, the individual operation grant,
and both find and action policies on the current parent. Configure enterprise
policies in domain.Permit. No public URLs are issued.

| Method relative to /api/v1/reports | Default permission | Result |
| --- | --- | --- |
| POST /{reportId}/files | report:uploadFile | 201 with file metadata |
| GET /{reportId}/files | report:listFiles | Metadata array |
| GET /{reportId}/files/{attachmentKey} | report:downloadFile | Bytes as an attachment |
| DELETE /{reportId}/files/{attachmentKey} | report:deleteFile | Requires a JSON reason of 1–500 bytes |

Example with a synthetic document, an existing record and a locally configured
development server. Use the returned data.fileId as FILE_ID.

```sh
base="http://127.0.0.1:3000/api/v1/reports/$REPORT_ID/files"
printf '%s\n' 'sample content' > sample.txt
curl -f -F 'file=@sample.txt' "$base"
curl -f "$base"
curl -f "$base/$FILE_ID" -o copy.txt
cmp sample.txt copy.txt
curl -f -X DELETE -H 'Content-Type: application/json' -d '{"reason":"superseded"}' "$base/$FILE_ID"
```

To attach a file to a reviewed version, send the optional header
`X-Kimepop-Parent-Version` once with that positive integer, without leading
zeros. Invalid or duplicate values return 400. An authorized upload to a
stale version returns 409 without storing the file. Upgrade the service
before deploying clients that rely on this check.

Supply one multipart part named file. Accepted extensions are .txt, .csv,
.pdf, .png, .jpg and .jpeg, checked against detected content type. Files are
nonempty, limited to 8 MiB each and 20 per record. The server generates opaque
IDs, checks SHA-256 on reads, and never uses client filenames as storage paths.
Archived records hide files. Published records block file changes. Upload and
deletion increment the parent revision and record the editor. Refetch before
making a versioned change. Enterprise deletion requires an independent reviewer.
Remove files before permanently deleting the parent.

The optional FileRepository port stores bytes and metadata inside the existing
transaction. PostgreSQL uses BYTEA and SQLite uses BLOB in `kp_files`. MySQL and
MongoDB store bytes and metadata in separate private `kp_documents` buckets,
scoped to the service, module and parent. Upgrade older document projects
before enabling files. On MySQL configure the client and server packet limit
to at least 16 MiB to allow an 8 MiB file plus encoded metadata.
A failed audit or outbox write rolls back the change. Audit metadata omits
bytes and filenames. The original attachment field remains metadata only.
The database backup must include `kp_files` or the complete document store.
After rolling back the binary, keep the private storage intact and block
parent deletions until the file-aware runtime returns.
Provide storage encryption, malware scanning or quarantine, retention policy,
request rate limits and backup access controls before accepting untrusted
production content. MIME checking and checksums do not perform malware analysis.

### CSV export

Declare `exportFields` in the desired column order. GET /api/v1/reports/export
requires report:read and report:export. The find and export policies both
apply before paging. The ID is always first. Internal, input-only, list-hidden,
array and object fields cannot be selected. Formula-like text is prefixed with
an apostrophe. The service audits the exported row count. List filters and
sorting apply. Request page=1&limit=100 and increment page while X-Has-Next
is true. Pages are separate transactions and can reflect concurrent edits.

### Exact decimal amounts

Declare `decimal` using `amount:decimal(21,2)!` or
`{"type":"decimal","precision":21,"scale":2,"required":true}`.
Set `precision` to 1–38 total digits and `scale` from zero to precision minus
one. Supply a fixed-scale JSON string such as "9007199254740993.01".
Numeric literals, exponent notation, negative zero, excess digits and implicit
rounding are rejected. The generated entity preserves the string. Use exact
arithmetic in business rules and keep currency or unit explicit.

Each HTTP handler allows four simultaneous file or CSV requests. Excess
requests receive 429 and Retry-After. This local limit protects process memory.
Set an aggregate limit at the gateway for deployments with multiple replicas.

### Prometheus metrics

Set METRICS_ENABLED=true to serve GET /metrics on the generated module
handler. Use an authenticated principal with the metrics:read grant. This
endpoint defaults to off. The development profile grants local wildcard access.
The handler reports completed requests by status class, in-flight requests,
and aggregate duration in seconds. It excludes scrapes and avoids path,
record, identity and query labels. Workspace contract routes served before
the module handler are outside these counters.

## Data foundations

Use `money`, `quantity` and `percentage` with the same precision and scale syntax
as decimal. For money(18,2) send {"amount":"19.95","currency":"TZS"}.
For quantity(12,3) send {"value":"1.250","unit":"kg"}. Percentage is a fixed
decimal string from zero through 100 inclusive. Use `currencies` and `units`
as allowlists. Without them, currency codes must be recognized uppercase ISO codes
and units must be nonempty names up to 32 bytes. Exact values accept fixed-scale
string bounds via min and max. Serialized declarations may use `minExact` and
`maxExact` for those strings. Use a separate field for arithmetic on each
unit. Formulas do not convert currencies or units.

| Field types | Wire contract |
| --- | --- |
| `currency`, `country` | Recognized uppercase three-letter currency and two-letter country codes |
| `uuid`, `ulid` | Hyphenated hexadecimal UUID and uppercase 26-character ULID |
| `bigInteger` | Decimal integer string with up to 1,000 digits |
| `dateOnly`, `timeOnly`, `timestamp` | YYYY-MM-DD, HH:MM:SS and RFC 3339 with optional fractional seconds |
| `duration`, `dateRange` | Go duration string or an object with inclusive start and end calendar dates |
| `phone`, `url` | International + and 7–15 digits, or an HTTP(S) URL without user information |
| `address` | Required country, line1 and city. Optional line2, postalCode and region |
| `coordinates` | Numeric latitude and longitude in degrees |
| `localizedText` | Map of canonical language tags to nonempty strings |
| `object` | Closed object with nested field declarations in `properties` |

Set `minItems`, `maxItems` and `uniqueItems` on arrays. For record fields
use `requiredWhen`, `visibleWhen` and `mutableWhen` with equality conditions
such as {"paid":true}. All entries must match. Conditional edits require both
the old and proposed state to match. Visibility controls projection. Continue
to enforce access through record policies. Avoid using conditional fields as
identifiers. Cross-field `rules` accept a kind and fields. Use exactlyOne,
atLeastOne, atMostOne, before for two dateOnly fields, or nonOverlapping
for a required dateRange followed by required string, enum or reference
scope fields. Non-overlap checks run against other active records during
writes. For uniqueness among active records set
`"partialFilterExpression":{"isArchived":false}` in the unique index options.

Set `validateCreate` to true to enable POST /validate relative to a module.
It uses create permissions and policy and runs the create transaction through
the database constraints. A valid request returns data.valid=true after rollback.
A preview reserves no number and makes no guarantee about a later write.

### Exact calculations and reference numbers

The following module spec calculates a total from two fields and issues
a reference scoped by branch and financial year.

```json
{
  "name":"invoice",
  "fields":{
    "branch":{"type":"string","required":true,"immutable":true},
    "serial":{"type":"sequence","numbering":{"format":"INV/{scope}/{fiscalYear}/{number}","fiscalMonth":7,"scope":"branch","width":6,"start":1}},
    "price":{"type":"decimal","precision":18,"scale":2,"required":true},
    "count":"integer!",
    "total":{"type":"decimal","precision":24,"scale":2,"computed":{"op":"multiply","args":["price","count"],"version":1}}
  }
}
```

Use `computed` for a read-only result. The compiler checks dependencies
and rejects cycles. It permits at most 64 formulas per module. Numeric
operators include add, subtract, multiply, divide, sum of one array of at
most 10,000 elements, and if with a boolean selector and two numeric
alternatives. Use addDays with a dateOnly and an integer for a dateOnly
result. Results requiring rounding are rejected unless rounding is set
to halfEven, halfUp or truncate. Increase version when changing a rule.
Writes recalculate in dependency order and include formula versions in
metadata. Set virtual to true for recalculation on reads without a stored
result. Audits can still contain snapshots of derived values.

The `sequence` field uses `numbering`. Include one {number} in format.
Optional tokens are {year}, {month} (YYYY-MM), {fiscalYear} (starting year)
and {scope}. Periods use UTC. Use an immutable required string or enum for
scope with a 1–64 character alphanumeric, underscore or hyphen code. The
counter starts at one by default. Allocation, the permanent number register
and record creation commit or roll back together. Include kp_sequences and
kp_number_register in backups. Do not reset them on deletion or restore.
A format or scope change creates a different series. Check existing references
and backfill legacy rows before enabling these declarations on populated data.

### Protected values, linked files and custom validation

- A `secret` stores a one-way scrypt digest. Provide 12–1,024 bytes and at
  least 12 normalized characters. The managed PostgreSQL, SQLite, MySQL and
  MongoDB adapters encrypt a top-level scalar `encrypted` string using
  AES-256-GCM. Supply a separate, randomly generated 32-byte Base64
  `KIMEPOP_FIELD_KEY` per service and tenant
  through a secret manager. Missing or malformed keys prevent startup. The
  database adapter decrypts into trusted memory. Both types are omitted from
  public records and audit snapshots. They cannot be used as display, filter,
  sort or export fields. Never include them in hook errors, metadata or custom
  responses. Rehearse key backup and re-encryption before rotating the key.
  A different key cannot read existing ciphertext. Hash or encrypt legacy
  data in a reviewed migration before declaring a field protected.
- A `file` or `image` field stores the ID of an existing attachment on the same
  record. A `document` stores an immutable content reference with fileId
  and sha256. Upload first, then PATCH the parent with the returned metadata.
  Replacing the link does not remove the previous file. Clear links before
  deleting their target. File fields require files=true and are optional.
- A `polymorphicRef` accepts an object with module and id. Declare a
  `targets` array of eligible local modules with find routes. Access requires
  the target read permission and find policy. Unlink before archive or deletion.
- A `geometry` accepts two-dimensional GeoJSON Point, LineString and Polygon
  objects with bounded longitude and latitude. Rings must close. No topology
  checks or spatial indexes are provided. A `richText` field accepts only
  balanced p, strong, em, ul, ol, li, code, blockquote and br tags without
  attributes. Unsupported markup is rejected. Escape text for the destination
  context when rendering.
- Optional module `validators` are reusable by name through a string, text or
  phone field's `validator` key. Supply one pattern, or use countryField and
  patterns to select a country-specific expression. Unlisted countries fail.
  The HTTP adapter negotiates messages through Accept-Language and returns
  error.rule alongside the existing VALIDATION_ERROR code.

```json
{
  "name":"office",
  "fields":{
    "country":"country!",
    "code":{"type":"string","validator":"area"}
  },
  "validators":{
    "area":{
      "countryField":"country",
      "patterns":{"TZ":"^[0-9]{5}$"},
      "code":"AREA_CODE",
      "messages":{"en":"Check the area code","sw":"Kagua msimbo"}
    }
  }
}
```

These patterns are illustrative. Verify jurisdiction-specific rules with
the owning service.

### Calculation snapshots and sequence lifecycles

A formula may use a scalar field copied from a checked reference in explicit
snapshot mode. Creating or changing the link requires the target find grant
and a successful record policy. A copied historical price remains visible to
readers of its owner. Only use it where they are entitled to that value.
The metadata.calculations map records the operator, argument names, scale,
rounding and formula version. Persisted formulas also record the result.
Keep old formula definitions with the source revision for historical replay.

Both CLIs accept `--fields 'serial:sequence(gapless,reserveUntil:approved,voidOn:cancelled)'`
with `--statuses draft,approved,cancelled`. The [numbering editor](GUI.md#gapless-numbers-and-reservations)
sets the same three options. PostgreSQL, SQLite, MySQL and transactional MongoDB
support tracked numbering. On MySQL and MongoDB, upgrade the generated
framework before enabling tracking or unique combinations. Keep the private
document buckets, including the counters, register and audits, together
during backup and recovery. See live results.

For an existing plain sequence, pause writers and back up the database.
Regenerate with tracking enabled. Preview with `kimepop-go backfill-numbers ticket.serial`
or **Project tools → Backfill numbers**. Check each proposed state. Set
`KIMEPOP_MIGRATION_ACTOR` and add `--approve` with the preview digest to apply.
Existing numbers stay unchanged. With versioned migrations, create the tracking
revision and backfill before running `migrate apply` and `migrate verify`.
See the [backfill guide](GUI.md#backfill-existing-numbers) for recovery and limits.

Set gapless in a numbering declaration to retain all committed allocations
within a series and disallow record deletion. Set reserveUntil to the status
that issues a reserved number and voidOn to the cancellation status.
Cancellation requires a reason. Voids remain in the register and consume
their number permanently. Use metadata.numberStates to check the current
state. Restrict lifecycle transitions with permissions and record policies.

## Relationships and SQL storage

- A checked reference with `oneToOne` uses a unique index. A normal scalar
  link allows multiple children per parent.
- Set `authorizeLink` to true to check the target find grant and record
  policy on assignment. This also works for arrays. The target must support
  find. A caller who has lost access can still clear an optional reference
  if the owner permits the edit.
- For a same-module parent reference set `hierarchyDepth` to a maximum of
  1–64 edges. The field must be optional and scalar. Linking checks the
  ancestor chain and denies cycles. Moving a subtree checks the resulting
  depth of descendants. Moves currently scan the module and refuse graphs
  with more than 100,000 edges.
- After creating member and group modules, run
  `kimepop-go m membership --junction member,group`. The generated link
  has immutable references and a unique pair index. Supply the initial
  pair on creation. Archive restrictions protect active memberships.
- The default `storage` strategy is document. Select public fields in `columns` for a typed subset. Set
  `"storage":"hybrid","columns":["price","units"]` on a module
  with public scalar price and units fields. The adapter derives a SQL
  view and maintains a table in the same transaction as the JSON record.
  For sale these are kp_view_sale and kp_entity_sale. The document remains
  authoritative. Keep private tables and views within the owning service.
  No authorization policy is applied to direct SQL access.
- Hybrid mode supports text, enum, reference, integer, boolean, decimal,
  percentage, UUID, ULID, currency, country, dateOnly and timestamp fields.
  PostgreSQL uses native numeric, UUID and temporal columns. SQLite uses
  text for exact decimals, dates and UUIDs. The service checks values before
  saving. Do not rely on SQLite casts for external input validation.

### Managed migrations

An existing service retains its automatic initialization until an operator
applies a baseline. Use a disposable copy of the database to rehearse the
upgrade first. Back up the database, configuration, keys, generator, service
binary and migration directory. Stop writers and workers before cutover.

```sh
kimepop-go migrate diff
kimepop-go migrate create initial
kimepop-go migrate plan
kimepop-go migrate apply --dry-run
kimepop-go migrate apply
kimepop-go migrate status
kimepop-go migrate verify
```

Use the project's configured driver and provide DATABASE_URL explicitly.
Use a persistent file path for SQLite. Enterprise services require TENANT_ID
and JWT_AUDIENCE matching the target database. Run with authorized database
credentials and isolate schemas and service accounts per tenant and service.

Commit migrations/*.json with the matching application source. The offline
plan lists the full revision chain and SQL objects for review. It omits
internal bookkeeping, scope queries and lock statements. The SQL is a
description and must never be piped into a database. Apply regenerates
statements from validated specs. It checks file checksums, database scope,
catalog fingerprints and existing values in a transaction. Verify compares
typed projections to the source records in both directions. Check the
migration history and database audit logs after deployment.

Subsequent changes follow the same steps with a different migration name.
Use one revision at a time on an existing installation. Fresh installations
can initialize at the latest schema. The service refuses startup on a
managed database with incompatible declarations or catalog drift. Do not
start a legacy binary with automatic initialization against a managed
database. Prepare and test a separate restore for that rollback.

The automated path handles additive changes and populating hybrid tables.
Existing rows must already meet new field constraints. Changes such as
field removal, type changes and rewriting an existing projection require
a reviewed migration. Allow for full table scans and a two-minute CLI
deadline. No background data rewrite is performed.

Preview the previous index layout with `kimepop-go migrate rollback --dry-run`.
Use `kimepop-go migrate rollback` only after stopping writers and verifying
the matching previous service. It can drop newly created ordinary indexes
if the preceding catalog fingerprint is restored. The baseline, unique
constraints, table changes and unsafe changes require a tested restore
plan. Rollback does not delete business data. Reconcile writes made since
the backup before resuming traffic.

### Database limits

KIMEPOP_DB_OPEN and KIMEPOP_DB_IDLE configure maximum open and idle
connections. KIMEPOP_DB_LIFETIME, KIMEPOP_DB_LOCK_TIMEOUT and
KIMEPOP_DB_STATEMENT_TIMEOUT accept Go durations between 1ms and 168h.
For PostgreSQL, timeouts apply locally inside repository transactions.
SQLite uses one connection with a busy timeout and applies the statement
budget to the whole transaction. An explicit busy_timeout in a SQLite DSN
takes precedence. Avoid connection recycling with in-memory databases.
When enabled, the protected metrics endpoint includes connection counts,
wait counts and cumulative pool wait time.

## Database operations and relationships

In a Go module with workflow rules, `scenarios` holds fictional rule cases with
independent expected outcomes. Run `go test ./internal/modules/... -run TestBusinessScenarios`.
A `schedule` opts into the dedicated deadline worker. Start with
`go run ./cmd/deadlines activate` after database setup. See the master implementation ledger.

An optional module `portal` register is served at `/portal` by the generated application.
For example, set `"portal":{"version":1,"title":"Stock","columns":["name","units"]}`.
Select public scalar columns. The register requires list and find. The application's
normal grants and record checks still apply. Column selection controls presentation,
never API read permissions. Omit this setting on every module to keep the portal off.

Use `"storage":"relational"` for modules with 1–40 public scalar columns.
The native table owns these values. Framework metadata and protected data
remain in the record envelope. Foreign keys, generated target columns,
creation time, enum checks and composite unique indexes are database
constraints. Use `--junction person,team` to declare a link module and set
its storage in the specification. Use document storage for nested types.
A hybrid module keeps the document authoritative.

PostgreSQL supports `partitions` (2–64 hash partitions on the record ID)
and `materializedSummary` (count and latest creation time). Global unique
fields and unique indexes require an unpartitioned table. Treat changes
to an existing native table as reviewed migrations. Test restoration
before adopting a new strategy. The CLI refuses destructive DDL changes.

### Querying a related record

For a forward join, declare both modules with relational storage. The
following commands create a team and members that reference it.

```sh
kimepop-go m team -f 'name:string!,note:string' --module-options '{"storage":"relational"}'
kimepop-go m member -f 'name:string!,team:ref(team)' --module-options '{"storage":"relational","queryPolicy":{"fields":["name","team"]},"relations":{"club":{"module":"team","via":"team","forward":true,"fields":["name"]}}}'
```

Use `GET /api/v1/members?expand=club&sort=name` or
`GET /api/v1/members/{memberId}?expand=club`. Each member receives a
`relations.club` object. Its `items` array contains at most one team ID
and name. The note stays private to the team resource. When the link
is absent, the team is archived or the caller cannot see that row, the
count is zero and the array is empty. The same applies if a `fields`
projection excludes `team`. A caller missing either the team list or find
grant receives 403. OpenAPI lists the choices under `x-kimepop-relations`.

SQLite and PostgreSQL read the visible source page and join its IDs to the
target in the same transaction. Repeated references share one lookup per
expansion. Use only a checked scalar reference visible on the source list.
A forward expansion supports one hop and a fixed projection. It does not
filter the parent page by the related row. Exact text predicates and sorting
on native text and integers use typed columns. PostgreSQL also orders native
decimal amounts directly. SQLite preserves exact decimal text ordering.
More complex search predicates run in the application after access checks.

Run `kimepop-go upgrade --dry-run` on older projects before enabling
forward joins. Regenerate the service and test both allowed and denied
reads. Startup checks the required metadata and reference foreign keys of
each native table. If a key is missing, inspect the matching migration and
database backup before restoring the expected schema. To withdraw a join,
remove the relation declaration and regenerate. Keep the field and table
mapping intact to preserve the stored values.

Declare reverse links on the parent. For example, add this object under
`relations` on a team whose membership records point back through `team`.

```json
{"members":{"module":"membership","via":"team","fields":["name"],"effective":"period","limit":25}}
```

Use `?expand=members&asOf=2026-06-01` on find or list. The optional
`effective` field names an inclusive dateRange. Retain one immutable link
per historical period. The default date is today in UTC. Up to five links
may be expanded. Each returns the authorized count and up to 100 projected
items. Omit `effective` for undated links. The caller must have child list
and find grants. Individual record policies apply before counting.

The default delete policy restricts removal. Explicit `onDelete` choices
include `unlink` for mutable optional scalar links and `cascade` for scalar
links with `authorizeLink` enabled. Both run normal child writes and audits in the parent transaction.
The limits are eight nested levels and 100 dependents per edge. In enterprise
services the normal independent reviewer and archive checks still apply.

A string field with `externalContract` such as `registry.company.v1`
requires a successful read-only resolver for changed nonempty IDs. Implement
the generated module's user-owned `references.go` against the owning service.
Authenticate and scope the check using the supplied principal. The resolver
denies by default. Respect the three-second context and tolerate transaction
retries. External validation observes a point in time. Reconcile later changes
through the service contract.

### Operating managed migrations

1. Run `migrate diff`, `migrate create NAME`, `migrate plan` and
   `migrate rollback-plan` with the target service source. Preserve the
   previous source and checksum. Quiesce writes before conversion or repair.
2. On an existing managed database, set `KIMEPOP_BACKUP_PATH` to a new
   protected file and run `migrate backup`. This uses SQLite VACUUM INTO or
   pg_dump custom format on a local PostgreSQL socket with the default
   schema. For remote servers use the deployment backup system. Protect the
   snapshot as sensitive data and rehearse restoring into an isolated database.
3. To tighten a document field, expand first with an optional scalar and
   a valid default. Apply that revision. Create the next revision with
   required enabled. Set `KIMEPOP_MIGRATION_ACTOR` and optionally
   `KIMEPOP_MIGRATION_BATCH` (1–1000, default 100). Repeat
   `migrate backfill module.field` until zero commits. Existing keys,
   including explicit nulls, are preserved. Resolve invalid values separately.
4. Run `migrate apply` then `migrate verify`. Use `migrate inspect` for
   size, keyed read plans and index suggestions. Use `migrate maintain`
   for statistics and summary refresh. `migrate repair module` rebuilds
   hybrid projections. `migrate repair module.field` clears orphaned
   optional document links explicitly marked unlink, in audited batches.
   These are privileged operator commands for the target database. Restrict
   database access accordingly. Re-run verification before restoring traffic.

For reviewed work on SQLite and PostgreSQL, start with `migrate inspect --preview`. Run `migrate maintain`, `migrate repair MODULE[.FIELD]` or `migrate backfill MODULE.FIELD` with `--preview` and review the JSON results. To confirm, replace the flag with `--approve DIGEST` on the exact same command. Without either flag these remain direct operator commands. Database maintenance describes the comparison, commit and recovery checks.

### Read behavior

Strong reads are the default. Only enable `replicaReads` for modules where
stale data and delayed policy changes are acceptable. Set
`KIMEPOP_DB_READ_REPLICA` to a physical PostgreSQL standby. Both database
roles need permission to read pg_control_system(). The cluster, database,
schema, tenant, service and recovery state are checked. Use
`X-Read-Consistency: eventual` on find, list or lookup without expansion.
Writes, exports and identity operations stay on the primary.

With metrics enabled, read counters include cursor processing time,
repeated reads (five matching operations per module in a transaction)
and slow reads. Configure `KIMEPOP_DB_SLOW_THRESHOLD` as a Go duration
(default 250ms). Repeated reads are a signal for investigation.

For large CSV exports use `X-Export-After: start`, then send the last
`X-Export-Next` value as `X-Export-After` until the response omits it.
Use a stable filter, omit page and sort, and set limit up to 100. ID keyset
pages are independently authorized and audited. Concurrent edits can change
the result between pages. Quiesce writes for a point-in-time export.

## Opt-in HTTP and query features

Set `idempotencySeconds` to 1–2592000 on a non-IAM module to support
`Idempotency-Key` on individual create and update requests. Use a new
unguessable key per operation. A transaction records the scoped digest,
request fingerprint, result ID and public representation digest. A repeat
requires current read and action permissions and an unchanged result.
Conflicts return 409. Run `migrate receipts` for counts, then
`migrate prune-receipts --preview` to [review expired receipts](PLATFORM-RESOURCE-REPLAY.md#review-expired-receipts).
Confirm the selection with `migrate prune-receipts --approve REVIEW_CODE`.
The legacy Go command without flags removes expired receipts immediately.
Keep a longer retention than the longest expected retry interval. A retry
after expiry can write again.

A transactional record action can set its own `replaySeconds` from 1 to
86400 when it changes state or sets values. Use the action's window for
retries. It is independent of the module's create and update setting.
IAM, asynchronous, built-in, consent and delegated actions are ineligible.

Read the ETag from a single record response. Use `If-None-Match` to
revalidate a GET or `If-Match` on an individual update. Set
`requireVersion` to require a precondition on standard record mutations.
Supply a version per bulk item. A failed HTTP precondition gives 412,
a missing required one gives 428 and a stale body version gives 409.
The record tag applies to the full unexpanded record.

Send `application/merge-patch+json` for recursive merges inside mutable
fields. Enable `jsonPatch` for up to 64 JSON Patch operations on top-level
public writable fields. Operations share a transaction. A failing test
operation rolls back the patch. Use `Prefer: respond-stream` to stream a
bounded, authorized CSV page after its audit commits.

Custom collection and query actions may declare `output` as a field map.
Unexpected fields and invalid responses abort the transaction. An `async`
collection action requires a string operationId in its declared output and
returns 202. The application hook owns durable enqueueing and status tracking.

Set `API_ALIASES` to a JSON map such as
`{"/api/v2":{},"/api/legacy":{"deprecated":"2026-01-01","sunset":"2027-01-01"}}`
to mount compatible versions on the same handlers. Use separate deployments
for incompatible contracts. Send `Accept: application/problem+json` for problem
details with JSON Pointer field paths. Normal error envelopes remain available.
See [Error responses](PLATFORM-ERRORS.md) for the Go and Node.js contract and
the matching API Studio check.
Run `kimepop-go api-diff baseline.json` on a previous generated OpenAPI
document. Redirect stdout to a Markdown changelog. A removed or changed
operation, field or constraint requires review and causes a nonzero exit.

### Query policy

Add `queryPolicy` to a module specification. Use public list fields.
The example assumes the named fields are already declared.

```json
{
  "fields":["name","region","price","day"],
  "text":["name"],
  "scope":{"owner":"userId"},
  "saved":{"north":"region[in]=north,northeast"},
  "timeoutMs":3000,
  "minimumGroup":5,
  "summary":true
}
```

The scope binds fields to verified userId, tenantId or purpose claims.
Keep domain authorization in force for every action. The list, lookup and
summary paths also push equality constraints down to SQL. Keep secrets out
of query strings and saved definitions. Use the following query parameters.

| Query | Effect |
| --- | --- |
| `cursor=start&limit=20` | ID order, then resume with the returned nextCursor. Omit page and sort. |
| `day[gte]=2026-01-01&price[lt]=30.00` | Inclusive date and exclusive exact numeric bounds |
| `region[in]=north,south` | Membership. Other operators include eq, notIn, null, contains, endsWith, has for arrays and box for coordinates. |
| `filter={"not":{"field":"region","op":"eq","value":"south"}}` | URL-encode JSON. Combine clauses using all and any arrays up to six levels and 40 nodes. |
| `search=road` or `fuzzy=rod` | All words, ranked by occurrences. Fuzzy matching tolerates one character edit. Refine searches over 5,000 matches. |
| `saved=north&definition=true` | Expand a named search and export the normalized definition in metadata. |
| `fields=name,price&facet=region` | Return the ID and selected fields, with authorized region counts above the disclosure threshold. |

When summary is enabled, GET the collection's `/summary` with
`group=region&measure=price&date=day&bucket=quarter&yearStart=7`.
The route requires the summary, list and find grants. Add filter operators,
`distinct` or `pivot` as needed. Buckets support day, month, quarter and
year. Running and comparative figures use successive visible periods.
Do not mix currencies or units. Use minimumGroup and restrict allowed
dimensions to reduce disclosure risk. Thresholds alone cannot prevent
inference across repeated queries. The internal kp_counts table maintains
physical record counts transactionally. Public summaries always recompute
with caller-specific authorization.

## Enterprise identity and service controls

Keep the existing static Ed25519 trust configuration, or enable
`OIDC_DISCOVERY=true` with one configured HTTPS issuer in JWT_ISSUER
and omit JWT_PUBLIC_KEYS. The discovery adapter requires same-origin
HTTPS endpoints, rejects redirects, and accepts access tokens marked
at+jwt with RS256 (2048–8192 bits and exponent 65537) or EdDSA
(Ed25519). The same issuer, audience, short lifetime, MFA, purpose,
tenant, token ID and service allowlist checks apply. Configure the issuer
to emit the required principal and permission claims. OIDC scope is used
when the permissions list is empty. Unknown keys are refreshed at most
once per 30 seconds. Cached keys expire after five minutes. The core.Provider
adapter exposes client credentials and introspection helpers for approved
outbound integrations. Test provider mappings in an isolated tenant.

### Record and field decisions

Use `accessRules` to constrain the existing authorizer. An explicit deny
wins. At least one matching allow is required whenever rules are present.
A rule can match scalar or list fields against actor claims. Declare extra
trusted actor attributes in the service configuration. The following rule
limits access to assigned records within an effective period.

```json
{"name":"assigned","actions":["find","update"],"effect":"allow","match":{"owner":"userId","branch":"branch"},"claims":{"purpose":"operations"},"from":"2026-01-01T00:00:00Z","until":"2027-01-01T00:00:00Z"}
```

Use independent for a human reviewer who did not create or last edit the
record. Use application.ExplainAccess in tests to evaluate the policy at
a chosen instant. Route permissions are checked separately.

Set `classification` to pii, confidential or restricted on eligible string,
phone or email fields. Require an explicit `writePermission` and optionally
a `readPermission`. The `mask` options are redact and last4. Classified
values stay out of audit snapshots, expanded relations and export fields.
Classification controls disclosure. For encrypted storage use encrypted
fields. An optional KIMEPOP_FIELD_KEYS JSON keyring has Active, Keys
and Search properties. Keys maps IDs to base64-encoded 32-byte wrapping
keys. The managed MySQL and MongoDB adapters accept the environment keyring
for storage. They do not support `exactMatch`, `Query.EncryptedEqual` or
an injected key source. On PostgreSQL and SQLite supply a separate 32-byte
Search key for `exactMatch` on approved encrypted fields.
The repository exposes `Query.EncryptedEqual` to trusted
application code. Equality tokens leak repeated values. Only rewritten
values receive tokens. Keep all earlier wrapping keys and the legacy
KIMEPOP_FIELD_KEY during rotation, including for restoring old backups.
For a secret manager, inject a FieldKeySource with store.WithFieldKeys.

### Request and account policy

KIMEPOP_TRAFFIC_POLICY accepts JSON limits perUser, perService, perTenant
and perEndpoint per minute, maxBody in bytes, concurrency, timeoutMs and
administrative (a map from permission to permitted IP prefixes). Database
budgets are shared across processes. Concurrency is local. Configure trusted
proxy networks before using IP checks.

Use `payloadLimits` to set byte limits by route permission. For example,
`{"maxBody":65536,"payloadLimits":{"ticket:create":8192}}` limits every
module route to 64 KiB and ticket creation to 8 KiB. A scoped limit cannot
increase a module or server limit. Unknown-length bodies on scoped routes
are buffered up to the effective limit before dispatch. Budget for peak
concurrency at the ingress as well as in the process.

KIMEPOP_API_KEYS enables standard-profile machine credentials. Supply a
secret-managed JSON object keyed by credential ID. Entries contain digest
(lowercase SHA-256 hex of a high-entropy token), expires (Unix seconds),
explicit permissions and optionally a signingKey of at least 32 bytes.
Use Authorization with scheme ApiKey and value ID.token. Rotate with
overlapping IDs then remove the retired entry and restart. API keys cannot
access IAM or replace enterprise identity. A signing key requires an
X-Signature-Timestamp in Unix seconds, a fresh X-Signature-Nonce and an
X-Signature with lowercase hex HMAC-SHA256 of timestamp, nonce, method,
request URI and the lowercase hex SHA-256 of the body, separated by LF.
The signature window is five minutes and nonce consumption is durable.

KIMEPOP_ACCOUNT_POLICY enables session-bound access tokens in the standard
IAM profile. This invalidates earlier unbound access tokens. JSON controls
include sessionLimit, idleMinutes, passwordLength and passwordHistory.
Under /auth use GET sessions or login-history and POST end-session
(with sessionId) or logout-all. For optional TOTP enrollment provide a
dedicated stable base64 32-byte mfaKey. POST totp-start with the current
password then totp-confirm with the six-digit code. Protect the returned
secret and one-time recovery codes. Confirmation ends existing sessions.
Subsequent logins need a fresh code or a single unused recovery code.

With the MFA key configured, `GET /auth/security` returns the signed-in
account's authenticator and passkey flags, remaining recovery-code count
and minimum password length. To replace an enrolled authenticator, send
the current `password` and a fresh `code` to `POST /auth/totp-replace`.
This spends any recovery code used and keeps the previous factor active.
Use the same signed session within five minutes to call
`POST /auth/totp-confirm` with a six-digit code from the new authenticator.
Supply `expectedSessions` (the reviewed session IDs) and `expectedCodes`
(the reviewed count of remaining recovery codes) to reject stale reviews.
Successful confirmation ends sessions, clears remembered devices, retires
old recovery codes and issues ten new single-use codes. Password changes
on enrolled accounts require a fresh second factor in `code`.

If the setup key was lost before confirmation, request another setup or
replacement. If confirmation succeeded and the response was lost, sign
in with a new code from the verified authenticator. Replace it to obtain
fresh recovery codes. The service cannot redisplay the original codes.
If no enrolled factor or valid recovery code is available, use your
organization's identity-proofing and account recovery process. Never
disable account policy or delete its encryption key to regain access.

For one discoverable passkey per account, set passkeyOrigin to the exact
HTTPS origin of the client without a trailing slash. The host is also
the relying party ID. Submit currentPassword and any required MFA code to
passkey-enroll. Send the resulting publicKey options to the browser for
registration, then POST its JSON credential to passkey-confirm under
credential. A new registration replaces the previous key. For sign-in,
POST email to passkey-start, then send the assertion under credential
with email and any required MFA code to passkey-login. Challenges last
two minutes and a subsequent start replaces the first. POST passkey-remove
with currentPassword and any required MFA code to revoke the credential
and sessions. Account recovery also removes the passkey.

For account delivery, configure a separate stable base64 32-byte deliveryKey
in the same account policy. Start the generated binary with account-worker
using the same database and key. Set ACCOUNT_DELIVERY_URL to an approved
HTTPS receiver and supply TLS_CERT_FILE, TLS_KEY_FILE and TLS_CA_FILE for
mutual TLS. The receiver must deduplicate eventId, check expires, construct
an approved front-end URL, deliver the message and keep tokens out of logs.
A failed delivery is retried after a minute until expiry. Drain the queue
before rotating its key. Retain secure recovery material for MFA keys.

- POST invite with email requires user:invite and an existing active user
  who must change their password. Login is blocked until activation.
- POST forgot-password with email returns a generic acknowledgement.
  POST verify-email uses the signed-in account.
- POST redeem accepts the one-time token within 30 minutes. Include a
  new password for invitation and recovery. A newer request supersedes
  the earlier link. Recovery revokes existing sessions.
- POST register-device requires currentPassword and, when enrolled, code.
  The response contains deviceId and a one-time display of deviceToken.
  Store it securely and send it on subsequent logins. GET devices lists
  registrations. POST forget-device with deviceId removes one. After the
  first registration the delivery worker sends an unfamiliar-device alert
  for unrecognized logins. Device trust lasts 30 days, ends on credential
  change and never exempts the caller from MFA.

### Inspecting and delegating access

Run these read-only commands inside a project with synthetic values.

```sh
kimepop-go permissions matrix
kimepop-go permissions explain --actor reviewer --module ticket --action find \
  --claims '{"branch":"north","purpose":"operations"}' \
  --record '{"branch":"north","owner":"reviewer"}' --grants ticket:read
```

The matrix compares seed roles with route grants. The simulation uses
the actor as both a synthetic ID and a seed role name. Explicit grants
replace the seed grants. Each projected record query requires both its
action grant and its list grant.

For a module with creator or assigned access, include the record ID and
`createdBy.userId` in `--record`. A list explanation checks one candidate
as a read. Assigned workflows require `workflow:human` and, for a different
reader, the exact record assignment. See the [offline example for both
runtimes](PLATFORM-CAPABILITIES.md#inspect-a-generated-service).
Shared registers allow another user to read a visible record with the
route grant. A write still needs the creator. Declared context and query
rules can further restrict access. Check authored hooks, live assignments,
workflow guards and authentication in integration tests.

For managed local sessions, extend the account policy with explicit
temporary roles. Include only operations approved for delegation.

```json
{"temporaryRoles":{"observer":{"permissions":["ticket:read"]},"reviewer":{"inherits":["observer"],"permissions":["ticket:review"]}},"emergencyRoles":["observer"]}
```

All assignment endpoints use POST under /auth. Use a case reference for
reason. Never include personal information or secrets.

| Operation | Required grant | Input |
| --- | --- | --- |
| delegate | user:delegate and ordinary authority over every permission | userId, role, reason, from and until as RFC 3339 instants |
| approve-grant | user:approveGrant | userId and assignmentId |
| review-access | user:reviewAccess | userId |
| renew-grant | user:renewGrant | userId, assignmentId and reason |
| revoke-grant | user:revokeGrant | userId and assignmentId |
| emergency-access | user:emergencyAccess | allowlisted role and reason |

Set `reviewDays` from 1 through 90 to require periodic reviews of
delegated grants. Omission or zero preserves the original expiry schedule.
The review list includes reviewBy and reviewDue when a deadline falls
before expiry. At the deadline the grant stops working. A reviewer other
than the requester and recipient can renew it with a case reference.
Listing grants does not renew them. Renewal cannot extend expiry or apply
to emergency grants. Base roles and direct permissions are outside this
temporary grant review.

The approver must differ from both requester and recipient. Delegation
ends within 90 days. Emergency access is self-service for 15 minutes and
audited. Refresh the token after approval or activation. Each request
rechecks active grants, expiry and the delegator's ordinary authority.
Changed role permissions invalidate existing assignments. Removing the
account policy disables session revalidation. Rotate the local signing
secret and retire outstanding access tokens before switching modes.

### Audit evidence

Enable `auditTrail` on a module with find for authorized GET requests on
the record's /audit and /audit/export paths. Limit the result with event.
The response contains up to 100 recent events. Both routes require find
and audit permissions. Export adds the auditExport permission. Enable
`auditReads` to record primary find, list and lookup calls. These reads
cannot use a replica. Signed enterprise checkpoints use the generated
service commands audit-sign and audit-check. Supply a base64 Ed25519
seed via KIMEPOP_AUDIT_SIGNING_KEY only to the signer and a separately
trusted base64 public key via KIMEPOP_AUDIT_VERIFY_KEY to the verifier.
Keep checkpoints and their issuance times outside the service database.
Verification tolerates later additions and rejects missing signed events.

### Tenant operations

The enterprise profile binds a database or PostgreSQL schema to a tenant and
service. Use separate database roles and restrict each to its own schema.
Apply migrations with the same search path. Protect the generated service's
maintenance commands with operating system and database access controls.
The supplied operator label is an audit annotation. Authenticate operators
and record command execution independently.

Use tenant-show to inspect the profile and business record count.
Use tenant-config with a JSON document on standard input. For example,

```json
{"tenant":"north","service":"orders","operator":"ops","reason":"CHANGE-48","state":"active","version":1,"displayName":"North","recordLimit":10000,"retentionDays":90,"roles":{"viewer":["order:read"]}}
```

An unconfigured scope stays active. Start with version 1 and increment by
one for each replacement. The identity must match TENANT_ID and JWT_AUDIENCE.
Suspension blocks new business transactions, reads through the replica,
inbox processing and new outbox delivery attempts. Allow in-flight work to
finish. Return to active to resume. Deactivated is terminal. Preserve a
backup before deactivation. Changing state does not delete any records.
A zero recordLimit means unlimited. When roles are configured, the verified tenantRoles claim must
be a list of strings. The service intersects permissions for those roles
with the token grants. No matching role means no permissions. The display
name and retention period are metadata for service code. Retention
metadata alone never causes erasure. Verify the identity provider and data lifecycle
configuration separately. Before reverting to an older binary that lacks
these controls, isolate suspended tenants from requests and workers.


### Record preservation

Use `tenant-config` with the complete desired profile. Optional fields include

```json
{
  "branding":{"primaryColor":"#005577","logoAsset":"northLogo"},
  "minimumRetentionDays":90,
  "holds":[{"module":"order","id":"order123","reference":"CASE-18"}]
}
```

Branding is metadata for consuming clients. Resolve the asset ID through
an approved catalogue. The minimum is separate from advisory retentionDays.
Omitting the minimum keeps the prior value. Explicit zero disables it.
Deletion is blocked for young records and attachments, including through
parent deletion. An absent or malformed creation timestamp blocks removal.
The clock starts at creation. Passing the minimum permits removal under
normal controls. There is no automatic purge.

A hold freezes the identified record, derived copies and attachments.
Keep each existing hold in subsequent configurations or explicitly remove
it and supply its reference in `releaseHolds`. Release requires an operator
different from the one recorded on placement. The local command trusts
the operator name supplied by the maintenance environment. Bind that input
to authenticated personnel in your control plane and restrict database
access. Use opaque record IDs and case codes. The audit contains hold
references and record identifiers. Direct SQL, database backups and
external stores need their own controls. Before rolling back, stop writers
that would ignore the holds and preserve the latest profile and audit.

### Consent and data requests

For an enterprise module, set `privacySubject` to `member` where member
is a required immutable string identifying the verified human subject.
Explicitly authorize the association on creation. In these modules
internal fields are excluded from public record snapshots. Existing
modules keep the established behavior of server-managed output fields.
For sensitive values use classification and approved field grants.
Add the following actions to domain and access policies as appropriate.
All three endpoints use POST relative to the record, require the find
permission and recheck record access for find and the requested action.

| Path | Action | Input |
| --- | --- | --- |
| /privacy/consent | consent | decision of grant or withdraw, notice code and current version starting at zero |
| /privacy/requests | privacyRequest | kind of access, correction or erasure, case reference in reference and field for correction |
| /privacy/decisions | privacyReview | requestId, decision of approve or reject and a separate case reference in reference |

Only the subject can consent or submit. A different human must review.
Set `consentNotice` to `terms-v1` on a custom record action to require
active consent for that notice, tenant, purpose, subject and record
before its hook runs. The service checks nested actions in the same
transaction. Other actions keep their own policies.

Use the returned requestId in `X-Privacy-Request` on the usual GET, PATCH
or DELETE record route. Approvals last 24 hours and bind one record revision.
Access is for the subject. A third authorized human performs correction
or deletion. Send a single ordinary update of the approved field, optionally
with the record version. The reviewer approves the field, not its new
value. Erasure requires prior archival and the ordinary deletion controls.
A failed operation rolls back consumption. Successful fulfillment, audit
and required outbox entries commit together. Avoid bulk, patch documents,
query parameters, eventual reads and idempotency keys on fulfillment.

These workflows do not replace ordinary grants. An independently authorized
operation without the header does not use a privacy approval. Protect
ordinary routes through domain policy. Retained audits, backups and
downstream copies require separate treatment.

### Privacy checks and audit delivery

```sh
kimepop-go privacy inventory
kimepop-go privacy discover survey --input approved-records.json
kimepop-go privacy anonymize survey --subject member --group district --input approved-records.json
kimepop-go privacy register survey --input activities.json
kimepop-go privacy fixtures ticket --count 3
kimepop-go privacy pseudonymize ticket --input approved-records.json
```

Inventory lists declared fields, including nested properties, classification,
mask, field grants and export status. The suspected flag uses name and type
heuristics. It can miss free text and never inspects stored values. Fixtures
contain synthetic sample fields for supported scalar types. They omit
protected values, authored examples, references and custom business data.
Validate fixtures against domain rules before importing them.

Discovery scans authorized local samples for email addresses, phone patterns
and credential markers. It emits declared field names and detector labels.
It can miss sensitive values. The anonymize command emits distinct-subject
counts for one public boolean or enum. Approve the categories in advance.
The default minimum of five can be raised using `--minimum`. Duplicate
subjects count once. Conflicting classifications fail. The output can
still support inference across repeated releases. Review small cohorts,
identifier quality and external information before sharing any result.

The processing register checks coverage of all top-level fields and adds
classifications. Provide an array of activities with non-personal codes.
For example, a survey with only member and district could use

```json
[{"owner":"research","purpose":"planning","basis":"consent","subjects":["members"],"recipients":["analysts"],"retentionDays":90,"fields":["member","district"]}]
```

This declaration documents intended processing. It does not configure
enforcement. All file inputs above are bounded to 8 MiB and 10,000 rows.
The register accepts up to 1,000 activities.

Pseudonymization accepts an authorized JSON array of up to 10,000 records,
8 MiB and 100,000 included fields. The operator must scope the input to
one permitted tenant and purpose. Supply an independent random 32-byte
base64 KIMEPOP_PSEUDONYM_KEY per context. Unknown, internal, input-only and
protected fields are omitted. Remaining values become deterministic,
field-specific HMACs. Equality is visible. Protect these outputs as sensitive
data. The command writes to standard output and never opens the database.

Enable auditDenials in KIMEPOP_TRAFFIC_POLICY to record authenticated
module-route denials. The event carries the principal ID, tenant, action,
module and permission. It excludes request bodies, tokens and URL parameters.
A database failure during denial auditing emits a server error log and
the request remains denied. With the outbox enabled, consumers receive the
event name, identifier, tenant and correlation metadata. Configure the
receiver for the optional correlationId field and deduplicate by eventId.

### Optional policy and delivery adapters

For a route veto, construct core.NewOPAPolicy with modules.All, an HTTPS
OPA data endpoint ending in the policy decision path and a trusted TLS
configuration. Handle construction errors at startup. Pass the resulting
layer to core.Handler after modules.OpenAPI. OPA receives an input object
with userId, tenantId, purpose, principalType when available, module,
action and permission. Only an HTTP 200 response with a boolean true
result permits further processing. This runs once per incoming module
request. Nested actions and individual rows still require local policy.

For a dedicated incoming HTTPS POST path, construct core.NewWebhookHandler
with the scoped database, tenant, service, producer, a dedicated random
key of 32 bytes or more and a transaction callback. Mount it explicitly.
Accept only supported events in the callback. Select the producer and key
in service configuration. Sign timestamp, producer, exact request URI and
raw JSON bytes with HMAC-SHA256, separated by LF. Use X-Webhook-Timestamp
in Unix seconds and X-Webhook-Signature in hex. The receiver requires the
v1 application.Message envelope, a matching tenant, a timestamp within
five minutes and a payload of up to 64 KiB. Use a stable eventId on retry.
The inbox commits once per producer and event. Use an outbox for effects
outside the local transaction. The existing mTLS publisher does not add
these signature headers.

Use audit-evidence on the generated enterprise binary to emit a signed
report to standard output. Supply the same Ed25519 seed configuration
as for audit-sign. Verify using audit-check-evidence with the report on
standard input and the trusted public key used by audit-check. Verification
requires an unchanged audit snapshot, including the scope. The report covers
temporary permission approvals, emergency access, tenant configuration
changes and recorded authorization denials. Findings include missing or
overlapping approval identities and emergency grants. At most 1,000 finding
digests are included. Retain the original audit data for investigation.

### Issue and retire API keys

Use these commands on a trusted operator machine in private storage outside
the source tree. Each command creates a new directory. Keep the registry and
client files in a secret manager. The examples use relative paths.

```sh
kimepop-go api-key issue reporter --permissions ticket:read --ttl 24h --signed --output v1
kimepop-go api-key list --input v1/registry.json
kimepop-go api-key issue reporter2 --permissions ticket:read --ttl 24h --signed --input v1/registry.json --output v2
kimepop-go api-key revoke reporter --input v2/registry.json --output v3
```

Load the contents of registry.json into KIMEPOP_API_KEYS using your deployment
secret provider. Deliver only client.json to the intended caller. With
--signed both sides have a signing key. Deploy the overlapping registry to
all replicas before switching clients. Then deploy the final registry and
check that the retired credential fails on every replica. Registry changes
take effect on restart. Quarantine previous registries to prevent rollback
from reactivating retired keys. The generator never distributes credentials.
The offline tool accepts lifetimes from one minute through 365 days and
explicit resource:action grants. Input files must have owner-only access.

### Move one managed enterprise tenant

Use this logical transfer only between installations of the same project,
tenant, service, driver and migration revision. PostgreSQL schemas may have
different names. Provision an empty destination database or schema with
its own credentials. Review the scope and migration history, take an
independent backup, quiesce writers and stop delivery workers before moving
traffic. The ordinary backup command remains available.

Set TENANT_ID and JWT_AUDIENCE on each side. Supply a fresh random
32-byte base64 KIMEPOP_TRANSFER_KEY through a secret manager. Transfer the
key separately from the archive. Set KIMEPOP_TRANSFER_PATH to a new private
file on export and to that archive on import.

1. With DATABASE_URL pointing at the source, run `kimepop-go migrate verify`
   and `kimepop-go migrate tenant-export`.
2. Copy the protected archive to the destination. Keep owner-only permissions.
   With DATABASE_URL pointing at the **new empty destination**, apply the
   matching migrations with `kimepop-go migrate apply`.
3. Run `kimepop-go migrate tenant-import` and `kimepop-go migrate verify`.
   Compare signed audit checkpoints, record totals and file digests. Verify
   the correct field encryption keys are available before switching traffic.
4. Reconcile pending deliveries and start only one set of writers and workers.
   Retain the frozen source for rollback. After destination writes begin,
   reconcile those writes before resuming the old source.

The transfer covers managed Kimepop tables, including native data, tenant
policy, audits, attachments, receipts and pending delivery. It retains the
destination migration journal and adds a local transfer entry on each side.
It excludes private application tables, role definitions at the database
server, external objects and encryption keys. It does not perform cross-engine
conversion. An authenticated end marker protects against truncation.
The import checks for an empty destination, validates records and commits
business data in one transaction. Each encoded row must fit in 32 MiB.
Allow for locks, the CLI timeout and transaction log capacity. Use a
rehearsed database-native backup for larger installations.

### Enterprise directory synchronization

Set KIMEPOP_SCIM_CLIENT to an allowlisted service subject to activate
the SCIM Users profile. Provisioning uses enterprise bearer verification,
scope-bound storage, the existing mTLS listener and explicit directory:read
or directory:write grants. Isolate the provisioning path at ingress and
limit request rates there. Apply the same configuration to every replica.

The profile implements a subset of [SCIM resources](https://www.rfc-editor.org/rfc/rfc7643)
and the [SCIM protocol](https://www.rfc-editor.org/rfc/rfc7644). It supports
the following requests with application/scim+json.

| Request | Behavior |
| --- | --- |
| POST /scim/v2/Users | Create a core User with externalId, userName and an explicit active boolean |
| GET /scim/v2/Users | List with startIndex, count up to 100 and an optional userName or externalId equality filter |
| GET /scim/v2/Users/{id} | Fetch a projected user and its version |
| PUT /scim/v2/Users/{id} | Replace active status while preserving both identifiers |
| PATCH /scim/v2/Users/{id} | Replace active with one PatchOp operation |
| DELETE /scim/v2/Users/{id} | Disable the account and retain a tombstone |

Supply If-Match for conditional updates. Only the configured client may
manage the directory. Treat the externalId as the exact verified subject
from this service's issuer. Use an opaque username or an ASCII account
name. Identifiers remain reserved after removal. There is no group or
password provisioning. The directory cannot assign application grants.
Test compatibility with your provider before connecting it.

Enabling synchronization immediately requires a local active mapping
for every human request. Provision users through an isolated listener
before routing normal traffic. The verified subject remains userId.
The generated directoryId identifies its local mapping. Disabling a
user denies previously issued tokens on subsequent requests. After
reactivation obtain a new token issued after the reactivation second.
Removing the setting disables these checks. Before rollback, remove
traffic and enforce equivalent revocations at the issuer.

### Private HTTP revalidation

Set KIMEPOP_PRIVATE_CACHE=true on enterprise replicas to permit private
revalidation of eligible list, lookup and find responses. The client must
revalidate each time. Entity tags include the tenant, audience, module,
actor, effective grant set and response. The same scope guards If-Match
on writes. Clients must refetch tags after changing modes. IAM, audited
reads and privacy modules remain outside this optimization. Keep upstream
caches from storing authenticated data across users.

### Provision PostgreSQL tenants

For a new enterprise installation with managed migrations on PostgreSQL
15 or later, use `kimepop-go migrate tenant-provision` to create an isolated
schema in a shared database. Set TENANT_ID, JWT_AUDIENCE, DATABASE_URL,
KIMEPOP_TENANT_SCHEMA and KIMEPOP_TENANT_ROLE. Run with the migration
owner. Supply a new lowercase schema identifier and a pre-created,
dedicated runtime role with no memberships or administrative privileges.
The operation creates the schema, applies the tracked revisions, installs
row policies and grants the runtime role access in one transaction.
Provisioning never adopts an existing schema.

Use the runtime role and an explicit search path containing only that schema
for normal traffic. Keep owner credentials separate for tenant-config,
migrations, transfers and recovery. The runtime can append audits. It cannot
modify the tenant profile or migration history with the issued privileges.
New objects added by later managed migrations get the same protection.
Keep the generated kp_tenant_access policy on kp_scope intact.
Review role memberships, default privileges and policy drift independently.
Never grant runtime accounts table ownership or BYPASSRLS.

Each schema has its own tables. The policy on kp_scope binds its rows
to the original tenant and service. Business tables require access to
that binding and generated views run with caller permissions. Check
[PostgreSQL row security](https://www.postgresql.org/docs/17/ddl-rowsecurity.html)
and [view permissions](https://www.postgresql.org/docs/17/sql-createview.html)
for deployment restrictions. If provisioning fails, resolve the cause and
check for a committed schema before retrying. Keep a populated schema
offline for recovery. Never drop it as an automatic rollback.

### Keep audit artifacts in locked storage

The archive command supports private signed audit files and encrypted
tenant exports that contain the audit rows. Retain the independent signing
or transfer key for the whole retention period. Use a bucket with versioning
and S3 Object Lock, an approved KMS key and a dedicated object name.
Review the retention deadline before uploading. Compliance retention can
prevent object removal for the entire period.

Provide the following through a trusted operator environment.

| Variable | Value |
| --- | --- |
| KIMEPOP_ARCHIVE_ORIGIN | Approved HTTPS origin, without a trailing slash |
| KIMEPOP_ARCHIVE_PUT | Short-lived presigned object upload URL |
| KIMEPOP_ARCHIVE_HEAD | Presigned metadata URL for that same object |
| KIMEPOP_ARCHIVE_KMS_KEY | Full KMS key ARN |
| KIMEPOP_ARCHIVE_UNTIL | Future UTC retention deadline in RFC 3339, whole seconds |

The signer must cover the headers sent by the CLI. These include
If-None-Match with a wildcard, SHA256 checksum algorithm and base64
digest, COMPLIANCE mode, retention deadline, aws:kms and the key ARN
on [PUT](https://docs.aws.amazon.com/AmazonS3/latest/API/API_PutObject.html).
Enable checksum mode for [HEAD](https://docs.aws.amazon.com/AmazonS3/latest/API/API_HeadObject.html).
Keep presigned URLs out of arguments, logs and source files.

Run `kimepop-go archive put FILE SHA256` with a private regular file and
its independently recorded lowercase hex digest. The single-object limit
is 5 GiB. The command checks the returned version, digest, length, encryption
key, lock mode and deadline. Keep the JSON receipt in independent custody.
If the upload outcome is uncertain, use `kimepop-go archive verify FILE SHA256`
with a fresh metadata URL. Compare its version with the recorded receipt.
Verification never uploads. Test your signer, storage service, IAM policies
and retrieval in an isolated environment before relying on this control.

### Federate enterprise service accounts

For a workload-only API, set KIMEPOP_WORKLOAD_ISSUERS to a JSON array
of up to eight trusted providers. Set JWT_ISSUER to the first issuer,
JWT_AUDIENCE to the local service, SERVICE_SUBJECTS to the space-separated
local service identities, and TENANT_ID and SERVICE_PURPOSE as usual.
Omit JWT_PUBLIC_KEYS and OIDC_DISCOVERY. Use unique subjects within
each issuer, distinct local identities across issuers and dedicated
resource audiences per tenant and purpose. An example follows.

```json
[
  {
    "kind": "keycloak",
    "issuer": "https://login.example.org/realms/production",
    "audience": "inventory",
    "bindings": [{
      "subject": "external-service-subject",
      "client": "warehouse-robot",
      "service": "stock-reader",
      "roles": {"viewer": "stock:read"}
    }]
  }
]
```

Discovery uses HTTPS and same-origin keys. Configure RS256 access tokens
with a JWT header type, a key ID and a lifetime of at most 15 minutes.
Both sub and azp must match the binding. Only explicit role translations
grant permissions. Unmapped claims cannot populate actor attributes.
The configured issuer, external audience and binding establish scope.
Any nonempty tenantId and purpose claims must also agree with local scope.

- Keycloak requires the Bearer payload type and jti. Map only
  [client roles](https://www.keycloak.org/docs/latest/server_admin/index.html)
  for the configured external audience in resource_access.
- For kind entra, supply the complete tenant-specific HTTPS issuer ending
  in a lowercase directory UUID and /v2.0. Require
  [Entra application tokens](https://learn.microsoft.com/en-us/entra/identity-platform/access-token-claims-reference)
  with ver 2.0, matching tid, idtyp app, roles and uti. Enable the optional
  application identity claim and configure the token lifetime before use.
  Delegated scopes are rejected.

For revoke, use the SHA-256 digest in lowercase hexadecimal of the exact
issuer, one zero byte and the original token identifier. Local identities
never merge across providers. Test the actual issuer and client in an
isolated tenant before rollout. This mode does not enable browser sign-in.

### Synchronize an enterprise directory

Set KIMEPOP_SCIM_CLIENT to the approved service principal and configure
the service issuer to emit the directory UUID as the human subject. Run
the generated service with the directory-sync argument and supply a fresh
service access token on standard input. It requires both directory:sync
and directory:write. The command checks token validity and revocation
before and after fetching the snapshot.

| Setting | Meaning |
| --- | --- |
| KIMEPOP_LDAP_MODE | ldap or ad |
| KIMEPOP_LDAP_ADDRESS | DNS name and TLS port, for example directory.example.org:636 |
| KIMEPOP_LDAP_BASE | Dedicated subtree containing all managed users |
| KIMEPOP_LDAP_BIND_DN | Read-only service identity |
| KIMEPOP_LDAP_PASSWORD | Injected bind credential |

Trust the server through TLS_CA_FILE. The ldap profile expects
inetOrgPerson entries with entryUUID, uid and an explicit accountStatus
of active or disabled. The ad profile reads person users, converts
objectGUID to a canonical UUID and reads sAMAccountName and the
[account disable flag](https://learn.microsoft.com/en-us/troubleshoot/windows-server/active-directory/useraccountcontrol-manipulate-account-properties).
Authentication and other account policies stay with the issuer.

Use an authoritative subtree of 1 to 1,000 users. Empty snapshots,
search failures, referrals, duplicate identifiers, username changes and
conflicting source ownership abort synchronization. An account missing
from a successful snapshot is disabled. An incomplete view caused by
reduced read privileges can therefore disable valid users. Verify subtree
visibility before scheduling the command. Run one scheduler per source.
Keep address and base DN stable. A different address or base DN identifies
a different source. Changes, audit and outbox commit together. Local SCIM
writes cannot take over synchronized accounts. Restore directory access by
resynchronizing a corrected source and obtaining fresh tokens.

### Unwrap a field keyring at startup

An enterprise API can load the encrypted keyring with
[Vault Transit](https://developer.hashicorp.com/vault/api-docs/secret/transit).
Use a derived key on the transit mount. Encrypt the UTF-8 field keyring
JSON with a context equal to the standard base64 encoding of the compact
Go JSON encoding of the array ["kp-field-keys-v1",tenant,service].
Here tenant and service are TENANT_ID and JWT_AUDIENCE.

Supply the HTTPS origin without a trailing slash in KIMEPOP_VAULT_ADDR,
the key name in KIMEPOP_VAULT_KEY, the protected value in
KIMEPOP_VAULT_CIPHERTEXT and a short-lived decrypt-only token in
KIMEPOP_VAULT_TOKEN. Omit KIMEPOP_FIELD_KEYS. The service uses its TLS
credentials, rejects redirects and refuses startup on failure. The unwrapped
field keyring is in process memory. Rotate by updating the ciphertext and
restarting replicas with overlapping keyrings. Retain keys for backups.

### Report security events centrally

The generated enterprise security-report command posts the same signed
snapshot as audit-evidence over mutual TLS to KIMEPOP_SECURITY_URL.
Use a dedicated reporting process with KIMEPOP_AUDIT_SIGNING_KEY.
Schedule it and alert on nonzero exits. A repeated identical packet
has the same SHA-256 Idempotency-Key. The receiver must authenticate the
service, verify the Ed25519 signature over the report bytes with the
registered public key, check scope, deduplicate packets and monitor
freshness. Counts are cumulative. Never add successive snapshots together.
Keep the underlying audit log for investigations. The report contains
counts and fingerprints, with no raw actor or grant values.

Local IAM audits flag role and user operations as administrative.
permissionFields lists the changed grant fields, with previous and current
public snapshots in the protected audit store. Protect that store separately
from the aggregate reporting endpoint.

### Connect browser sign-in through a backend

Generated services include an opt-in adapter for a confidential browser
backend. Register distinct browser and API audiences. Use core.Discover
with the API audience. The issuer must supply an HTTPS authorization
endpoint, token endpoint, JWKS and end session endpoint on the same origin.
Configure the issuer to return iss in the authorization response and a
matching sid and subject in the ID token and the short-lived API access
token. The API token must satisfy the existing enterprise access policy.

1. Call Provider.BeginSignIn with the confidential OAuthClient, a fixed
   registered HTTPS callback URL, a scope containing openid and an optional
   SAML broker alias. Redirect the browser to the returned URL. Bind the
   single-use flow to a private server session with a secure, HttpOnly,
   SameSite cookie. Keep the object on one instance for up to five minutes.
2. Pass the callback query from that same session to SignInFlow.Complete.
   The adapter validates state and issuer, exchanges the authorization code
   with S256 PKCE, checks the signed ID token, nonce, session and access
   token, and returns a server-side BrowserSession. Never log this object
   or return tokens to the browser. Regenerate the local session identifier.
   Keep all existing authorization checks on API requests.
3. For SAML, configure a [Keycloak identity broker](https://www.keycloak.org/docs/latest/server_admin/index.html)
   to validate the external SAML assertion and set protected ID token
   claims identity_provider to the configured alias and
   identity_provider_protocol to saml. The adapter sends kc_idp_hint and
   checks both signed claims. Ensure end users cannot edit these attributes.
   No XML assertions are accepted by the resource service.
4. Require a CSRF-protected POST for logout. Remove the browser session
   and call BrowserSession.SignOut with the scoped repository and a fixed
   registered same-origin landing page. Redirect to the returned issuer
   URL. Keep local and issuer logout failures visible to operators.
5. Route the issuer's authenticated logout notification to
   Provider.AcceptLogout, passing the scoped repository, fixed browser
   client ID and logout_token form value. Require signed logout+jwt
   tokens with exp and sid. Each relying service needs its own notification.
   The issuer must end the session and stop minting access tokens for its sid.
   The API checks the issuer and session revocation in addition to token ID.
   Never reuse a session identifier.

See [OpenID Connect validation](https://openid.net/specs/openid-connect-core-1_0.html),
[RP-initiated logout](https://openid.net/specs/openid-connect-rpinitiated-1_0.html)
and [back-channel logout](https://openid.net/specs/openid-connect-backchannel-1_0.html).
Actual client registration, callback routing, browser session security,
broker trust, and the upstream logout chain need deployment-specific tests.

### Release categorical rows

Use the following command on an approved local extract.

```sh
kimepop-go privacy release survey --input rows.json --subject member --group district,active --minimum 10
```

Only one to four public, unclassified boolean or enum columns can survive.
The command discards identifiers and other attributes. Each distinct subject
contributes one row. Conflicting values for one subject fail the release.
Suppress joint categories below the threshold (default and minimum 5).
Rows are ordered by category. This k-anonymity control cannot prevent
all inference or linkage with other releases. Review categories and
previous extracts before distribution.

### Schedule timed archiving

Configure KIMEPOP_RETENTION_ARCHIVE in a dedicated enterprise worker.
For example, use the following policy.

```json
{"module":"order","service":"keeper","days":90}
```

Schedule the generated service with the retention-archive argument.
Supply a current access token for the configured service on standard input.
The subject needs exact retention:archive and the module's find and archive
grants. Local record policies, versions, legal holds, references, audit and
outbox apply. The command archives up to 100 eligible records atomically
per run. Records with unknown dates, future changes or insufficient time
since the last update are ineligible. A failed batch rolls back. Monitor the
exit status, reconcile failed batches and run again to clear a backlog.
Use independent review for permanent removal. The advisory retentionDays
setting alone never schedules a worker. This command runs outside the HTTP
middleware chain. Put mandatory record policy in the application layer.

## Specification and CLI preview

Run these commands from a trusted checkout. init accepts an existing
directory, preserves existing guides and refuses conflicting project files.
Review an existing .gitignore for secret exclusions. The default database
is PostgreSQL. The prior new and create-project commands remain available.

```sh
kimepop-go init inventory --dry-run
kimepop-go init inventory
kimepop-go m order --fields 'title:string!'
kimepop-go spec-schema > module-schema.json
kimepop-go validate --json
kimepop-go fmt --dry-run
kimepop-go plan
kimepop-go diff
kimepop-go g
kimepop-go lint
```

Associate module-schema.json with *.spec.json or *.spec.yaml in your
editor for property suggestions. Run validate to check semantic rules.
The schema describes the declaration vocabulary. It cannot check
cross-module references, lifecycle policies or entitlement decisions.

### Share declarations

Use exactly one .spec.json, .spec.yaml or .spec.yml file in each module
directory. Replace the generated JSON file if moving to YAML. JSON remains
the default for new modules. YAML accepts one document with JSON-compatible
scalar types and string keys. Quote dates and identifiers. Explicit tags,
anchors, merge keys and aliases are rejected.

For example, place shared declarations in specs/common.yaml under the
project root.

```yaml
description: Business record
fields:
  owner: string!
  title: string!
```

A module can import the file, extend its field map and replace the
description explicitly.

```yaml
specVersion: 1
imports: [common.yaml]
overrides: [description]
name: order
description: Order record
display: [title]
fields:
  total: decimal(12,2)
```

Imports use plain filenames inside specs. Remote sources and symlinks are
rejected. Definitions can include validators, access rules, transitions
and actions. Fragments must agree on ownership of declarations. Override
individual fields, validators, customActions, permissions and relations
with a dotted path such as fields.title. Replace other properties in full.
Select display explicitly for composed declarations, whose merged field
maps are sorted. Existing unversioned specifications remain supported.

| Command | Effect |
| --- | --- |
| spec-migrate | Add specVersion 1 to unversioned module files |
| fmt | Reformat source files without flattening imports |
| spec-diff MODULE BASELINE | Compare against a prior declaration and flag changes needing review |
| api-diff BASELINE.json | Check the generated API against a published baseline |
| validate --json | Resolve declarations and return machine-readable failures |
| lint | Run the existing doctor checks |
| inspect, routes, graph | Emit project capabilities, routes or module references as JSON |
| permissions | Print the permission matrix |
| plan, diff | Preview generated paths, with content hashes for diff |
| fixtures MODULE --count N | Write synthetic sample records |
| version | Print generator and Go build details |
| completion bash, zsh or fish | Write a shell completion script for top-level commands |

Use --dry-run before fmt or spec-migrate. Back up sources first. Each
changed file is replaced independently. spec-diff resolves imports against
the current project. Preserve standalone baselines for historical
comparisons. A compatible result for an optional field addition still
requires a migration review, API checks and consumer tests.

### Run generated services locally

The following operations execute project code. Inspect the checkout,
toolchain, environment, database connections and test configuration first.
The commands support --dry-run. The generator never invokes a paid runner.

| Command | Effect |
| --- | --- |
| test | Run Go tests without cached results |
| verify | Run doctor, verify module checksums, vet, race tests and compilation |
| benchmark | Run Go benchmarks with allocation statistics |
| serve | Run the project with the existing environment and authentication |
| seed | Run seed-iam in a standard IAM project, reading the password from stdin |
| build | Write a trimmed executable under bin |
| package | Build a ZIP under bin with the executable and SHA256SUMS |
| docs | Refresh API Markdown, OpenAPI and the generated guide |
| backup | Run the managed migration backup command |
| restore NEW_SQLITE_FILE TRUSTED_SHA256 | Verify and publish a managed SQLite snapshot under a new name |

Builds and packages replace same-named regular files in bin. Go embedding
can include application assets. Review the content of all embedded files
before distribution. The local verify command is separate from the
generator's full compatibility and release checks.

For restore, set KIMEPOP_BACKUP_PATH to a protected SQLite snapshot.
Obtain its SHA-256 through a separate trusted channel. Use a private
destination directory with hard-link support. The restore stages the file,
checks the digest and verifies migration history and data before publishing
it. It does not switch the running service. Use the PostgreSQL recovery
procedure for a PostgreSQL database.

### Local development and automation

Use `new --interactive` for project name, SQL driver and enterprise mode.
Use `m --interactive` for module name, fields and statuses. Other command
forms stay non-interactive. A successful invocation exits with 0 and errors
exit with 1. Optional defaults in kimepop.json apply to new modules only.

```json
{"conventions":{"domain":"orders","statuses":["draft","ready"],"files":true}}
```

Explicit flags take precedence, including `--files=false`. Publication
uses its own lifecycle. Use `graph --dot` for Graphviz output. The default
remains JSON. `upgrade --report` prints JSON listing the version, planned
changes and locally changed authored files. Always review these files.

Prefix supported local commands with `--offline`. The CLI disables Go
proxy lookups, direct VCS access, toolchain downloads and remote checksum
lookups for the invocation. Preload the reviewed toolchain and dependency
cache first. Use only trusted source. Offline mode cannot isolate an
arbitrary build environment.

Run `serve` to build and start a service. Set APP_ENV=development for
`dev`, which binds to loopback and rebuilds on Go or JSON source changes.
A failed compilation keeps the prior process running. A startup failure
after a successful compilation stops the command. Regenerate after
editing specs. Interrupt the CLI to stop its child.

```sh
kimepop-go workflow show ticket
kimepop-go workflow set ticket edges.json --dry-run
kimepop-go workflow set ticket edges.json
kimepop-go workflow check ticket draft review
kimepop-go generate
```

An edges file such as `{"draft":["review"],"review":["approved"]}`
replaces the transition graph in a standalone JSON module. Omitted
states become terminal. Check tests the graph only. Authorization and
business rules still apply on each live request. Edit composed workflows
and YAML in their original sources.

Choose a regular JSON file up to 1 MiB. Preview shows the old and new
graphs. Each command reads the current project, so repeat the preview if
someone has edited the service. A changed graph writes the original spec
to the printed private folder under `.kimepop/.gui-backups` before replacing
the source. An unchanged graph leaves the spec and backup count untouched.
To recover, compare the backup with the current spec, retain later edits,
restore the intended graph and regenerate. If a save was interrupted,
check that no workflow writer is running and inspect the latest backup
before clearing a stale `.workflow.lock` inside that folder.

### Signed local extensions

Keep publisher private keys outside projects and build jobs. Configure
KIMEPOP_EXTENSION_KEYS independently as a JSON map of trusted key IDs to
standard base64 Ed25519 public keys. A manifest example follows.

```json
{
  "name":"postal","version":"v1.0.0","description":"Postal fields",
  "minimum":"v0.4.0","maximum":"v1.0.0",
  "types":{"postcode":{"type":"string","required":true,"validator":"district"}},
  "fragment":{"validators":{"district":{"pattern":"^[0-9]{5}$","code":"POSTCODE","messages":{"en":"Check postal code"}}}},
  "commands":{"list":"{{.Project}} {{range .Modules}}{{.}} {{end}}"},
  "tests":[{"command":"list","project":"demo","modules":["area"],"expected":"demo area "}]
}
```

Sign the exact manifest bytes with a domain prefix. For example, in a
trusted offline publisher program with a protected Ed25519 signing key,
the following Go snippet creates the JSON bundle.

```go
signature := ed25519.Sign(key, append([]byte("kimepop-extension-v1\x00"), raw...))
bundle, err := json.Marshal(map[string]any{
    "key": publisherID, "manifest": raw, "signature": signature,
})
```

Discover signed packages in a local directory from any working directory.

```sh
kimepop-go extension search ./bundles
kimepop-go extension search ./bundles postal
```

Search verifies every JSON bundle with `KIMEPOP_EXTENSION_KEYS` and checks
generator compatibility and command examples before printing any results.
The optional term matches name, publisher key ID, version or description
without regard to case. Results are a JSON array with those four values and
the filename, grouped by name with newer versions first. An empty array
means no matches. A failed signature, ambiguous publisher or duplicate
semantic version stops the search. Use a dedicated directory of at most
1,024 entries and 64 MiB of JSON bundles. Symlinked bundles are refused.
Search leaves the project and lock untouched. Dependency pins are checked
at installation. Verify the preview from the project before applying.

```sh
kimepop-go add postal.json --dry-run
kimepop-go add postal.json
kimepop-go extension test
kimepop-go extension docs
kimepop-go extension run postal list
```

The minimum version is inclusive and the maximum exclusive. Pin exact
dependencies in `requires`, for example `{"base":"v1.0.0"}`. Install them
first. Commit .kimepop/extensions.lock.json. The CLI verifies signatures,
pins and examples on load. An extension command produces bounded text
from the project and module names. It cannot launch a shell. The example
provides `"imports":["extension:postal"]` and a field declaration
`"zip":"extension:postal/postcode"`. Custom types specialize built-in
fields. Normal validator and module checks apply at generation.

The optional `providers` object maps any of storage, authentication,
authorization, notification, payment and publisher to local adapter
directory names. With `{"payment":"bank"}`, write NewPayment in
internal/adapters/bank returning the Payment interface defined under
internal/application/ports. Run generate, select the factory by extension
name in internal/integrations at the composition root and inject it into
the use case. Verify all implementations with `kimepop-go verify`.
The bundle registers factories only. Review Go adapter source separately.
No identity policy is replaced and no remote provider is contacted by
installing a bundle. Use stable outbox IDs and provider receipts for
external deliveries. Remove references before `remove postal`. Regenerate
and verify after removal. For rollback restore the reviewed lock, trusted
keys and corresponding adapter revision together.

### MySQL and MongoDB recovery

For a standard versioned Go document service, follow the [companion backup and restore procedure](GO-DOCUMENT-BACKUP.md). Use an isolated recovery target. Keep the original service stopped during capture and verify the restored application before any cutover.

### Local PostgreSQL restore

Use this profile for a trusted custom-format dump from the managed
backup command. Supply the path in KIMEPOP_BACKUP_PATH and obtain its
SHA-256 through an independent trusted channel. Set DATABASE_URL to a
local maintenance database on the target cluster over a private Unix
socket. Use a dedicated recovery role with database creation privileges
and matching pg_dump and pg_restore clients on PATH. Keep the recovery
cluster isolated. An archive can contain executable database objects.

```sh
kimepop-go restore recovery_copy "$TRUSTED_SHA256" --dry-run
kimepop-go restore recovery_copy "$TRUSTED_SHA256"
```

The CLI checks the staged bytes before invoking pg_restore in a newly
created database. It omits original ownership, privileges, publications,
subscriptions and tablespaces. It revokes public database access, verifies
the managed migrations and publishes by renaming the staging database.
A pre-existing destination is never overwritten. Review database roles,
grants, row security, certificates and external subscription state before
switching any traffic. Reconcile later writes separately. On interruption,
check for abandoned kp_restore_ databases using the recovery account.
Use your approved infrastructure workflow for remote clusters.

### Explicitly approved release workflows

`deploy ARTIFACT APPROVAL.json` and `rollback ARTIFACT APPROVAL.json` are
separate, signed actions. No runner is installed or selected automatically.
A trusted operator supplies KIMEPOP_RELEASE_RUNNER as an absolute executable
path and KIMEPOP_RELEASE_KEY as a standard base64 Ed25519 public key outside
the project. Use the normal development, testing and main promotion stages.
Retain review and deployment authorization on owned infrastructure.

The approval envelope contains base64 strings named approval and signature.
Sign the exact approval JSON bytes prefixed by the bytes of
`kimepop-release-v1` and a single NUL. The signed object contains id,
project, environment, action, commit, artifact, runner and expires. Use
distinct review IDs, exact action names, lowercase full Git commit hashes,
lowercase SHA-256 artifact and runner digests, and RFC3339 expiration.
The signing operator must independently establish the artifact's provenance.

With --dry-run, verification ends before invocation. Otherwise the CLI
copies the reviewed executable and artifact into a private directory and
runs the verified executable there. The six arguments are action, project,
environment, approval ID, commit and artifact digest. The artifact arrives
on standard input. The runner receives no inherited credentials. Use an
owned local deployment agent for identity, durable single-use enforcement,
locking, rollout, smoke checks and rollback evidence. A zero exit status
only records that the runner succeeded. Reconcile uncertain outcomes by
approval ID before retrying. Local tests use a disposable file sink.

### Go SDK and typed contracts

Run `sdk` after generation to produce sdk/client_gen.go. Supply Client.HTTP
with service-owned timeouts and transport credentials. Use HTTPS, or HTTP
on a loopback IP for testing. Set BaseURL to an origin. Call by operation
ID or use the generated Call methods for compatible names. Pass Path,
Header, Query and Body in Request and close every returned response body.
Redirects are returned to the caller. Workspace generation includes the
SDK in each Go service. Publish only the reviewed public subset to external
consumers. Treat the service's private contract as confidential.

```sh
kimepop-go contract generate api.json ./ticketcontract
kimepop-go contract generate events.json ./eventcontract
kimepop-go contract merge orders.json rates.json > combined.json
kimepop-go contract diff approved.json candidate.json
```

Generation uses a new directory. Run its tests inside a Go module.
Review generated fixtures before committing them. Contract inputs and
examples must use synthetic values. This separate typed profile accepts
JSON OpenAPI 3.0 and 3.1 operations with a single success status, optional
JSON request and response content, JSON errors by status and unique
Go-compatible operation IDs. Parameter validators use path values from
the matched Go router, query parameters and headers. Authentication
metadata supports one bearer, mutual TLS or header API key scheme.
An operation's permission and scheme constants are inputs to reviewed
middleware. Generated interfaces and mocks grant no access. Enforce
authorization before decoding, limit body size and validate the response
before sending it. An absent body is represented by an empty object.

The supported schema vocabulary comprises explicit object, array, string,
integer, number and boolean types, named properties, required fields,
array items and length bounds, string lengths, Go regular expressions,
string enums, inclusive numeric bounds, description, title and example.
Use Go-compatible property names. Objects are closed in this profile.
Specify additionalProperties false for the same behavior in other tools.
Integers must fit int64 and numbers must fit float64. The validator
compares decimal bounds exactly before conversion. Use string fields with
explicit units for monetary amounts. Reject unsupported schema keywords
during compilation. Do not use this profile for polymorphism, recursion,
nullable values, arbitrary dictionaries or schema dialect extensions.

AsyncAPI 2.x uses channels with publish or subscribe operations containing
a single message payload. It produces event types, validators and producer
and consumer interfaces. The service owner supplies delivery adapters.
References can point to local JSON documents and object keys below the
input directory. Remote paths, recursive references and reference siblings
are rejected. Diff conservatively flags changes to existing operations or
channels, including examples and documentation. Merge accepts disjoint
OpenAPI paths with matching global security, servers and compatible
components. The original workspace routing importer remains available
for documents outside the typed profile.

## Test generated services locally

Run these commands in a generated service after regenerating its modules.
Review the preview and keep authored tests in separate files.

```sh
kimepop-go testkit --dry-run
kimepop-go testkit
KIMEPOP_TEST_REPORT="$(mktemp)" sh testing/self-hosted.sh
```

The self-hosted script needs the CLI, Go with race detection, a C compiler
and Python 3. Set KIMEPOP_TEST_REPORT to a fresh private path outside the
project to retain the Go JSON event stream. Test output can contain service
data. Run in an isolated environment with synthetic inputs. The script runs
doctor, dependency verification, vet, race tests, a permission mutation
through a temporary Go overlay and compilation. Update the kit when modules
change. It checks previous output digests and reports obsolete files for
manual review. Review both container dependency files as project-owned
files after initial generation.

Tests exercise declared permissions, field presentation and transition pairs,
tag properties, strict JSON fuzz seeds, tenant separation and concurrency
during idempotent HTTP replays. The last two use independent fixtures.
Add end-to-end domain tests for each real permission and workflow.
For deterministic record writes, use a copy of the application service
returned by `WithRecordSources(clock, id)` in a test. Identity and credential
randomness remain independent.

```sh
go test -run '^$' -fuzz '^FuzzStrictJSON$' -fuzztime=30s ./internal/application
(cd testing/containers && export GOWORK=off && go mod verify && go test -race -count=1 ./...)
```

The isolated container module tests a PostgreSQL dump and restore with a
synthetic marker. It requires a disposable local Docker engine. Check project
migrations and backups separately. The generated Postman and Bruno request
collections require your own variables, test bodies and authentication.
Use an isolated loopback instance for `PROFILE=load k6 run testing/k6.js`.
Profiles load, stress and soak check readiness for 30 seconds, one minute
and 30 minutes respectively. SOAK_DURATION overrides the last duration.
KIMEPOP_P95 sets the maximum 95th-percentile latency in milliseconds
(default 500). Customize business traffic and thresholds before using the
results for capacity planning.

## Build and verify a signed service

Work from a clean reviewed Git checkout. Prefetch verified Go dependencies
and isolate the builder. Tests execute service code with the builder's
filesystem privileges. Use a protected build identity. Supply the base64
Ed25519 signing seed (32 bytes before encoding) as KIMEPOP_RELEASE_SIGNING_SEED
only to the build process. Supply the matching base64 public key as
KIMEPOP_RELEASE_KEY independently. Never commit a seed or pass it on a command
line. Separate artifact signing and deployment approval by using distinct
trusted public keys in the respective operator environments.

```sh
kimepop-go release build v1.2.3 ../artifacts-1.2.3 --dry-run
kimepop-go release build v1.2.3 ../artifacts-1.2.3
unset KIMEPOP_RELEASE_SIGNING_SEED
kimepop-go release verify ../artifacts-1.2.3
kimepop-go release preflight ../artifacts-1.2.3
kimepop-go release smoke ../artifacts-1.2.3 https://service.example.org
kimepop-go release post-deploy ../artifacts-1.2.3 https://service.example.org
```

Use a new output directory outside the service. The preview checks the
tracked source. The build verifies dependencies, runs vet and race tests,
then compares trimmed binaries from two copies of the same committed
source. The signed manifest links the revision, source inventory, API binary
and CycloneDX inventory of linked Go modules. Supplement this with platform,
native library and container scans. Verification needs the matching checkout
and original trust configuration. Keep the prior checkout, manifest,
artifacts and database recovery evidence together.

Preflight checks the configured driver, enterprise scope and migration
history using the current service configuration. Test credentials, database
permissions, TLS and actual routing independently. Enterprise probes require
KIMEPOP_PROBE_CERT, KIMEPOP_PROBE_KEY and KIMEPOP_PROBE_CA file paths for
mutual TLS. Standard projects also accept HTTP on loopback for local tests.
Probes check success and the release revision on both /health and /ready.
Enterprise probes also open a new TLS 1.3 connection without a client
certificate. Only an explicit certificate_required TLS alert passes this
negative check. A proxy returning HTTP 403 or dropping the connection
cannot establish that certificate enforcement occurred at the TLS boundary.
Compare the running binary digest independently. After an approved rollback,
run `release post-rollback DIR ORIGIN` from the prior checkout against the
prior signed artifacts. None of the verification commands deploys a service
or grants deployment approval.

## Business processes in generated services

New and upgraded services include `internal/process`. It is a Go library
with no database, broker or HTTP dependency. Import it from application
code or an authored action hook. You choose which operations to expose,
their permissions, record scope and business validation. Generating or
editing a definition never grants access or installs a route.

### Design and simulate a workflow

Open a saved Go service and choose **Workflows → Workflow files** to [check a plan, simulate routing or convert BPMN files](GUI-WORKFLOW-FILES.md). The console runs the local CLI for the selected files. The downloaded editor also works offline.

Run inside a generated project. The optional offline editor creates new
plans with sequential stages and parallel review groups. Download before
closing. No data goes to a server. Review the file and add conditional
routes as needed.

```sh
kimepop-go workflow design editor.html
kimepop-go workflow validate approval.json
kimepop-go workflow simulate approval.json facts.json
kimepop-go workflow export-bpmn approval.json > approval.bpmn
kimepop-go workflow import-bpmn approval.bpmn > imported.json
```

For example, save this plan as approval.json and use an empty JSON object
for facts.json.

```json
{"name":"approval","version":1,"stages":[
  {"id":"review","groups":[{"id":"finance","permission":"order:approve","quorum":1}]}
]}
```

Decode approved files into `process.Workflow`. Call Validate and simulate
boundary cases before activation. Facts map names to strings. A group's
optional when array combines all conditions. For example, use
`{"Field":"cost","Op":"gte","Value":"1000.00"}` on a trusted amount in
the appropriate currency. A stage with exclusive set to true chooses the
first match. Otherwise all matching groups must approve. A stage with no
match fails. Roles and departments come from a verified directory. Fresh
eligibility, distinct votes and a human maker-checker boundary apply to
decisions. The BPMN profile uses sequential user tasks, one assignee group
per task, a single approval, permission text in documentation, and a
non-executable process. Other structures require the JSON definition.
The existing workflow show, check and set commands manage module statuses
independently.

### Persist a record workflow or deadline

Add a dedicated internal string field to the module spec for each snapshot.
This example permits only authorized process administrators to read it.

```json
{"type":"string","internal":true,"classification":"confidential",
 "readPermission":"order:process-admin","writePermission":"order:process-admin"}
```

Use a record action hook to call `ctx.StartProcess("review", definition, facts)`.
It requires a verified human, tenant and the explicit flow:submit permission.
Use `ctx.ProcessDecision("review", directory, expectedRevision, command, files)`
for later decisions. Check flow:act and each underlying command permission.
Construct the command kind in the handler. Supply a trusted directory,
a verified file-access function for attachments and an explicit decision
reason. Never accept grants, reviewer lists, process state, facts that
control approval limits or identity from request bodies. Use
`ctx.MigrateProcess` for reviewed changes to future stages. Preserve every
definition version. Existing and completed stages must remain compatible.

Use `ctx.ServiceLevel("watch", "begin", policy, calendar, 0)` for a separate
deadline. Supply a ServiceLevel with positive Target, an optional Grace
duration, and an optional EscalateAfter threshold. Calendar shifts are
local minute ranges, keyed by weekday. Date exceptions replace the whole
day. Define a region, a positive version and an IANA zone. A CalendarBook
indexes published snapshots. Deadline calculations use elapsed working
time, reject missing local shift boundaries and cap searches at 3,660 days.
Fixed commands pause, resume, request, extend, deny, complete and tick
require corresponding sla permissions. The extra duration applies to an
extension request. An independent human must decide the request.

The record update, audit and required process events share a transaction.
Enable the transactional outbox for delivery. Schedule ticks in your own
worker. The service emits identifiers and revisions. Resolve sensitive
details through an authorized read. A deployment must configure the
scheduler, recipients, delivery and reconciliation. Keep record version
checks enabled. Test duplicate delivery, downtime and escalation before
production. A signed-in service identity can tick a deadline.

### Compose business policies

- Use Queue for department and personal views, dependency checks, work
  distribution, completion evidence and recorded reminders. Use an authorized
  service-level snapshot of the directory. Schedule reminder and escalation
  commands and publish events through the owning service's outbox.
- Use History with typed values for business and system time. Propose
  half-open date ranges in order. A zero end date means open-ended.
  A correction supersedes the latest accepted version of the same range.
  Restore creates a new proposal. Review and redact require separate grants.
  Check holds and references before retention changes. An Organization
  snapshot pins the reporting tree, dated acting appointments, employee
  status, role permissions and currency-specific limits in minor units.
- ReadRegister accepts a bounded CSV with columns code, parent, label,
  order and active. Approve amendments using ApproveRegister with complete
  usage counts from the same transaction. Use `ctx.ReferenceCodes(history)`
  from a versioned query action. The active list omits approval history.
  ExportRegister requires both read and export grants.
- A Table combines exact decimal comparisons, dependencies, priorities
  and scores. Evaluate selects the reviewed version at two timestamps.
  Save the facts securely with the explanation for replay. Reviewers must
  record their reason and preserve the original decision on override.
  ImportDMN supports one UNIQUE numeric comparison table with one string
  output. It never evaluates scripts or arbitrary FEEL expressions.
- Publish a Form through History. Schema returns JSON Schema 2020-12 with
  ordered section metadata. OpenForm uses a server-issued owner identity,
  including a random session identity for an explicitly public form.
  Save accepts a complete draft for autosave or a final response, with an
  expected revision. The service must implement the autosave trigger,
  persist the revision atomically and recheck access on every request.
  Supply attachment authorization and scan status. ExportForms accepts
  only previously authorized rows.

The pure aggregates require an application repository. FlowStore is an
in-memory test adapter. Load private state within the owning transaction,
check current tenant, assignment and purpose, then atomically store the
next revision, audit and outbox. Do not expose raw aggregates as HTTP
request or response models.

## Stream large attachments

The existing transactional database attachment routes keep their size
limit and behavior. For larger transfers, wire the optional
`internal/blob` adapter from the composition root. It creates no public
route. Use a dedicated, private, single-owner directory with mode 0700 on
macOS, Linux or supported BSD filesystems. Do not share it across hosts.
One writer holds a filesystem lock. Keep the 32-byte encryption key in a
secret manager. Use separate keys for link signing. Retain decryption keys
and test restoring the encrypted files before any key replacement.

1. Call Open with a positive MaxBytes, a mandatory content Scan function,
   an Allow callback and a Finalize callback. Derive Scope from a verified
   principal and parent. Check current tenant, purpose, record assignment,
   action rights, total quotas, holds and parent lifecycle in your service.
   Bind these checks to every request. Never trust an upload's claimed
   record association. Cancel slow streams and enforce HTTP body limits.
2. Begin reserves an opaque ID for a positive length and content type.
   Append streams exact byte counts at the committed offset. Progress
   returns a restart offset. Each encrypted frame authenticates its ID and
   offset. A failed append can leave encrypted trailing bytes that the next
   append discards. Use a bounded chunk size and rate limits.
3. Finish persists quarantine before inspection. It checks type, image
   decoding, text validity or basic PDF framing, and requires a successful
   full scan. Clamd accepts an absolute Unix socket path. Configure scanner
   size limits and test the deployed engine separately. A scan failure
   requires a new upload. Duplicates within the same parent scope are
   flagged. A successful upload remains staged.
4. Commit the file reference, digest, audit and publish intent together
   in the owning repository. A worker calls Publish after commit. Finalize
   must check the ID and digest against the committed parent before publish
   and each download. Use an idempotent outbox consumer. With Prune, approve
   only expired, unreferenced, unheld staging objects. Block simultaneous
   attachment of a pending cleanup candidate in the owning service.
   Published originals require a separate approved disposal policy.
5. Download streams verified frames. Discard partial output on any error.
   Create thumbnails from approved bounded PNG or JPEG sources. The PNG
   derivative omits original metadata. Apply the same authorization and
   audit rules as the source.

Links.Sign produces a short-lived HTTPS URL for one chunk or a download.
Use Links.Transfer with the independently authenticated scope and a verified
HTTPS origin. Never log query strings. Authorize retries against the latest
offset. Limit request sizes, concurrency and aggregate storage separately.

Remote supports S3, MinIO, Azure Block Blob and Google Cloud Storage object
requests with a trusted per-method signed URL provider. Use provider labels
s3, minio, azure and gcs. Configure an exact HTTPS origin. The provider must
pin bucket, tenant prefix, object key, method, signed headers, size and
expiry. The adapter does not mint cloud credentials or enable anonymous
buckets. Streaming remote objects is separate from local staging. Validate
the immutable object digest before activation, handle uncertain outcomes
through reconciliation, and exercise the real provider before release.

## Manage and generate documents

Generated services include `internal/documents`. Keep one Register per tenant
and numbering series. Use transactions with optimistic concurrency for
number allocation, checkout, check-in, review, publication, access logs,
holds and disposal. Operators and grants come from trusted authorization.
The document class requires an additional grant for restricted and
confidential material. Scope each register to the records the operator
can access. Keep uploaded versions immutable. The owning service validates
each file ID and digest before CheckIn, records review notifications in its
outbox and executes approved Disposals only after checking references and
holds again. Protect index terms and backups like the original document.

Recognition accepts a replaceable authorized loader. Tesseract runs a local
English OCR worker with bounded input, dimensions, time and output. Use
a sandboxed worker with a trusted absolute binary path and no arbitrary
command-line arguments. Indexing stores normalized terms for exact
all-word queries. It does not implement fuzzy or phrase ranking.

Publish reviewed Templates by version. Template.Render and Batch accept
explicit tenant, operator, format and Input values. Output formats are
pdf, docx, xlsx, csv and html. Use a controlled organization name, header,
footer, optional signature label and watermark. Supply placeholder values
as strings, condition flags as "true", and repeated rows matching the
declared columns. The PDF profile uses Latin-1 input, a repeated header,
watermark and page-numbered footer. Word and Excel use basic editable
paragraphs and text cells. CSV neutralizes formula prefixes. A printed
signature block is a display element.

Signer.Issue signs exact output bytes and revision metadata with Ed25519.
Keep the private key outside the service repository. Use CodeImage to make
a detached QR proof or Code 128 reference. Re-encoding a document changes
its digest. Supply current trusted public keys to Trust.Verify. Mount
Trust.PublicHandler only after explicitly approving anonymous verification.
It accepts the original bytes by POST with an X-Document-Proof header and
returns a boolean result without disclosing register data. Apply TLS, rate
limits, timeouts and input limits. A valid signature confirms the signed
bytes within their validity window. Recheck revocation, register status
and institutional signing authority in the owning service.

## Schedule jobs and send notifications

Generated services include `internal/jobs`, `internal/dispatch` and a
SQL queue adapter. These libraries do not start workers automatically.
Run store.InstallJobs with a migration role on a dedicated worker database.
Keep runtime roles limited to the queue and their own service. Use a
tenant-bound database in production. For example, construct a worker with
`jobs.Service{Repo: store.JobRepository{DB: db}, Tenant: tenant, Limit: 4}`.
Set the same limit on all workers for a queue.

Schedule a jobs.Spec with a stable ID, handler kind, due time, timeout
and attempt limit. Optional fields include priority, prerequisite IDs and
a standard cron expression in UTC. The first run is due at At. A delayed
run coalesces missed occurrences and schedules the next occurrence after
completion. Dependencies must refer to previously scheduled one-time
jobs. Run executes one leased handler with a deadline. Jobs are at least
once. Only dispatch known kinds. Require idempotent business changes and
deduplication at external providers. Cancellation invalidates completion.
A running provider may already have performed an external operation.
Reconcile before a privileged manual retry.

One versioned snapshot per tenant provides consistent lease and dependency
checks across processes. The supplied adapter is for bounded internal work
queues. Allow up to 4,096 jobs and 32 MiB of serialized state per tenant.
Each mutation replaces the snapshot. Monitor size and contention. Reserve
space for progress and failures. Archive history and call Compact after
the deduplication window. Keep the latest 128 events per job locally.
Use a partitioned queue implementation for sustained high-volume workloads.
Keep lease tokens, queue administration and retry commands private.

Plan notifications from committed outbox events. Pass a current authorized
recipient directory, explicitly allowed template variables and preferences.
Every other placeholder is redacted. Mandatory notices bypass mute and quiet
hours. Schedule digest windows with Digest. Persist the resulting state,
including deduplication keys, in the owning service. Call Deliver from a
leased worker. Use the same provider idempotency key across attempts.
Choose failover providers only when the prior delivery is known to have
failed or the providers share a deduplication mechanism. Authenticate
delivery receipts independently. Authorize inbox and read operations
against the signed-in owner. Protect read history, bodies and recipient IDs.

### Webhook wire contract

Publisher posts JSON to operator-allowlisted HTTPS URLs. It rejects
redirects. A receiver returns a successful response with X-Receipt set
to an opaque receipt ID. The optional gateway profile carries version,
tenant, channel, recipient, id and text. Provider-specific adapters must
resolve destination addresses securely. Supported channels are email, SMS,
push, WhatsApp, webhook and a local app inbox. Local tests exercise the
gateway contract, without sending external messages.

An administrator registers a subscription with an explicit event list.
For the challenge event, echo the JSON id in X-Kimepop-Challenge.
Ordinary deliveries contain version 1, tenant, event, id and reference.
The Idempotency-Key header stays stable on retries. Verify the exact body
bytes with dispatch.Verify using current and previous secrets indexed by
X-Kimepop-Key. A signature is lowercase hexadecimal HMAC-SHA256 over
`kimepop-webhook-v1`, key ID, decimal Unix timestamp from X-Kimepop-Time
and the raw JSON body, separated by single line feeds. Use independent
32-byte random keys for each trust relationship, synchronized clocks
and a five-minute skew window. Persist the event ID and tenant atomically
with the subscriber's changes. Validate the expected event, tenant and
schema even on a valid signature. Retire previous keys after rotation.

Keep endpoint configuration, transport, keys and administrator claims
outside user input. Restrict DNS and egress at the deployment boundary.
Persist subscription changes, delivery state, failure details and replay
history with optimistic concurrency. A failed attempt updates retry state
even when Send returns an error. Explicit suspension stops delivery.
Use an authorized operator for inspection and replay.

## Reports and transfers

Generated projects include internal/analytics. Use these Go APIs inside the
service that owns the data. Generation does not expose a report endpoint or
start a worker automatically.

- Construct Access from the verified identity and current policy. Supply
  ScopeRevision from the assignment and purpose policy version. Change it
  when record grants change. Without a revision, dashboard caching is off.
  The service must scope every source query before passing rows to analytics.
- Report defines the allowed columns, version, tenant, optional owner and
  department. Grant name:view, name:export and name:subscribe separately,
  replacing name with the report name. Hidden fields cannot be used in
  filters, group keys or measures. Analyze aggregates exact decimal text,
  grouping period labels lexically. Use sortable labels such as 2026-03.
  Preview limits returned rows but computes aggregates over all matches.
  Export renders PDF, XLSX and CSV. For large datasets use Stream with a
  cancellable database cursor and discard partial output on any error.
- Mount Cache.Handler with a trusted identity resolver and scoped loader.
  GET /api/v1/dashboard/{widget} returns period totals, target status and
  change. Append a period to inspect up to 100 rows. Query parameters
  match visible fields by equality. Snapshot uses a bounded local cache.
- Keep immutable Subscription definitions and Batch previews in private
  service storage. Save the returned ID with the work request and schedule
  through a transactional outbox. In a jobs.Service worker, look up the
  definition by tenant and lease ID. Refresh grants and pass the lease to
  Export, Snapshot or Import. Store events through Audit. Stage exports
  privately until completion. Publish threshold alerts idempotently.
  Link and Download bind an artifact ID to the report, current access and
  expiry. Supply a private random key of at least 32 bytes, trusted time
  and a fresh row authorization check. Use immutable object IDs.
- Mapping.Preview accepts up to 8 MiB and 50,000 records. Supply CSV with a
  header, the first worksheet of an XLSX file with plain data cells, a JSON
  array of flat objects or XML rows containing row elements with simple
  fields. Check Errors before committing. Download ErrorFile only after
  checking authorization. Never accept a preview or its digest from a
  client as proof of validation.
- Implement ImportRepository in the owning service. Write must check the
  expected row offset and commit data, progress and audit together. Apply
  with chunk zero requires a single transaction. Positive chunk sizes allow
  recovery from Count. Revalidate constraints in storage. Protect Undo with
  current ownership, reference checks and audit. Persist the run history
  before discarding a worker's copy.

## Integrate services

Generated services include internal/integration. Wiring a client, broker,
handler or recovery worker is an explicit service decision. No new listener
or external connection starts by default.

### Event delivery

Contract validates a bounded, flat JSON payload against declared string,
integer and boolean fields. Declare the source URI, tenant, version, required
fields and partition key before accepting events. Event and Decode use
structured CloudEvents JSON. AsyncAPI emits an AsyncAPI 2.6 document.
Compatible checks whether the next version can read historical payloads.
Version routing is still explicit.

Route is a bounded, single-writer delivery ledger per tenant and consumer
group. Save changes under a revision check in the owner service. Route.Lag
counts locally queued messages. Stream.Lag checks broker backlog and pending
acknowledgments. Reconcile missing receipts before replaying dead letters.
Authenticate operators before granting Recover and retain replay audit.

- Use OpenCache with a separate, durable Redis or Valkey endpoint to create
  a Stream. Call Prepare for a stable consumer name. Receive acknowledges
  only after the handler returns success. Commit idempotent changes and
  receipts together. Reclaim abandoned consumers and trim retained stream
  entries under a service-owned recovery policy.
- Broker.Send accepts an exact, trusted endpoint and an Authorize callback
  for the final request. Supported publishing profiles include
  [Kafka REST Proxy](https://docs.confluent.io/platform/current/kafka-rest/api.html),
  [RabbitMQ HTTP](https://www.rabbitmq.com/docs/http-api-reference),
  [SQS](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/APIReference/API_SendMessage.html),
  [SNS](https://docs.aws.amazon.com/sns/latest/api/API_Publish.html),
  [Service Bus](https://learn.microsoft.com/en-us/rest/api/servicebus/send-message-to-queue)
  and [Pub/Sub](https://cloud.google.com/pubsub/docs/reference/rest/v1/projects.topics/publish).
  Supply signing and rotation through the workload identity adapter.
  SQS and SNS target standard destinations. JetStream takes a service-owned
  [request and acknowledgment](https://docs.nats.io/using-nats/developer/develop_jetstream/publish)
  callback. These publishers do not create infrastructure or start consumers.

### Recovery and caching

InstallProcesses and InstallLeases are explicit migrations. Begin creates
a process with ordered actions and reverse compensations. Save through
store.ProcessRepository before dispatching Pending. Receivers deduplicate
by tenant and command key. Reload on revision conflict. Use Tick on deadline
and require operator review when attempts run out. Reconcile uncertain
outcomes before cancellation. Reaction handles participant-driven workflows.
Commit receipts, business changes, outgoing event and audit together.

Use database leases for bounded work. Enforce fencing at each destination by
atomically rejecting stale tokens. Keep lease counters across restores.
NewDependency takes a trusted HTTPS resolver, shared HTTP client and bounded
Policy. Only reads can retry or fall back. Never substitute cached data for
authorization. SOAP supports one SOAP 1.1 body and no message-level signing.

Use a distinct cache instance from durable streams. Cache keys must include
tenant, principal, purpose and grant revision in Scope, resource, selector
and kind. Invalidate after commit using a durable event relay. Do not cache
sensitive fields. RemoteCache needs a dedicated standalone instance with
a protected invalidation counter and no independent key eviction.
Concurrent load suppression is process-local. Loaders must not recursively
call the same cache. Use TLS for remote connections.

### Optional transports

Feed.Handler serves SSE and WebSockets on /events/{channel}. Authorize the
exact audience on every callback. Send opaque references and recheck access
when fetching data. Publish to a dedicated trusted topic with one consumer
group per replica and use Feed.Accept. The bounded local replay buffer may
miss a cursor after restart or eviction. Refresh the authorized resource on
HTTP 409. Apply connection and request limits at the edge as well.

The protocols directory is an independent Go module. Run go test ./... and
dependency scans there separately with GOWORK=off. It defines a read-only
records.v1 service, Go gRPC client, server stream and GET /records/{module}/{id}
gateway. Configure authentication interceptors and transport credentials.
Graph returns a restricted GraphQL query and subscription schema. Queries
allow one flat records selection with up to 100 IDs, deduplicated per batch.
The Reader implementation owns authorization and must return projected values
in request order. Cancel subscriptions when grants change. Generated module
names are an allowlist for routing only. No identities are trusted implicitly.

## Operational telemetry

For generated APIs set KIMEPOP_TELEMETRY=true and give OTEL_SERVICE_NAME
a stable identifier. TELEMETRY_LEVEL defaults to info and TELEMETRY_PERCENT
to 10. Valid sample percentages range from 0 through 100. The default
destination is structured JSON on standard error. Use an approved HTTPS
origin without a path for OTEL_EXPORTER_OTLP_ENDPOINT. A collector can
forward [OTLP](https://opentelemetry.io/docs/specs/otlp/) traces to
[Jaeger](https://www.jaegertracing.io/docs/latest/apis/) or Tempo and logs
to the organization's log service. Configure collector credentials and
tenant isolation independently. The test collector is local.

Telemetry is best effort, with a 1,024-entry memory buffer. Flush failed
batches are counted as dropped. Preserve durable business audit separately.
The API wrapper propagates [W3C trace context](https://www.w3.org/TR/trace-context/).
Strip externally supplied trace and correlation headers at untrusted ingress.
Use fixed operation names only. Keep tokens, audit details and business
values out of operation identifiers. Service workers can attach the monitor
to their job context. Event producers call telemetry.Inject and consumers
call telemetry.Extract on a validated carrier. Use Monitor.Start for custom
spans and Monitor.Run with a cancellable context for periodic export.

The protected metrics route keeps its original request duration summary.
The kimepop_http_latency_seconds histogram supplies cumulative latency
buckets. The authentication and throttling counters count HTTP responses
with status 401 and 429. The server error ratio is cumulative since startup.

### Record ownership, release and portal commands

Use `recordScope` set to `"creator"` for private, top-level Go records with a
single authenticated owner. This mode checks the persisted createdBy userId,
denies missing provenance and requires read access when linking a target.
Only use it with a stable principal namespace. A service identity owns its own
writes. The option excludes enterprise, IAM, workflow, record history and
custom action modules. Keep independently authored checks when regenerating.
Removing a declaration cannot remove a restriction in authored rules.go.
Review both files and existing records before any change of scope.

A `release` declaration is for a single optional document field, record
history and two independent workflow guards. For example, use
`{"version":1,"field":"evidence","approval":"approved","granted":"granted","minutes":1440}`.
Only the record creator with find and download permissions can retrieve the
selected version during the grant. Its lifetime is 1 to 1440 elapsed minutes,
measured from entry into the granted state. Leave that state to revoke it.
A bounded 64 KiB chunk can already be in flight. The transfer audit counts
writer bytes. It cannot confirm receipt or recall a prior copy. Ranges, HEAD
and attachment deletion are denied. A checksum proves integrity only.
Use separately trusted evidence for scanning or signature verification.

A portal can include `"commands":["submit","resubmit"]`. These names must
refer to synchronous PATCH record transitions with one destination and no
action input. The register advertises permitted actions, confirms the
transition and sends If-Match. The server rechecks policy. For a release
module, grant file listing separately. Uploading bytes and selecting the
version are two different writes. After interruption reopen Document versions
and compare the checksum before retrying. No token is stored on disk by the
portal. Use TLS outside a local development session.

For decimal computations, basisPoints divides two exact operands and scales
the ratio by 10,000 before a single rounding step. For example 17 divided by
40 returns 4250.00 at scale two. A zero divisor fails validation.

### Bind a verified extension to a new module

After verifying a signed local pack, run
`kimepop-go extension bind PACK MODULE --dry-run` and review all touched files.
Run again without the dry-run flag only on the intended project. The new
spec keeps an import of the signed fragment. Existing module directories
are refused. Retain the operator trust configuration for regeneration.
Use `kimepop-go extension test`, `kimepop-go doctor` and the generated tests.

The contains query uses `boundary`, a single closed ring of 4 to 512 WGS84
longitude, latitude pairs. Supply each coordinate exactly once on GET.
The generated typed adapter evaluates the bundled regional planar ray test.
Use simple rings. There is no support for holes or antimeridian crossing.
Points exactly on edges have no guaranteed inclusion convention. Do not use
this query to decide legal boundaries. Signed bundles cannot provide Go code.

### Scoped modules, existing tables and ordered events

A module may opt into a versioned `contextPolicy`. The route grant, subject, role, exact tenant and organization, purpose, effective window and record conditions must agree. Denials take precedence. The `fields` entries bind optional protected strings to separate read and write grants. Existing generated applications require an upgrade before adopting this policy. See the access and mapping walkthrough.

Use `existingTable` only for a dedicated Go PostgreSQL service. Map a single primary key, an integer version and public columns in the service’s database. Grant read access only. Use list and find with bulk disabled. The repository checks source privileges, types and nullability. Generated writes, backfills and DDL do not target the source. Keep the account that owns the source separate.

A Go event integration may set `ordered` to true. Increase the contract version when adding or removing ordering. Both services must use a compatible runtime. Each source record has its own durable position per link and version. A new subscriber accepts sequence 1 first. Authenticated deliveries carry `X-Kimepop-Stream` and `X-Kimepop-Sequence`. A missing predecessor returns 429 and the sender retries under the configured policy. Reconcile the earliest failed delivery before later events. A known retry returns its receipt. A conflicting ID or stale sequence returns 409. Callers of the generated ordered client must persist and reuse the original delivery ID, opaque stream ID and sequence. Delivery remains at least once. Reconcile old queues before changing versions or rolling back both services.

### Ordered Go events and REST responses

For two Go owners set `ordered` to true on an event to require a consecutive sequence per record, connection and version. The publisher allocates the next number in its local transaction. An inbox replay of the same message returns its prior receipt. A gap is retryable (429). An old position under a new identity conflicts (409). Restore missing deliveries in sequence before retrying later events. Keep an earlier consumer available while draining its old contract version.

For a Go REST command, `receiptField` names the JSON field for the acknowledged delivery ID in the generated typed client response. Status and duplicate are reserved. An unsuccessful response, missing acknowledgement or mismatched ID does not establish delivery. Check delivery activity using the original ID before a retry. The client omits private resource data. Mandate verification uses a separate bounded read. Use these operations with scoped service identities on the receiving service. A proposed connection emits no runtime binding.

### Citing and copying tier schedules

In Computed fields choose Tiered charge. Choose Copy schedule to copy another calculation in this service. This carries currency, billing unit, rate bands, effective date and rounding. Bind local inputs and choose reconciliation separately. The copy is independent and starts as proposed. Calculation order shows typed dependencies and versions. Example amount shows the full-amount charge before reconciliation and stays out of the saved design.

Omit rate.origin for proposed terms. Use fictional for test schedules. External terms use external with authority and reference, each starting with a letter or number and limited to 96 characters. Check that the original document covers these terms, dates and units. A citation records the operator's statement only. The service rejects mismatched dimensions. It performs no implicit conversion. Regenerate with a compatible runtime before adding provenance. Preserve historical pricing snapshots and retain both source revisions for rollback.

### Trace a delivery across services

For a private collector, set `OTEL_EXPORTER_OTLP_CERTIFICATE` to the local PEM trust bundle for that collector. The Go and Node.js generators scope that trust to the export client. The setting leaves the service listener, database and normal HTTP clients unchanged. Keep the origin and CA path in operator configuration. Rebuild and restart each generated service after upgrading. Clear `KIMEPOP_TELEMETRY` to turn off export.

The generated Node.js API reads `KIMEPOP_TELEMETRY=true`, `OTEL_SERVICE_NAME`, `TELEMETRY_PERCENT` and `OTEL_EXPORTER_OTLP_ENDPOINT` for HTTPS request spans. The endpoint must be a bare HTTPS origin. When it is absent the Node.js API does not send telemetry. The monitor sends up to 256 pending spans per batch, with one batch in flight, a one-second interval and a five-second request deadline. Refused and overflowing spans are dropped. An abrupt stop can lose the last batch. The Node.js exporter sends spans only. The business audit remains separate.

Use a trace ID to match the request to an integration delivery in the sender's activity and the receiving HTTP span. Match the parent of the receiving span to the sending attempt's span ID. Retries have distinct span IDs. The service-local correlation ID identifies a particular request and never authorizes access. Trace IDs do not replace delivery IDs or idempotency receipts.

### Reuse a rule or enable Trash

Pass `ruleLibrary` in `--module-options` to keep versioned rule publications and bindings in the module definition. See [Workflow policies](PLATFORM-WORKFLOWS.md) for publishing and changing a binding. Generated handlers run the pinned rules locally.

Set `softDelete` to true for a supported top-level business module to use Trash. Keep the list, find, archive and restore actions enabled. Simple statuses can be restored, but managed workflow transitions and reserved archived status are incompatible. Omit the option to retain the existing removal behavior. Review the upgrade and migrations before applying the change to an existing service.
