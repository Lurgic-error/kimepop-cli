# Generate a microservice workspace

For a design package with service, ownership and route registers, see
[Import a service design](REGISTER-WORKSPACES.md).

Use one manifest to create independent enterprise Go services. Run this
example from the Kimepop checkout with the [Go CLI](GO.md) installed.

```sh
kimepop-go workspace examples/go-workspace/workspace.json ./backends --dry-run
kimepop-go workspace examples/go-workspace/workspace.json ./backends
cd backends
go test ./services/warehouse/... ./services/delivery/...
cd services/warehouse
kimepop-go doctor
GOWORK=off go build .
```

The [sample manifest](../examples/go-workspace/workspace.json) creates an
inventory API, a delivery API and a boundary for an external carrier. It
includes a [reservation command](../examples/go-workspace/stock.json).
Inspect the generated CRUD routes in each service's `docs/API.md`. The
reservation command has a separate contract and needs a handler.

## Describe each service

Set `services` to a nonempty JSON array. Each entry accepts these fields.

| Field | Meaning |
| --- | --- |
| `name` | Unique service directory and Go module suffix. Start with a letter and use letters, digits or hyphens. |
| `architecture` | Optional `strict` on Go services separates the framework from application code and compiles typed OpenAPI adapters. |
| `runtime` | Defaults to `go`. Use `external` to keep metadata and contracts for components managed elsewhere. |
| `owns` | Unique ownership IDs such as domains, schemas or workflows. Each exact ID has one owner. |
| `database` | Go storage driver. Defaults to `postgres`. Use `sqlite` for a local file. |
| `databaseName` | Unique logical isolation label, defaulting to the Go service name. Supply the actual connection through `DATABASE_URL` at runtime. |
| `modules` | Optional map from module directory to Kimepop JSON spec. Only Go services generate modules. Resolve references inside the same service. |
| `openapi`, `basePath` | Relative OpenAPI JSON file and optional public URL prefix. Set the prefix explicitly when the document uses a server URL. |
| `anonymous` | Optional list of explicitly reviewed public operation IDs. The contract and service must also opt in as described below. |
| `privateAPI` | Relative OpenAPI JSON for service principals. These paths stay out of the gateway inventory. Deploy network restrictions separately. |
| `asyncapi` | Relative JSON contract with a `channels` object. The file is copied for broker integration. |
| `metadata` | JSON preserved with the service. Keep sensitive data and secrets out of manifests. |

Use only local input files under the manifest directory. Each API path needs
an explicit supported method, unique service-local `operationId` and nonempty
`responses`. Supported methods are GET, POST, PUT, PATCH, DELETE, HEAD and
OPTIONS. Use simple paths with named segments such as `/orders/{id}`.
The importer reads a routing subset of OpenAPI. It retains the original
documents for request, response and policy implementation. It does not
resolve remote files or generate validators from arbitrary schemas.

## Implement a service

1. Review `ownership.json`, the public contract inventory in `routes.json`
   and the service's complete imported route list in `operations.json`.
   Kimepop CRUD modules have separate generated documentation. Publish only
   reviewed endpoints on your gateway.
2. Write failing tests for allowed and denied access. Implement CRUD
   `Permit` and `Validate` in `internal/domain/<module>/rules.go`. Test
   tenant, purpose, assignment, protected fields and separation of duties.
3. Bind imported operation IDs in `contract_handlers.go`. For example,
   return a map with an entry `"reserve": reserveHandler`. Supply an HTTP
   adapter with signature `func(http.ResponseWriter, *http.Request, core.Record)`.
   Pass the verified actor and validated input to an application use case
   with a narrow repository interface. Keep domain rules in the domain.
4. Imported operations require a verified caller by default. Unbound
   operations deny access. The permission
   comes from `x-permission` or defaults to `<service>:<operationId>`.
   Private handlers also require a service principal. Map vendor role
   extensions and any public-access requirements explicitly before launch.
5. The router checks presence of required `If-Match` and `Idempotency-Key`
   headers, including path-level declarations and direct local parameter
   references. In the use case compare the actual version, implement replay
   handling and atomically commit the change, audit and required outbox
   message. Configure broker permissions, retries and consumer deduplication.
