# Registered workflow commands and delivery

Use [workspace import](REGISTER-WORKSPACES.md) on an approved register
package. A strict PostgreSQL Go owner with a policy for each workflow gets
`registerWorkflow` enabled in the imported manifest. An existing project
can opt in through a fresh import and reviewed workspace sync. Preserve the
old source and review generated dependency and SQL changes before applying.
A project with no broker grants needs no NATS dependency.

## Contract

The generator uses the optional Routes column `Workflow` or an unambiguous
`<workflow ID>_` operation prefix. The six protected JSON actions are
`create`, `revise`, `submit`, `return`, `assess` and `record`. Require an
idempotency key on every command. Updates require one object path parameter
and a strong quoted decimal If-Match version. Other operations stay with
the owner. The generator does not interpret arbitrary business prose.

For each workflow supply `rights` mapping role names to action lists,
`outcomes` for recording, `requiresSeparateSigner` and the data `class`.
The generated application checks role eligibility and a current, scoped
human grant. Creation starts a draft. Only its maker may revise or submit.
An independent reviewer can return a submitted draft for revision or assess
it. Recording requires assessment and a listed outcome. The maker cannot
record. Where required, the signer must also differ from the reviewer.
Each successful change advances the version once.

## Bind a command

1. Review the embedded `internal/adapters/commands/schema.sql` as an owner
   migration. `commands.Install(ctx, db)` installs the supporting tables in
   a fresh database. Separately migrate the domain tables. Keep DDL away
   from workers and HTTP identities.
2. In the composition root construct `commands.Store{DB: db, Tenant: tenant}`
   with the owner's primary SQL connection and a trusted tenant. Supply
   verified actor fields `userId`, `tenantId` and `principalType` equal to
   `human`. Use the protected contract router and explicitly bind only
   reviewed operations in `contract_handlers.go`.

   ```go
   handlers["Ticket_submit"] = owner.Bind("Ticket_submit", prepareSubmission)
   ```

3. Implement `commands.Prepare` for the operation. Decode through the
   generated client API, map money and quantities to exact domain units,
   and obtain fresh authority for this principal, office, assignment,
   purpose, object, action, audience, expected version, digest, outcome
   and approved route. Check the policy version, classification, expiry,
   holds and delegation. Use a stable object ID across create retries.
   Never accept a grant or a clearance flag supplied by the client.
4. Return a mutation using the supplied `commands.Unit` for every local
   write. Recheck holds, revision and any locally mirrored revocations in
   the transaction. Return only a safe response matching the typed contract.
   For a local transfer write the permitted target projection in this unit.
   For an external transfer return a `commands.Referral` with approved
   revision, content hash, projection, basis and expiry. Each effect
   supports one broker route. The owner decides when to transfer.

The adapter serializes a tenant's retries of one key, locks the current
record, and commits the domain mutation, state, audit, response receipt and
optional outbox entry together. The command receipt stores exact response
bytes. Apply owner retention, encryption and read controls. Repeating an
identical authorized request returns the stored response. Reusing its key
for a different request conflicts. After an uncertain commit retry with
the same key and payload. Keep remote calls and irreversible side effects
out of transaction callbacks.

## Wire JetStream

Use a tenant-isolated account, authenticated TLS and distinct service
credentials. Configure a file-backed stream covering the exact subjects
in `deploy/broker-grants.json` with retention sufficient for outages and
a duplicate window covering normal retries. Review replication, quotas and
retention with the operator. Provision each durable with a separate
administrative connection before starting a worker.

```go
for _, topic := range commands.Incoming() {
    if err := admin.Provision(ctx, topic); err != nil {
        return err
    }
}
worker := commands.JetStream{Store: owner, Client: client, Stream: stream}
return worker.Run(ctx, commands.Incoming(), review, report)
```

Limit each worker to its own publish subjects, reply inbox prefix and
durable info, pull and acknowledgment subjects. The sender headers are
consistency checks. The broker must enforce publisher identity. Validate
the source, basis, scope, expiry and projection before returning a local
intake. Return an explicit disposition. Never treat delivery as human
approval. Callbacks must be concurrency safe. Report sanitized categories
and counts only.

A worker leases one pending outbox row per dispatch, awaits a durable
publish acknowledgment and pulls from each selected subject. Inbox
deduplication, intake and reply enqueue share one local transaction.
Conflicting or malformed messages leave a quarantine digest. Transient
failures back off with jitter. A durable consumer acknowledges after
commit or persistent quarantine. Match a receipt to the original event,
revision, route, object, version, correlation and content hash.

## Reconcile and roll back

Monitor pending age, failed attempts, quarantine counts, stream backlog
and durable lag per tenant. Investigate exhausted deliveries after eight
attempts. An authorized operator may call `Store.Redrive(ctx, eventID,
cutoff)` after reconciling the receiver. Use a past cutoff for overdue
published referrals and allow the broker duplicate window to elapse
before reissuing. Identity remains stable. A repeated valid referral can
requeue the existing receipt. A confirmed disposition cannot be reopened.
Recover quarantined messages from the authorized stream or source after
review. The digest alone cannot reconstruct a payload.

Stop writes and workers before reverting a release. Preserve the matching
database snapshot, command receipts, inbox, outbox and durable positions.
Restore the reviewed source and compatible migrations together, reconcile
unsettled transfers by ID and resume from the preserved durable. Never
replay all commands or drop deduplication records as a rollback step.
