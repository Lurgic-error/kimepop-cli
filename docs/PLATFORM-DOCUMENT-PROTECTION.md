# Encrypted fields on Go document services

Managed MySQL and MongoDB services accept top-level scalar `encrypted` fields. For example, `kimepop-go m profile --fields 'title:string!,privateNote:encrypted!'` creates a required write-only note. The generated API reads the value into trusted application memory. Public records, audit snapshots and indexed projections omit it. Keep protected data out of hook metadata, logs, custom responses and error messages.

## Setup and upgrades

**Set up project** indicates whether a field key is required, configured, invalid or managed externally. Under **Environment → Private values**, enter the original key for an existing database. Generate a key only for a new database. Review and save before starting the service. After a lost reply, **Check status** resolves the same save. The console does not return a saved key to the browser. Keep a secure recovery copy before leaving the initial setup.

Give each isolated tenant deployment its own key. The application's `ENCRYPTION_KEY` and signing secrets serve other purposes. The console rejects a reused tenant field key and keeps configured field protection separate from account encryption.

- Provide a separate random 32-byte base64 `KIMEPOP_FIELD_KEY` per service through its secret manager, or use the existing `KIMEPOP_FIELD_KEYS` keyring. Set the same configuration for migrations and the running API. Missing or malformed configuration stops startup and blocks `migrate apply` before table or index installation. Offline design and dry runs need no key.
- For an existing project, take a database backup and retain the original keys. Inspect `kimepop-go upgrade --dry-run`, apply the reviewed upgrade and regenerate the module. Check the migration preview before applying it. Plaintext already in the database requires a separate reviewed conversion. The adapter rejects unverifiable stored values.
- During rotation, keep the legacy key and all prior wrapping keys available while switching new writes to the active keyring. A numbering backfill preserves the original envelopes, including their key requirements. Keep all keys needed to restore backups. For rollback, restore a matching application, schema, backup and key set.

## Boundaries

The managed openers call the existing Go store protection code. Hand-built repositories without a module catalog have no field policy. Use the generated startup path. A draft cannot opt into nested encryption, encryption of arrays, exact-match lookup, searchable or filterable protected fields, or protected indexes. These document profiles expose no blind-index query or key-provider extension. SQL Server and Oracle continue to reject encrypted fields.

Schema preview and apply authenticate the same stored representation. Numbering reviews retain exact integer and decimal literals. Applying a reviewed backfill rechecks each preserved envelope against its destination record. User-supplied text always goes through ordinary protection, including strings resembling stored envelopes. General `migrate-fields` jobs still require a custom migration for modules with encrypted fields.

## Verification

The focused checks passed in a local synthetic fixture. Adapter and migration tests use the SQLite test driver for the document transaction contract. The scaffold test generates MySQL and MongoDB projects, verifies upgrade and dry-run behavior, and checks that authored hooks survive regeneration.

```sh
export GOMAXPROCS=2 GOPROXY=off
go test -p 1 -count=1 -v ./internal/addons/adapters -run '^TestDocument(Protection|NumberRecords|NumberingSupport|NumberSeries|AuditHistory|Requirements)'
go test -p 1 -count=1 -v ./internal/migration -run '^TestDocumentContractLifecycle$'
go test -p 1 -count=1 -v ./internal/scaffold -run '^TestDocumentProtectionProjects$'
```

The separate opt-in HTTP probe requires a fresh local Go CLI in `KIMEPOP_GUI_TEST_GO` and the private database fixtures. It checks writes, denied requests, raw documents, audits and restarts across both key formats. Record live results separately from the in-process checks.

```sh
KP_OPERATIONS_LIVE=1 KP_PRIVATE_RELATIONS_DB=mysql node --test tests/document-protection-live.cjs
KP_OPERATIONS_LIVE=1 KP_PRIVATE_RELATIONS_DB=mongodb node --test tests/document-protection-live.cjs
```
