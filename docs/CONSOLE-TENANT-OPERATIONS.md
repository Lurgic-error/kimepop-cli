# Offline tenant operations

For a Node.js service, open **Tenants → Offline tenant transfers** and follow the [isolated tenant transfer guide](NODE-TENANT-TRANSFERS.md). Node.js and Go use different encrypted archive formats. Each runtime accepts only its own format.

## Go enterprise

Use **Tenants → Offline tenant operations** in a Go enterprise project for a reviewed, local maintenance task. Open the service folder directly in the full console. Both `kimepop gui` and `kimepop-go gui` can start that console when the matching Node.js package and Go executable are installed.

The console can prepare an isolated copy and leave it offline. Activation, account changes, credential rotation and routing stay with the operator. For standard Go or Node.js deployments use [Tenant deployments](GUI.md#tenant-deployments).

## Choose one operation

| Operation | Scope and checks | What confirmation changes |
| --- | --- | --- |
| **Review export → Export tenant** | An existing SQLite file or loopback PostgreSQL database with current managed migrations. The selected archive name must be unused. | Creates one encrypted `.kpt` archive and records one source migration event. |
| **Review import → Import tenant** | A private archive and a separate, already migrated destination for the same service, tenant, database driver and revision. The destination must be empty with no previous import. | Replays the authenticated rows into that destination and records one import event. The current connection still points at the source. |
| **Review schema → Create schema** | PostgreSQL 15 or newer on loopback. One new schema in the same database and an existing, unused, non-administrative `NOLOGIN` role. | Creates the schema, applies the tracked migrations, installs row policies, grants access to the restricted role and records the operation atomically. The role stays offline. |

Transfers cover all supported managed rows in the selected tenant scope. Record counts include managed records. Total rows include audit, outbox and other supported tables. Derived counts are rebuilt. The review shows counts and names without exposing records, attachments or secrets. Unknown managed table types, an unsupported schema, a scope mismatch or an invalid archive block the transfer. A tenant transfer is separate from a full project or database backup.

## Prepare the operator profile

1. Use a local, disposable or offline service and a trusted private computer. Stop all writers, servers, workers and scheduled jobs for both databases. Preserve a verified backup and the matching source. Do not use a tunnel, proxy or shared network mount.
2. Install matching local CLIs. Select a trusted `kimepop-go` on the console host's PATH or set `KIMEPOP_GO` to its absolute path outside the project. The host runs the installed migration command with a short environment allowlist. Opening the transfer panel does not run project code. **Open tenant policy** runs the service's separate, existing policy reader.
3. Give the console host one JSON file containing only the string fields below. Use canonical absolute paths, including the actual root on systems with directory aliases. Keep the file outside the project in a private directory, owned by the console user. Use mode `0700` for private directories and `0600` for the profile and input archive. Use distinct directories for settings and archives. The host refuses symbolic links and multiply linked input files.
4. Set `KIMEPOP_GUI_TENANT_OPERATIONS` in the **host environment** to that private file's absolute path, then start the console. Keep the variable, profile, keys and database credentials out of the design, repository, terminal arguments and application configuration. Replace the profile to authorize a different operation. Unset the variable and restart the host to remove the integration.
5. Open **Tenants**. Verify the displayed tenant, service, purpose, audience, source, destination, counts and, for import, the input digest. Use **Cancel** or Escape to leave without writing. Confirm only when all details match. The review expires after five minutes. A change to the source, settings or covered data requires a fresh review.

This is a **trusted local operator action**. A browser must hold the current console's project session and send the same-origin request. Application sign-in, a bearer token, a delegated deployment or a release handle cannot independently authorize it. The host blocks managed OIDC profiles, bound deployments and unsupported projects. The browser can select only the single approved operation and submit its opaque review ID. Database addresses, operator credentials, key material, file paths and command arguments stay on the host.

### Required fields

| Field | Value |
| --- | --- |
| `root` | Canonical absolute path to the selected service folder. |
| `service` | Exact generated project name. |
| `driver` | `sqlite` or `postgres`. |
| `tenant`, `audience`, `purpose` | Exact `TENANT_ID`, `JWT_AUDIENCE` and `SERVICE_PURPOSE` from the approved service environment. |
| `source` | Current normalized SQLite file path or exact PostgreSQL connection URI. |
| `operation` | One of `tenant-export`, `tenant-import` or `tenant-provision`. |

Each operator profile also needs the following fields for its selected operation. Extra fields, repeated keys and missing fields are refused.

- **Export** requires `archive`, a new absolute path ending in `.kpt`, and `key`, the canonical base64 encoding of 32 random private bytes. Use a separate protected key for each tenant, purpose and service.
- **Import** requires `archive`, `key` and `destination`. Use the original archive and key. For SQLite supply an existing, private `.db`, `.sqlite` or `.sqlite3` file in a private directory outside the project. The source and destination filenames must differ. For PostgreSQL use another database or schema on the same host, port and TLS setting.
- **Schema creation** requires `owner`, a private migration-owner URI for the same PostgreSQL database, `schema`, a new namespace, and `role`, the pre-created offline role. Use lowercase identifiers starting with a letter and containing only letters, digits and underscores, up to 63 characters. Reserved names, current service and owner roles, logins, memberships, existing object grants, unsafe default grants and enabled event triggers are blocked. The command does not create an account, enable login or assign a password.

Use the narrow PostgreSQL URI form `postgres://USER:PASSWORD@127.0.0.1:PORT/DATABASE?sslmode=MODE&search_path=SCHEMA`. Supply a lowercase identifier for each name and a 16–256 character private password with letters, digits or `._~-`. The port range is 1024–65535. Choose `verify-full` for a trusted TLS setup. The `disable` mode is intended only for isolated disposable loopback fixtures. Extra options, alternate hosts, multiple schemas and implicit search paths are refused. Keep owner privileges separate from routine application access.

## Check a result

**Check status** looks up the same attempt. It never resubmits the operation. A confirmed transfer shows a receipt ID, SHA-256 digest and size. **Migrations** also lists the operation. If the host has not received a pending confirmation, **Withdraw request** cancels that pending review. After a confirmed rejection use **Review again** to check updated data.

If the outcome remains unknown, keep the destination offline. Preserve the console state directory, project, database journals and any archive. Reopen with the same approved profile. Check the tenant scope, revision, matching operation in `kp_migration_events` and the actual destination or archive. A persisted, unresolved host claim blocks a further write. There is no automatic override. Require an operator-led reconciliation before authorizing further maintenance.

For export, test recovery in a new, empty destination. For import, compare record IDs, values, files, audit counts and pending deliveries against the intended source. For a new schema, independently inspect grants and row policies. Preserve the previous active database until verification and a separate deployment approval. To abandon a copy or new schema, keep it isolated and arrange reviewed cleanup. The console never drops a database or reverses a transfer automatically.

## Use the same review from either launcher

Open the trusted Go enterprise service folder with the private operator profile and environment described above. Stop all other operators, servers and scheduled jobs first. Use the same private console home to share receipts. The Go launcher needs the matching Node.js companion outside the project. The Node.js launcher needs the matching Go binary outside the project.

1. Run `kimepop tenant-operation review` or `kimepop-go tenant-operation review` to inspect the selected scope and counts. This command ends without writing to the database or creating an archive.
2. Run `kimepop tenant-operation apply` or `kimepop-go tenant-operation apply`. Review this new plan and type its exact ID within five minutes. A previous review ID cannot approve it. Press Enter to cancel. A change to the reviewed source, target or profile requires a fresh review.
3. Save the ID before confirming. If the terminal closes, check `kimepop tenant-operation status ID` or `kimepop-go tenant-operation status ID` with the same profile. The console also shows the matching receipt. Status reads the existing attempt. For an unknown result follow [Check a result](#check-a-result) before any further write.

Each result is a JSON line. Apply prints the review first and the outcome separately. Only a completed apply returns success. The application stays offline. The command cannot activate the copied tenant, select a new database or manage a Node.js service as a Go enterprise deployment.

## CLI and compatibility

A matching Go CLI accepts `kimepop-go migrate tenant-export --preview`, `kimepop-go migrate tenant-import --preview` and `kimepop-go migrate tenant-provision --preview`. Use `--approve DIGEST` in place of `--preview` only after reviewing that exact JSON result. The direct commands without these flags still perform their original immediate operation. `--dry-run` only inspects migration source and cannot replace the database review.

Reviewed commands require `TENANT_ID`, `JWT_AUDIENCE`, `SERVICE_PURPOSE` and `DATABASE_URL` for the intended database. Supply `KIMEPOP_TRANSFER_PATH` and `KIMEPOP_TRANSFER_KEY` for transfers, or `KIMEPOP_TENANT_SCHEMA` and `KIMEPOP_TENANT_ROLE` for provisioning. The new approval binds purpose as well as service scope. The existing encrypted archive format authenticates the tenant, audience, project, driver and migration revision. Keep keys isolated per purpose because older archives have no separate purpose field.

The console revalidates the scope after preflight. The native command repeats the checks in the transaction used for commitment. An import authenticates the complete archive without inserting records during preview, rechecks the bytes and validates restored records before commit. Reviewed provisioning checks role identity before creating the schema and verifies controls before commit. No application source regeneration is required for a compatible existing project with current managed migrations.

## Reproduce on local fixtures

Use a local Go toolchain, the project dependencies and installed Playwright engines. Point `KP_PRIVATE_PG_BIN` at an installed PostgreSQL 15+ binary directory to include the isolated PostgreSQL cases. The tests create fresh projects and clusters with synthetic data. Leave it unset to skip those cases.

```sh
tmp="$(mktemp -d)"
go build -o "$tmp/kimepop-go" ./cmd/kimepop-go
export KIMEPOP_GO="$tmp/kimepop-go" KIMEPOP_GUI_TEST_GO="$tmp/kimepop-go"
go test -count=1 -run '^(TestReviewedTenantExport|TestReviewedTenantImport|TestReviewedTenantPurpose|TestReceiptReviewCLI)$' ./internal/migration ./internal/scaffold
node --test --test-concurrency=1 tests/enterprise-tenant-operations.cjs tests/tenant-operation-cli.cjs
for engine in chromium firefox webkit
do
  KIMEPOP_GUI_ENGINE="$engine" node --test --test-concurrency=1 tests/browser/enterprise-tenant-operations.cjs
done
```
