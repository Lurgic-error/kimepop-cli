# Decision record · Qualified reviewer claims

24 December 2026 · Accepted for explicitly enabled review steps

## Context

Approvals belong to the service that owns a record. A reviewer can work through
embedded IAM, a linked issuer or an external provider. None allows a service to
infer another person's current eligibility from a directory entry. Temporary
roles change access across a time window. They cannot route one approval.
Cross-service directory reads and arbitrary assignee IDs would also let a
caller nominate a person outside the applicable record or tenant.

## Decision

Use the existing authenticated status command, transaction, record revision,
workflow fingerprint and audit. A sequential guard with reviewer groups may
set `claimMinutes` to an integer from 1 to 1,440. Omitting it keeps the original
voting rules. Use a higher policy version when enabling or disabling this on
an existing transition. A service must support the new policy before enabling it.

The next unfilled vote is one slot. Its candidate requests it under their own
account. A separate coordinator can assign the slot to that request. While a
reviewer holds the slot, another qualified person may request it. The existing
assignment remains effective until an explicit reassignment, release, expiry
or vote. Declining a request leaves an existing assignment alone. Requests and
assignments expire against server UTC. Routing does not extend the original
request deadline or reset the workflow clock. Expiry confers no authority.
The new assignee must qualify again when voting. A changed or revoked grant
cannot be replaced by an assignment.

Require a live session at request authentication. Embedded IAM must use
account policy. A standalone consumer checks the session with its configured
issuer or private console bridge before the business transaction. Permissions
are restricted to the signed and currently granted intersection. A token,
role name or workflow flag alone does not establish that check. The issuer
and consumer have separate transactions. A grant change affects subsequent
requests and cannot undo a transaction already authorized in flight.

An earlier alternative accepted self-contained JWT grants until token
expiry. A local integration test removed the business grant after assignment
and demonstrated a stale vote on the Go issuer and Node.js consumer pairing.
The decision now requires a checked IAM session even on the standalone
service. External OIDC profiles reserve the workflow namespace and cannot
provide coordinator authority. Existing transitions without assignment
retain their original identity requirements.

Each routing operation sends `reviewTask` with only `action` and `to`, a
reviewed `version` and a short, non-sensitive case reference in `reason`.
The base actions are `request`, `assign`, `reassign`, `decline` and `release`.
Routing commands omit `status` so a legacy status controller cannot interpret
them as votes. A vote uses the ordinary status body and the reviewed version.
No client supplies an applicant, coordinator, group, clock, duration or history.

Use the authenticated principal, service permissions, tenant, record access,
original maker and editor, stored facts, group threshold and time rules on the
server. Require independent verified humans. Applicants and voters need the
exact current reviewer grant. Coordinators need the exact `workflow:assign`
grant, independent of normal route authorization. An active coordinator may
neither apply nor vote. Past coordinators stay ineligible across later slots,
even after a grant change. A previous voter cannot route a task. No workflow
grant is assigned to a default account.

Store record-scoped actor digests alongside the existing pending vote history.
Bound the number of distinct coordinators. Store no tokens or directory data.
An accepted routing command advances the version once and appends one distinct
audit event in the same transaction. It preserves the business editor, votes,
status, entry time and reservations. It publishes no ordinary update or
status-change integration. One accepted vote consumes the slot and clears any
outstanding request for it. Completing the quorum or taking a separately
allowed return clears the pending decision. Neither archive nor deletion can
stand in for a decision.

## Optional temporary delegation

A sequential guard may also set `delegateMinutes` between 1 and
`claimMinutes`. The original reviewer can offer the current vote to the
person who has already requested it. A separate coordinator with the exact
assignment grant must approve the offer. The reviewer can withdraw or reclaim
it, and a coordinator can revoke it. These are four additional commands,
`delegate`, `approveDelegation`, `reclaim` and `revokeDelegation`.

The service keeps the original assignment in place. An offer consumes the
pending request and stores its record-scoped actor digest and reference,
the holder’s reference, an expiry and, once accepted, the coordinator’s
reference. While the offer is pending the original reviewer retains the vote.
After approval only the applicant may vote. Both must qualify on their own
requests. A second offer, chained delegation or permanent reassignment must
wait for resolution. The service does not contact a directory, create a role
or accept an arbitrary target ID.

The earliest of the following instants ends the transfer.

* The offer time plus the configured number of elapsed minutes
* The request’s original expiry
* The assignment’s original expiry
* The workflow deadline, including any business calendar

Coordinator approval never extends the window. Escalation after a deadline
does not reopen a delegation. Withdrawal, revocation or expiry restores the
original holder only while the original assignment remains active. A holder
without current rights cannot cast a vote. A later change in membership is
checked on the next request by that account. An operator can independently
revoke a delegation without waiting for either reviewer.

Each accepted command emits a distinct event. The last explicit withdrawal
or revocation carries its own timestamp and case reference. Expiry is a time
check, with no background write or invented actor. Voting consumes the
single slot. Requiring the new runtime in generated modules prevents earlier
cores from interpreting an active delegation as an ordinary assignment.

## Consequences and rollback

This flow needs at least two qualified people apart from the maker and editor,
and a new request after expiration.
The Records review filter covers the authorized page. Task inbox reads up to
four authorized pages per batch within one service, account and module.
This avoids storing a second copy of work or making cross-service reads. The
register cannot infer provider state,
preapprove a candidate or schedule automatic decisions. The application
rejects old revisions, mismatched policies and unauthorized or conflicting
commands. If a reply is lost, inspect its original receipt and reload the
record before another action.

Before upgrading, stop writes, back up both service source and data and review
the upgrade preview. Reconcile authored handlers before enabling claims.
Resolve unfinished work on the policy that created it. For rollback, restore
the matching service and database checkpoint, or explicitly migrate eligible
records to a higher policy version without claims. Do not erase pending votes,
assignment history or audit rows to force a downgrade.
