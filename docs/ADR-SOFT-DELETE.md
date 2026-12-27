# Decision record · Recoverable removal of business records

24 December 2026 · Accepted for explicitly enabled business modules with no status or a reversible status

## Compatibility constraints

The archive command changes the active record set, enforces references and
permissions, and participates in the transactional audit and delivery paths.
Some generated Node.js services preserve their authored controllers and use
cases through upgrades. Their archive validator discards extra input next
to a valid reason. A separate boolean could therefore turn a request to move
a record to trash into an ordinary archive on a prior service. Restoring an
archived workflow also resets its status. That could silently change an
approval or number lifecycle for someone expecting a reversible removal.

## Decision

Offer a separate **Move to trash** choice for explicitly enabled application
modules. Use the existing single-record archive permission, version checks,
scope and archive dependency rules. Require a distinct non-empty
`trashReason` instead of the ordinary `reason` in that command. An old
handler requiring `reason` must refuse the request. Keep regular archives,
bulk actions and permanent DELETE unchanged. Never interpret reason text or
automatically delete records.

Keep a versioned removal marker in server-managed record metadata. An active
list excludes those records. Authorized readers can identify them in the
existing archived view. Existing restore permission and revision checks
control recovery. Restore must clear the marker, keep the same identity and
preserve unrelated metadata. Retain the existing archive and restore
delivery contracts and distinguish recoverable removal in the audit.

Support simple status lists when every transition is permitted. A record in
trash keeps its previous status, including after restart. An ordinary archive
still resets to the initial status on restore. Exclude an explicit archived
status, managed states, restricted transitions, approval policies, managed
numbering, custom actions, authored storage and IAM. Require read, archive
and restore routes. Require an updated
runtime and reviewed generated handlers. Preserve authored files and stop
if the required handler behavior cannot be verified. The CLI checks this
before writing a new module specification, even when the project already
supports moving stateless records to trash.

## Using it

In **API endpoints**, choose **Edit endpoints**, enable **Allow moving
records to trash** and review the change. An existing project may need
**Upgrade framework** before applying it. The generated Go and Node.js
module option is `softDelete: true`. For example, a new CLI module can
use `--module-options '{"softDelete":true}'`. Regenerate and restart the
service after review.

In **Records**, open an active row, choose **Move to trash** and review
the record ID and reason before submitting. The same row is marked **In
trash** among archived records. **Restore from trash** requires the
existing restore grant. An ordinary **Archive record** keeps its original
meaning, even if its reason mentions trash. Missing grants, stale revisions
and protected references still stop the change.

The supported use case is a top-level module using the standard document
store and handlers. Keep workflow and numbered records, nested modules,
file management, custom record scopes, existing tables and identity
records on their existing paths. This decision adds no automatic retention
period, purge or bulk trash operation. Permanent deletion remains
irreversible. The console blocks turning off the option on an existing
project because it cannot certify every outstanding record.

## Rollback

Before enabling, back up the source, generated service and database together.
Test a restore on a private target. To disable, stop new removal requests,
review the archived view under the correct tenant and restore any trashed
records with their original identities. Reconcile audit and delivery receipts
before reverting the option and regenerated runtime together. A prior service
can display a trashed record as archived, so reconcile outstanding records
before switching versions. If the scope or count is uncertain, keep the
current reader available and validate a paired recovery in isolation.
