# Schedule only an explicit expiry

This decision concerns the generated deadline worker, the protected status route
and the console. Time limits on reviews remain advisory to the worker. A missed
vote, extension or decision can never approve, reject, sign, release or compensate
a record.

## Scope

An operator may enable a single timer on a dedicated, simple record module. The
author chooses an initial state and the sole terminal destination `expired`.
One guard specifies a wait, a finite end, and the exact module expiry permission.
The service must be single-tenant, use signed service tokens and expose its own
HTTPS endpoint under an operator-pinned trust root. The timer cannot be combined
with a privileged action, relationship, sensitive field, delegated task or human
decision on the same module. Schedules without this option retain their existing
behavior.

## Boundary

A direct database update would bypass current permissions, lifecycle rules,
concurrency checks and atomic history. Instead the worker submits a versioned
request to the service's own generated status route. An operator supplies a
short-lived service credential with only the two necessary grants. The worker
never issues credentials. A request proof binds the active job lease to one
record and revision. The service checks the normal authentication, the signed
actor and exact grants, the stored job under the write lock, the workflow
fingerprint and time window before committing a normal status change.

A failed or lost reply can leave an earlier item committed. Retry scans the
current state. A terminal record cannot transition a second time. The worker
reports only counts. The API audit is the record of individual changes. A
subscription or hook can still have effects outside that local transaction.
Review those integrations before enabling expiry.

## Rollback

Pause the console loop and stop any standalone worker. Revoke the credential,
cancel outstanding jobs, wait for in-flight calls and inspect history. Cancel
cannot undo committed changes. Retire the old schedule version before applying
a reviewed source change. Reconcile already expired records under a separate
business procedure. Never recreate approvals or reverse external delivery
automatically.
