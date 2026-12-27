# Safely retry an individual write

When a service commits a change but the client loses the response, a second
create can add a duplicate record. A **retry receipt** lets the same caller
recover the current, authorized result of that write during a limited window.
One transaction stores the business change, its audit and the receipt. A
replay does not publish a second business event.

## Enable the retry window

1. Open the target module’s **Endpoints** and choose **Edit endpoints**.
2. Enable **Find** and at least one of **Create** and **Update**. Enter
   **Create and update replay window in seconds**, from 1 to 2,592,000.
   Choose a window longer than the client’s maximum retry period.
3. Choose **Review endpoints** and **Apply endpoints**. This updates the
   design. Generate the project or review and apply its source changes.
   Check the generated operation for the optional `Idempotency-Key` header
   and `x-replay-seconds` before enabling retries in clients.

On the CLI use `--module-options '{"idempotencySeconds":900}'` when adding a
module, or set the integer `idempotencySeconds` in its source spec. The design
stores the option under `behavior`. Omit it to leave new modules disabled.

| Operation | Go | Node.js |
| --- | --- | --- |
| Individual JSON create (POST) and update (PATCH) | SQLite, PostgreSQL, MySQL and MongoDB | SQLite, PostgreSQL, MySQL and MongoDB |
| Eligible synchronous, transactional record action | Separate `replaySeconds` from 1 to 86,400 in **Actions** | Unavailable |
| IAM, uploads, bulk, archive, delete, built-in, asynchronous, consent or delegated actions | Outside the retry contract | Outside the retry contract |

The action window in Go applies only to a custom action that changes state
or assigns values. It is independent of the module window. Use MongoDB with
transactions enabled. The Go SQL Server and Oracle profiles do not offer this
feature.

Node.js uses the generated, authenticated Find path to check whether the caller
can still read the result. If the project replaces the standard authorizer or
adds custom Find middleware, keyed requests are refused. Review the custom
authorization flow before enabling retries. Inbound service-link deliveries
have their own receipt contract.

## Recover an interrupted request

Generate a fresh, unguessable key for each intended write. Send exactly one
`Idempotency-Key` header with a nonempty value up to 200 bytes. Avoid commas.
Send it on the **first** attempt. Requests without a key keep the usual
write behavior. Keep keys out of logs, tickets and examples containing real
requests.

If a response is lost, retry only during the configured window with the same
key, authorized caller, tenant, purpose, path, query and JSON input. Keep the
same update preconditions. The service stores digests and a result identifier
in its private receipt store. It checks the current read and action grants
and the current record before returning a result. Node.js also requires the
same effective grants. A changed request or stale result can return 409.
If permissions changed or the record is unavailable, reconcile it with an
authorized operator. Never switch to a fresh key just to bypass a refusal.

**After expiry, the same key can perform a new write**, even if the expired
receipt still exists. Cleanup is housekeeping, separate from the retry policy.

## Review expired receipts

On a saved standalone project with retry protection enabled, select the
dedicated project database in **Connections**. Stop conflicting work and
check the selected database. Open **Migrations & backfills** and choose
**Review receipts**. The first view shows active and expired totals only.
PostgreSQL connections with read-only access can inspect the totals. They
cannot approve removal. A missing grant, incompatible CLI, scoped deployment
or unavailable database can prevent review.

To remove only the expired set, choose **Review removal**. Check the project,
connection, driver, database and exact number, then choose **Remove N receipts**.
The backend checks the source revision, connection and reviewed selection
again. If they changed, start with a fresh preview. Active receipts, business
records and audit history stay in place. There is no undo for removed receipts.

If a response is lost, choose **Check status**. Reopening the same project in
the same tab can recover the attempt. If its outcome remains unknown, open
**Migration history**, find the original review and reconcile database counts
before further maintenance. A status check never sends another deletion.

From the project root, use the CLI matching the service. Run the count or
preview command first. Only run the final command after confirming the target
and expired count. Substitute the exact review code from that preview.

```sh
kimepop-go migrate receipts
kimepop-go migrate prune-receipts --preview
kimepop-go migrate prune-receipts --approve REVIEW_CODE
```

```sh
kimepop migrate receipts
kimepop migrate prune-receipts --preview
kimepop migrate prune-receipts --approve REVIEW_CODE
```

**Go retains immediate cleanup for the legacy command without flags.**
Node.js defaults to preview. Always specify `--preview` for a read-only,
portable review. The code identifies the reviewed selection. Database and
operator permissions still apply. Go MySQL and MongoDB maintenance scans the
service receipt collection in one transaction. Schedule reviews for a quiet
period on busy or large services.

## Upgrade and rollback

Older generated repositories may lack transactional receipt support. Back up
the source and database, review the framework upgrade separately and resolve
authored-code conflicts before enabling the setting. Regenerate, apply any
reviewed schema changes and test against an isolated copy. Generation rejects
incompatible managed writers. Review existing clients before changing their
window. The GUI prevents shortening an installed module window.

To roll back, stop new keyed requests and reconcile in-flight attempts. Keep
a compatible service and active receipts available through the last promised
retry window. Stop writers before restoring a matching source and database
snapshot. Confirm record, audit and receipt counts before resuming traffic.
Reverting to an older writer that ignores keys while retries are active can
create duplicate changes.

The generated service checks live in [resource-replay.cjs](../tests/resource-replay.cjs)
and [node-replay.cjs](../tests/node-replay.cjs). The [host](../tests/receipt-maintenance.cjs),
[endpoint editor](../tests/browser/resource-replay.cjs) and
[cleanup](../tests/browser/receipt-maintenance.cjs) checks exercise the console.
