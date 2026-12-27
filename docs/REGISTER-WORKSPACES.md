# Import a service design from registers

[Architecture decision](ADR-REGISTER-WORKSPACES.md) · Local acceptance results

Start with a trusted design package. Use synthetic examples. All input columns
and policy metadata may be retained in the local specification and generated
service. Keep operational records, credentials and private identifiers out of
the source. The importer reads local UTF-8 files only. It neither starts a
service nor changes a database or a broker.

From the Kimepop checkout, with a matching Go CLI on PATH, choose new sibling
directories outside the design package.

```sh
kimepop-go workspace import ./design ./spec --dry-run
kimepop-go workspace import ./design ./spec
kimepop-go workspace ./spec/workspace.json ./backend --dry-run
kimepop-go workspace ./spec/workspace.json ./backend
python3 -B scripts/check_register_workspace.py ./design ./backend
kimepop-go workspace build ./backend
```

The first preview stages a private temporary specification, checks contracts,
and discards it. The second preview checks the manifest. Both commands refuse
an existing output. An import is a snapshot. To update, import to a new
directory, review changes and use [workspace sync](GO-WORKSPACES.md#synchronize-a-generated-workspace).
Keep reviewed manifests and contracts versioned. Run the independent
comparison against an unmodified generation. Verify authored code separately.

## Input contract

CSV headers are case-sensitive. Quoted cells and a UTF-8 BOM are supported.
An input file can contain up to 16 MiB, a register up to 100,000 rows and
the import up to 256 services and 128 MiB of inputs. Typed OpenAPI files
are limited to 4 MiB each. Use self-contained JSON with local fragment
references. Include one service per row and one owner per workflow.

| Required path | Required columns or content |
| --- | --- |
| `registers/Services.csv` | `Service,Runtime,Database,Workflows,Routes`. Go uses a unique PostgreSQL database name. Python and external are contract-only. Separate owned workflow IDs with spaces. Routes counts gateway operations only. |
| `registers/Ownership.csv` | `ID,Service,Database`. Both service and database must agree with Services. |
| `registers/Routes.csv` | `Operation,Method,Path,Permission,Authentication,IfMatch,Service`. Use an OpenAPI security scheme name for Authentication, or anonymous. Use true or false for IfMatch. A supplied Success code must exist. |
| `services/<name>/openapi.json` | Required for services with gateway operations. Operation IDs, methods, paths, permissions, version headers and caller schemes must match the register. |

| Optional path | Use |
| --- | --- |
| `contracts/internal.json` | Each method declares its provider in `x-owner`. Split by provider, preserve shared components, exclude from gateway routing. |
| `inputs/Fields.csv` | `Workflow,Table,Column,BodyPath,Required,Class`. A DDL column enables the PostgreSQL proposal described below. |
| `inputs/policy.json` | One entry per workflow with a rights object mapping role names to lists of action names. |
| `registers/Workflow-evidence.csv` | `ID,Service` and acceptance metadata. |
| `registers/Referrals.csv` | `ID,Source,Target,Publisher,Recipient,Mode,Subject,Reply`. Use Local within a service or Broker between services. |
| `registers/Broker-ACL.csv` | `Subject,Publisher,Subscriber,Payload`. Required for broker routes. Match exactly the distinct referral and reverse receipt grants. No wildcard grants. |
| `registers/Data.csv` | `Table,Service,Workflow`. Match unqualified workflow tables to their owners. Shared reference rows with a blank Workflow are ignored. |

Read `services/<name>/service.json` for the owner-specific material. The
importer never turns role descriptions into live authority or routes into
automatic transfers. No broker stream, consumer, database login, or inference
process is provisioned.

With policy input, strict Go owners also receive [workflow commands, receipts
and delivery adapters](REGISTER-DELIVERY.md). Read the local verification
record for the tested boundaries.

New register imports also enable [audience-specific clients, a workflow
queue and deployment packages](REGISTER-PACKAGES.md). The workspace
manifest flag is `registerPackages`. Keep it off when the design uses
a different security or deployment profile.

## Strict Go profile

Set `"architecture":"strict"` on a Go service in a workspace manifest.
Import selects this profile automatically. Existing manifests keep the
original layout. The service root remains the composition root.

- Put business types in `internal/domain`. The generated WorkflowID ownership
  check only asserts that a workflow belongs to this service.
- Put use cases and narrow interfaces under `internal/application`. The
  framework implementation lives in `internal/platform/application`.
  The generated architecture tests check direct inner-layer imports and
  forbidden transitive dependencies. Run `GOWORK=off go test ./...` in each
  service. Review custom framework imports when converting an older project.
- The typed compiler emits distinct `internal/adapters/clientapi` and
  `internal/adapters/privateapi` packages for the supplied OpenAPI files.
  Use the Validate…Parameters and Decode…Request functions in the HTTP
  adapter, then map validated inputs to business commands. Every operation
  starts unbound. Explicitly authorize the caller, tenant, purpose, assignment,
  record and expected revision. Bind reviewed operations in
  `contract_handlers.go` or `public_handlers.go`. Test the actual response
  against the contract. Header presence alone provides no replay guarantee.
- Typed JSON string formats support uuid, date, date-time and absolute uri.
  A date-time requires an RFC 3339 timezone. Defaults are validated against
  the declared shape without inserting missing input. Unknown schema keywords
  and unsupported formats fail generation. The bounded compiler supports one
  success status and JSON bodies. Map financial values to exact domain units
  before use. Preserve precision in the wire schema.
- Re-import to a fresh directory and sync to change contract inputs or
  ownership. Review the preview digest, retain the previous tree and rebuild
  with workspace mode disabled before promotion.

## PostgreSQL proposal

When the field register contains DDL, the importer sets registerStorage on
the owning Go service. Generation renders `db/proposals/initial.sql` for an
empty private schema. It reconstructs a restricted vocabulary of scalar
types, nullability, length and nonnegative or positive checks. Use lowercase
SQL identifiers. A workflow has one root table and optional detail tables
marked by `[].` in BodyPath. The schema qualifier is removed. Each root
has a tenant and revision key. Detail rows add a position and reference the
same tenant and revision. UUID references to external data remain opaque.

Review these proposals before turning them into versioned owner migrations.
Add reference issuer, digest and version evidence, confidentiality controls,
access roles, retention, indexes, audit and reconciliation appropriate to
the service. Never rerun a fresh-schema proposal against live data. A sync
refreshes the proposal only. Keep approved incremental migrations in a
separate authored folder. A source rollback does not reverse database writes.