6. Follow [enterprise setup](GO.md#enterprise-service-setup) for each
   deployment. Provision isolated database privileges, identity, keys and
   mutual TLS. Test restore and rollback before promoting the service.

## Public handlers

For a public read, set `"anonymous": ["readCatalogue"]` on the service,
declare `operationId` equal to `readCatalogue`, set `"security": []` and
`"x-permission": "public"` on the operation and bind an `http.Handler`
under that ID in `public_handlers.go`. Both declarations and the separate
binding are required. Only GET and POST are eligible. POST also requires
an explicit required `Idempotency-Key` header. An external component or
private route cannot opt in.

A public request never receives an authenticated actor. The adapter removes
Authorization, Proxy-Authorization and Cookie headers. Treat all other input
as untrusted. Keep mutual TLS on the gateway-to-service hop. Enforce gateway
rate limits, return only released fields, and test withdrawal and expiry.
Persist the idempotency receipt with accepted writes and reject a key reused
for a different payload. Header presence alone cannot enforce replay safety.

To close an operation, remove the public binding first. Then remove the
allow-list entry and update the contract and gateway in the next release.

## Change and roll back

The workspace command stages a new directory and refuses an existing
destination. A preview validates the manifest and prints counts. It leaves
the destination untouched. Each generated service builds independently
with `GOWORK=off`. The root `go.work` is for local development.

Edit the per-service specs and use `kimepop-go m`, `g`, `doctor` and
`upgrade --dry-run` inside that service. For changed contract inputs,
generate a sibling workspace and review the diff before merging. Check
new routes against existing modules and preserve authored handlers.
Rollback a bootstrap by returning to the previous checkout. Rolling
back a deployed release also requires its own database recovery plan.

### Open a Go workspace in the console

Use **Open project → Open a Go manifest workspace** for the setup instructions.
A Go manifest describes several service owners. It is separate from a
`services.json` directory of linked projects. Open the folder containing
`workspace.json` or the generated folder containing `go.work`, `registry.json`
and `release.json`. Folder picker sessions are read-only. **Services** lists the
module count for each generated service. Select **View** to inspect its modules,
owned resources and dependencies. Use Ctrl+K or ⌘K to find a service.

To allow local commands, install matching Node and Go CLIs. Use a trusted,
private computer and a single console host. Store an operator profile outside
the source and generated folders, for example `/work/private/profile.json`.
Use absolute, resolved paths. Only the owner should have access to the profile
and its directory (modes 0600 and 0700). The profile contains paths only.

```json
{
  "manifest": "/work/source/workspace.json",
  "output": "/work/backends",
  "envDir": "/work/private/service-settings"
}
```

Keep the two source folders separate. The output parent must exist and be
writable by its owner. Keep the profile, temporary directory, console state,
database files, certificates and caches outside both source trees. Omit
`envDir` to disable launch. Start the console from outside the workspace.

```sh
KIMEPOP_GUI_GO_WORKSPACE=/work/private/profile.json \
  kimepop gui --project /work/source --port 0
```

For an existing workspace, use `--project /work/backends` with the same
profile. If `kimepop-go` is outside your PATH, set `KIMEPOP_GO` to its
absolute path. Use owner-controlled regular files and directories with
no writable group or public access. Linked files, linked directories and
special files are refused. The console limits each source file to 16 MiB
and the total snapshot, including metadata, to 256 MiB.

1. **Review creation** compares the saved manifest with a new destination.
   For an existing destination, **Review sync** lists proposed file changes
   and the affected services. Filter the list to inspect generated paths.
   Filtering leaves the scope of the command unchanged.
2. For **Move or rename**, update the manifest first. Review one relocation
   at a time. Source and database recovery are separate procedures.
3. Approve only after checking the target, service owners, contracts and
   file changes. Close a review to cancel without applying it. A review
   expires after five minutes. Refresh and review again after an edit.
   A successful sync displays the previous source location relative to
   the output's parent. Keep that tree until verification passes.
4. **Review build** and **Review verification** run on private copies. Only
   approve trusted source. Go tests can execute code as the current user.
   Install the local Go toolchain and cache dependencies ahead of time.
   Module downloads are disabled for console commands.
5. **Choose services** selects local Go processes. Review the selected names
   and ports before launch. External services are excluded. Provision the
   [local environment](#local-environment) first. Put each SQLite database
   in a private 0700 directory outside the settings folder. Use an absolute
   database path. For PostgreSQL use a local URI with host `127.0.0.1`,
   an explicit username and database. Only `sslmode` and `search_path` URL
   options are accepted. Keep each service on its own database and identity.
   Provision the issuer, audience, tenant, purpose, one verification source
   and mutual TLS files before review. The console checks the certificate
   and key together and never needs a pasted credential.
   **Services launched** confirms process creation only. Check authenticated
   readiness separately. Use
   **Stop services** to stop that group. Closing a browser tab leaves the
   console host running.

If the browser loses a response, use **Check status** or reload the same
session to check the original command. **Command not received** allows the
pending review to be withdrawn. **Outcome unknown** means the host has no
confirmed result. The host keeps a private pending marker and the last 64
receipts for this output. If a host stops before recording completion, keep
the marker intact. Check running processes, the generated files and the
previous tree on the host before attempting recovery. Do not send a second
command as a way of checking the first.

### Machine-readable previews

Existing text commands continue to work. With `--dry-run --json`, creation
and sync privately stage the proposed source and return service summaries,
relative generated paths, change types and an approval digest. The destination
stays unchanged.

```sh
kimepop-go workspace workspace.json ./backends --dry-run --json
kimepop-go workspace sync workspace.json ./backends --dry-run --json
```

Apply the matching command with `--approve SHA256` instead of
`--dry-run --json`, using the exact digest from the reviewed preview.
An explicitly supplied digest is checked even on additive changes. The
console keeps the digest on the host. For `workspace up`, `--json` emits a
service and port list with the state `review` during a dry run or `launched`
after starting the children. Without `--dry-run` this command starts services.

### Synchronize a generated workspace

New workspaces include release.json with SHA-256 hashes of the original
generated files. Keep this trusted baseline under version control. The
registry.json inventory records contract digests. Declare a provider's
`"contractVersion":"v1.0.0"` and a consumer's
`"requires":{"warehouse":"v1.0.0"}` to pin exact service contracts.
Cycles, missing services and mismatched pins fail before publication.
Inspect dependencies.dot and permissions.json when reviewing a change.

```sh
kimepop-go workspace sync workspace.json ./backends --dry-run
kimepop-go workspace sync workspace.json ./backends
kimepop-go workspace build ./backends
kimepop-go workspace verify ./backends
```

Use a quiescent source tree on macOS or Linux with atomic directory
exchange support. Run from outside it. Keep live databases, credentials
and build caches elsewhere. Stop other editors and generators first.
Verify runs builds, vet and race-enabled tests in every Go service.
Review the diff against the manifest. A removal, schema edit or contract
change can require `--approve SHA256` using the exact digest from preview.
Every contract file change is conservatively flagged. Bump the version of
a versioned contract before changing it. A local edit changes the digest.
An approval digest confirms the reviewed plan and provides no identity
or deployment authorization.

Sync preserves edited authored Go and Markdown files and local additions.
It stops on conflicting edits, symlinks, unexpected database changes or
service removal with outstanding local work. Resolve editable specification
changes in the manifest first. The generator never moves database records.
A successful swap reports the previous tree in a private sibling directory.
Keep it until verification passes. With all writers stopped, move the new
tree aside and restore the previous directory to roll back source changes.
Older workspaces without release.json still use sibling generation and
manual reconciliation. Use the service's migration recovery procedures
for any database changes applied separately.

### Service renames and module transfers

Update the manifest and the consuming dependencies first. A service rename
retains the original databaseName. A transfer moves a top-level module
between two existing Go services. Preview one relocation at a time.

```sh
kimepop-go workspace sync workspace.json ./backends --rename oldname=newname --dry-run
kimepop-go workspace sync workspace.json ./backends --move catalog/asset=warehouse --dry-run
```

Use the matching approval digest on application. The CLI maps local edits
under the affected directories and rewrites Go import paths. Audit any
other application references, event topics, secrets and contracts. Build
and test the result before promotion. These are source changes only. Plan
the data migration and permission cutover independently. Reverse the source
swap before restoring the corresponding data and service configuration.

### Local environment

For local PostgreSQL infrastructure, inspect compose.json from the generated
tree. Each PostgreSQL service has its own database container, password
variable, volume, network and dynamically assigned loopback port. Use the
Compose file only on an isolated development machine. Inspect assigned
ports and provision separate runtime accounts before starting services.
Never use container bootstrap credentials as application credentials.

```sh
kimepop-go workspace up ./backends --env-dir /private/service-settings --dry-run
kimepop-go workspace up ./backends --env-dir /private/service-settings --services warehouse,delivery
```

Provide one mode 0600 JSON file per service, named SERVICE.json. Use string
values for PORT, DATABASE_URL, JWT_AUDIENCE and enterprise settings such as
JWT_ISSUER, TENANT_ID, JWT_PUBLIC_KEYS, TLS_CERT_FILE, TLS_KEY_FILE and
TLS_CA_FILE. Use distinct ports, databases and audiences. A URL comparison
cannot prove database isolation. Verify actual database ownership and
permissions. The launcher builds every selected service before starting
any of them. Runtime children receive only the selected settings, a
development environment and loopback binding. Enterprise authentication
and mutual TLS remain active. Omitting --services selects every Go service.
External dependencies are managed separately. An interrupt or child exit
stops the group. Use each service's authenticated readiness checks.
