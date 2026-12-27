# Transfer a Node.js tenant to an offline database

Use the main project’s **Tenants** page or `kimepop tenant-operation` with a local Node.js service, its tracked migrations and an isolated tenant created through [Tenant deployments](GUI.md#tenant-deployments). The sending and receiving hosts must have the same service, tenant ID, purpose, issuer, audience, driver, applied migration chain and managed indexes. Each host has its own reviewed deployment ID and private configuration.

The console writes an encrypted archive on the sending host. An operator moves that file separately. On the receiving host Kimepop imports into a **third, empty database** and leaves it offline. Both application connections, signing keys, policies and routing remain unchanged. Each side needs a trusted local operator profile and a separate explicit confirmation.

## Prepare the hosts

1. Stop the application, workers, other operators and scheduled writes. Preserve verified backups of the matching source and databases. Use trusted local disks and a private console home. Use the service folder directly. A child tenant, delegated workspace, bound project or managed OIDC session cannot authorize transfers.
2. On the receiving host, copy the exact application source and approved migrations. Provision the same isolated tenant with its own local credentials. Separately prepare the inactive database with the same approved migrations and indexes using the existing reviewed migration process. Leave the inactive service stopped.
3. In **Tenants → Offline tenant transfers**, copy the deployment ID for this host. For multiple tenants, choosing a name looks up its ID only. The operator profile selects the actual deployment.
4. Give the host a private JSON file with exactly the string fields below. Use a canonical absolute path outside the project and console state. Set `KIMEPOP_GUI_TENANT_OPERATIONS` to that path in the console or CLI environment. Keep credentials and keys out of the project, arguments, browser, logs and source control.
5. Use separate private directories for the profile, archive and SQLite destination. The host user must own each directory and file. Use modes `0700` for directories and `0600` for files. The console refuses symbolic links, multiple file links and ambiguous profile fields.

| Profile field | Required value |
| --- | --- |
| `root`, `service` | Exact canonical service folder and generated service name on this host. |
| `driver`, `deployment` | `sqlite` or `postgres` and this host’s isolated deployment ID. |
| `tenant`, `audience`, `purpose` | Exact values from that deployment. Kimepop reads its active connection from its private settings. |
| `operation` | `tenant-export` on the sending host or `tenant-import` on the receiving host. |
| `archive` | Absolute path ending in `.kpt`. Export requires an unused name. Import requires the encrypted archive. |
| `key` | Canonical base64 encoding of 32 random private bytes dedicated to this transfer. Use the same key on each side. Transport it separately from the archive. |
| `destination` | Import only. Supply the inactive database described below. |
| `stagingFieldFingerprint` | Only for an import with encrypted fields whose original field key is held separately. Use the lowercase SHA-256 digest of the **decoded 32 bytes** of that key. Without this value Kimepop checks the receiving deployment’s field key. |

**SQLite** requires a private, existing, migrated `.db`, `.sqlite` or `.sqlite3` file outside the project and its console state. Its filename must differ from `service.db`. Use a separate directory for staging.

**PostgreSQL 15+** requires the dedicated service login and a separate login and database for staging on the same local server. Use the same tenant schema on both. Each login needs only its isolated schema and must own its generated document table. The database administrator owns the schema, grants only the restricted role usage and create privileges and sets that role’s database search path to the single tenant schema. Use the URI form `postgres://USER:PASSWORD@127.0.0.1:PORT/DATABASE?sslmode=MODE` for both connections. Use lowercase identifiers, ports 1024–65535 and a 16–256 character private password using letters, digits or `._~-`. Use `verify-full` with verified TLS or `disable` for an isolated disposable loopback fixture. No alternate hosts, credentials in URLs submitted from the browser, or additional URI options are accepted.

## Review, confirm and verify

- In **Tenants**, select **Review export** or **Review import**. Check the tenant, service, purpose, database, archive, counts and revision. Compare the archive digest and size on import with the export receipt. Cancel or press Escape to leave the database unchanged. Confirm only after independently checking the operator’s scope.
- In the service root, run `kimepop tenant-operation review` to inspect without writing. Run `kimepop tenant-operation apply` for a fresh plan. Save the new ID and type it exactly within five minutes. An older ID cannot confirm this review.
- If a response is lost, use **Check status** or `kimepop tenant-operation status ID` with the same profile and console home. This checks the existing attempt without resubmission. The console can repair an interrupted result receipt only when the transaction’s journal event, authenticated archive, original review, revision and history agree. An unresolved operation stays blocked. Preserve the database, archive, project and private console home for operator reconciliation.
- Compare staged business IDs, values, audit counts, pending deliveries, migration status and the original key’s ability to read protected fields in an isolated recovery review. A key fingerprint binds the archive to a separately held key. It does not supply that key or certify that an operator still possesses it. Never connect the staged service or start workers until a separate access, key, delivery and routing review authorizes activation.

To abandon a transfer, keep the original deployment active and the copy offline. Retain the evidence and dispose of the inactive copy and archive under your recovery policy. Never remove a pending operation merely to retry it.

## Boundaries

The Node.js envelope uses HKDF-SHA256 and AES-256-GCM. It authenticates the complete archive against the receiving scope before inserting any rows. It preserves supported SQL documents, audits, numbering state, request receipts, traffic counters, deadline records and service delivery data. The schema, index registry and host-specific access settings stay local. Each successful side records a separate transaction-local event in `_tenant_operations`.

Limits are 50,000 stored rows and 16 MiB of document data with room for the operation journal, and a 32 MiB encrypted envelope. Use another approved recovery process for IAM account stores, delegated issuers, external file references, custom tables, unknown collections, unsupported physical layouts, MongoDB or MySQL. Go enterprise schema provisioning and Go archives use the [Go enterprise path](CONSOLE-TENANT-OPERATIONS.md). This feature does not provision or activate a new service.
