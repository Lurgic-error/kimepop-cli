# Back up and recover Go MySQL and MongoDB services

Use these commands inside the saved Go service directory. A restore creates a **new database on the same server** and leaves the active connection alone. Keep the original available until you have verified the copy.

## Check the scope

- Use a dedicated database for one standard, versioned Go service. The archive includes the whole selected database. Stop all writers and background workers before capture and keep the schema and service directory unchanged during each operation.
- Supply `DATABASE_URL` in the operator environment through your normal private configuration channel. This Go command does not load a service `.env`. If present, `DB_DRIVER` must match `kimepop.json`.
- For MySQL use the Go TCP connection format with a host, port and database. The only supported query option here is `parseTime=true`. For MongoDB use a single-host database URI for a transaction-capable deployment. Retain the authentication database and replica-set settings. A local replica set and MySQL 8.4 were exercised.
- Install Node.js and the matching Kimepop companion from the same build as `kimepop-go`. The launcher checks the shared design and database view files. It uses the installed `kimepop` on `PATH` or an absolute `KIMEPOP_NODE_CLI` pointing to its `bin/cli.js`. Use a trusted installation outside the service. Matching files establish compatibility only.
- Put `mysqldump` and `mysql`, or `mongodump` and `mongorestore`, on the operator's trusted `PATH`. Use tools compatible with the server and a protected backup directory with space for temporary copies and hard-link support.
- Use a separate, supervised procedure for enterprise, tenant-bound or OIDC-scoped operations and for SQL Server or Oracle. SQLite and PostgreSQL keep their [native Go procedures](GO.md).

**The copy is not encrypted by this command.** Setting `KIMEPOP_BACKUP_KEY` refuses the operation. Use approved encrypted storage and retain all separate field keys needed by the service. Never copy login details, connection strings or key material into commands, logs or recovery receipts.

## Capture a recovery point

Check the current migration history before capture. For an unversioned service, first follow the normal reviewed migration process for establishing a baseline. Keep an independent backup before changing its schema. The managed checks require matching source and applied revisions. The reader supports up to 512 revisions, 4 MiB per revision, 16 MiB across the chain and 1,024 stored migration events.

Set `KIMEPOP_BACKUP_PATH` to a new file in private storage outside the service. Use a source account with read access and the provider privileges needed to dump that database.

```sh
kimepop-go migrate verify
kimepop-go backup --dry-run
kimepop-go backup
```

`kimepop-go migrate backup` is the same operation. The preview checks the source, applied history and unused filename without writing an archive. It does not run the native utility. Capture checks history before and after the dump and publishes a new private file without replacing an existing file.

Keep the successful receipt's `sha256` separately in a trusted record. It covers both the raw dump and its source binding. The binding includes the canonical service folder, runtime, driver, server, database and revision chain. Moving the service or changing the active source or revisions can prevent recovery. Keep the matching source and service location available. This CLI format is separate from the GUI's private snapshot inventory.

## Preview and restore

Keep `KIMEPOP_BACKUP_PATH` pointed at the archive. Use the same service directory and source database with an approved recovery identity. It needs to read the source history and create, write and read the new destination. Use a fresh name beginning with a letter and containing up to 46 letters, digits and underscores. Set `TRUSTED_SHA256` from the independently retained digest in lowercase.

```sh
kimepop-go restore recovery_copy "$TRUSTED_SHA256" --dry-run
kimepop-go restore recovery_copy "$TRUSTED_SHA256"
```

The preview checks the binding, checksum, source history and destination availability. Creation privileges and native tool success remain unconfirmed until the real operation. Confirm the destination with the database administrator. The command rechecks the archive and source, reserves the new name, restores the native data and compares the copy's actual migration history before issuing a receipt. An existing destination is never replaced.

If the command is interrupted or reports an unconfirmed outcome, **inspect the named database and private staging directory before retrying**. The destination may already exist or contain partial data. Keep it isolated for investigation. Choose a new, confirmed-unused name for any approved retry.

## Verify and roll back

With a separate application account restricted to the copy, set `DATABASE_URL` only in an isolated verification process. Run `kimepop-go migrate verify` and check representative records, access restrictions, attachments and encrypted fields. Keep delivery workers and external integrations disabled. Restored migration history alone cannot establish application correctness.

No automatic switch or deletion occurs. If the rehearsal fails, leave the original in service and retain the failed copy for review. If a separately approved cutover must be reversed, pause writers, account for changes since the switch, restore the previous connection through normal configuration control, verify the original service and resume only after approval. Handle disposal under the database owner's retention policy.
