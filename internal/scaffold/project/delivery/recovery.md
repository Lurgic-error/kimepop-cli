# Service recovery drill

1. Quiesce writes, external file publication and outbound workers. Record UTC,
   the exact source and migration revisions, independent audit checkpoint,
   object-store versions and the receiver ledger. Reserve separate credentials
   for each service. Never copy secrets into the manifest.
2. Use the matching CLI and PostgreSQL clients. Set KIMEPOP_BACKUP_KEY from
   a protected source to a fresh base64-encoded 32-byte key and BACKUP_DIR
   to a private directory on an encrypted volume. Run sh deploy/backup.sh.
   For scheduled snapshots install backup.service and backup.timer after
   reviewing the paths and service account. Keep the key and trusted archive
   digest separately. The CLI uses private temporary plaintext during staging.
3. Restore only into an isolated environment with egress disabled. Supply the
   original key, service scope and KIMEPOP_BACKUP_PATH. Run kimepop-go restore
   NEW_TARGET TRUSTED_SHA256 with a fresh database name or SQLite path. Run
   kimepop-go migrate verify against the restored service. Check access grants,
   audit checkpoint, file digests and externally stored object references.
4. For PostgreSQL point-in-time recovery use a physical base backup taken
   before the target and continuous WAL archives. A logical dump cannot be
   used here. Mount the archive read-only at /archive. Run sh deploy/pitr.sh
   with a UTC target such as 2026-01-01T00:00:00Z. Review the emitted settings
   before appending to postgresql.auto.conf in a fresh isolated copy. Create
   recovery.signal and start the isolated cluster with hot standby enabled.
   Verify replay has paused at the intended record before any promotion.
5. Repeat for every participating service at a coordinated cutoff. Compare
   receiver receipts and restored outbox IDs. Replay only missing messages
   through idempotent consumers. Record recoveryMillis plus verification time,
   actual data loss, missing objects and discrepancies. Require service-owner
   approval before routing traffic. Keep the old deployment and data isolated
   for rollback. Abort on a mismatch and retain the original immutable copies.
