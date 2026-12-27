# Workflow policies and business rules

The generated Node.js and Go services evaluate a module's policy during a write. The browser can also test a rule without submitting it to a service. These are two distinct results. A successful simulation grants no permission and makes no record changes.

## Try the editor

1. Select a project and module with public fields. Open **Rules**, or use `?view=rules&module=product` in the sample design. Choose **Add rule**. For an inventory example, use `inStock`, select `stock`, choose **Greater than** and enter `0`. Add a second condition requiring a name. Review, then save.
2. Choose **Test rule inStock**. Run the sample with stock 0 and 2. The result explains the evaluated conditions. Closing the simulation discards sample inputs.
3. Open **Workflow**, or use `?view=workflow&module=product`. Drag between statuses or press Enter on a source and choose a destination. Attach the saved rule, choose any evidence fields and permissions, then review the transition. The original transition editor and keyboard graph remain available.
4. For decisions with several reviewers, add distinct grant names and positive vote counts. Sequential groups fill in declaration order. Parallel groups accept eligible votes in either order. A person may vote only once in a review. The record stays in the original status until the last required vote. Ordinary updates are blocked during the review.
5. **Policy v…** configures UTC weekdays, holidays and migration from an earlier version. Earliest and latest times are checked on the actual request. A late decision needs the exact escalation grant when configured. No background task sends reminders or approves overdue work.
6. Save the design or review and apply source changes in an existing project. Existing applications need a current generated core. Regenerate and restart the service before exercising new policies. A source update never performs a database migration or changes an existing decision.

Use **Add decision table** to choose one or two public scalar fields, then add up to 50 combinations with explicit allow or deny results. Every value in a row must match. Missing inputs and unlisted combinations deny the request. Incomplete cases and duplicate combinations such as integer `00` and `0` stop review. **Edit conditions** opens an allow-only table in the general editor. Tables with explicit denials retain their decision rows.

To configure late reviews and count overdue records, follow
[Workflow deadlines and scheduled checks](PLATFORM-DEADLINES.md).

### Find conflicting conditions

Try **At least** 5 and **Less than** 5 on the same integer field in an
**All conditions** group. The editor names the field and the two
conditions. **Show condition** returns to the input. Change the upper
limit to 6 and the warning clears. You can still save an intentional
restriction after review.

The editor checks fixed comparisons, presence, nested groups and negation.
It distinguishes a rule that can never pass from one with an unreachable
alternative. It also checks the rules marked **Validate every write**
together, including their effective dates. Review a copied rule or a
transition to see conflicts before applying it.

Use **Compare with** to select another field. For example, a quantity
cannot exceed a limit if another condition also requires the limit to
equal or exceed that quantity. The editor checks both directions, including
negated comparisons. It also checks a field compared with itself and
contradictory **Before now** and **After now** conditions on the same date.
The service uses one clock reading per command.

The check uses local declarations and inspects at most 32 combinations.
For calculations, chains involving three or more fields, or larger groups,
use **Test rule** with representative inputs. A missing comparison value
stays unknown even under **NOT**. Decision tables have their own checks.
Warnings do not change saved rules, permissions or service behavior.

### Check a linked record’s status

Choose **Rules → Add rule** in a Go or Node.js business module. Under
**Field**, choose **Related prior status** for a checked reference called
`prior`. Choose **Equals** and enter a declared status such as `submitted`.
Review and save the rule. Attach it to the transition that needs it, or
choose **Validate every write** to check every covered save. To allow an
optional link, combine **Is absent** and the expected status with **Any**.

Both generators accept the operand `@related.prior.status` in a rule.
The generated service rereads that target inside the write transaction,
including on commands that leave the link unchanged. The actor needs
the target’s read grant and record access. The simulation accepts a
fictional status and never requests a real target. A missing link can
satisfy **Is absent**. A linked record that is inaccessible, missing or
archived cannot. A denied lookup does not disclose the target’s status.

Use a public, scalar, checked reference to a local business module.
In Node.js use top-level modules, enable **Find** and define the target
statuses. Parent-scoped records, copied fields, hierarchy links, arrays,
polymorphic links and external services cannot supply this Node.js operand.
The rule stores neither the linked record nor a copy of its status.
The decision concerns the transaction’s view of that record. Later changes
to the target do not retroactively change earlier decisions.

On an older service, review the runtime upgrade and regenerate before
enabling this rule. Preserve any local policies during review. To withdraw
it, review a new policy version with the guard removed or replaced before
rolling back the runtime. Retain the earlier service and its matching
database backup until the policy version and pending decisions are reconciled.

### Reuse a rule within a service

Open **Rules** on the destination module. **Copy rule** appears when an active sibling module in that service has a public policy. Select the source, choose a unique local ID and map each input to a distinct compatible public field. The editor checks arrays, exact precision and scale, and enum declarations. Review the source, destination and each mapping before saving.

The new rule is an independent copy with its own ID. It preserves effective dates, groups, arithmetic and decision rows. The original module retains its tests, guards and write enforcement. The copy stays available until attached to a transition or explicitly enabled on writes. Editing an existing policy advances the service policy version, so review the migration impact below. Re-copying never overwrites a rule. Archived, identity, protected, ambiguous and foreign-service definitions are excluded.

### Share a version and review later changes

An active business module can share a definition with other active modules
in the same service. Publishing saves a snapshot in the current design.
It sends no network request and changes no consumer automatically.

1. In **Business rules → Shared rules**, choose **Publish version**. Check
   the rule, public inputs, constants, dates and decision rows. Select
   **Review publication**, then **Save version**. **History** shows older
   snapshots. Only new or changed definitions are offered.
2. On the receiving module, choose **Use published rule**. Pick the
   version, give the local rule a unique ID and map each input to a
   different compatible public field. Select **Review import** and
   **Save import**. Attach a guard or enable **Validate every write**
   locally if needed. Importing never enables enforcement on its own.
3. If the author publishes another version, **Review update** shows
   the current and proposed checks, local write behavior, affected
   transitions and saved scenarios. Cancel to stay pinned. **Apply
   version** changes only this copy. Rerun its saved cases before
   reviewing source changes and the policy migration.
4. **Detach** removes the version link after confirmation. It preserves
   the local definition, permissions and tests. Detach an edited copy
   before reusing a newer definition under that ID. If the publisher
   disappears, the service continues to use its own saved rule.

Publish only conditions that can be shared publicly within this service.
Keep sensitive values, calculated fields, actor and command context,
previous values and related records local. A snapshot retains the
original field names and signatures. Changing those source fields
requires a deliberate review of the retained history. Each module
supports up to 32 published versions and 32 pinned rules.

Both CLIs accept `ruleLibrary` beside `workflowPolicy` in
`--module-options`. Saved specifications keep the publications and pins.
Generated request handlers evaluate local rules without a remote lookup.
Use a current generator to edit these declarations. When an older host
cannot represent a policy, keep the original source and inspect the
proposed changes before upgrading. Restoring earlier behavior is a
reviewed policy change. Preserve prior versions and outstanding
approvals, then perform any required record migration.

### Save an expectation

**Test rule** remains an ephemeral simulation. Choose **Add scenario** to keep a case in the design, module declaration and generated tests. Use only fictional public data. Enter the rule, expected result and UTC time. Fill the typed inputs or enter JSON in **Fictional facts**. Leaving a typed input blank omits the key. JSON distinguishes `null`, `""` and `0`. Use at most 32 scenarios and 32 public fields per case. Enter a list of up to 32 typed items as JSON to exercise counts and sums. Nested lists, null items and protected inputs are excluded.

**Review scenario** shows the expected and observed results. Saving a mismatch intentionally creates a failing regression test. **Run scenarios** evaluates the current policy locally and displays the comparison trace. Results are recalculated on request. No requests are sent to an application. Editing fixtures alone preserves the policy version. A rule referenced by a saved case must be reassigned or its case removed before deletion.

Use **Expected reason** when the correct result alone would hide a mistake. For example, a table can deny a request through case 1 or because no case matched. Choose **Deny** and **Case 1 · Deny** to catch that difference in the editor and the generated test. Cases count from one in declaration order. Review the expectations after reordering a table. **Check outcome only** keeps the original behavior and omits the optional `expectedPath` from the saved scenario.

| Scenario reason | Saved `expectedPath` |
|---|---|
| Condition met or not met | `condition:true` or `condition:false` |
| Specific decision table row | `case:1`, `case:2` and so on |
| No matching case | `unmatched` |
| Missing or invalid input prevented a decision | `unknown` |
| Outside the rule's effective dates | `inactive` |

Older generated services may need a runtime upgrade before checking reasons. Review `kimepop-go upgrade --dry-run` or `kimepop upgrade --dry-run` on a copy, reconcile authored changes, then upgrade and regenerate. The reason is a test expectation. It does not change application decisions or add input values to the audit log.

After generation, run `go test ./internal/modules/... -run TestBusinessScenarios` or `npm test -- -t "Business scenarios"` in the service. Go emits `scenarios_gen_test.go`. Node.js adds cases to `tests/_generated/actions.test.js` and uses the same pure interpreter as the runtime. Neither embeds fixture values in the service definition. Removing the final case retires the generated assertions. Review and apply changes explicitly on an existing project, then regenerate and repeat the checks. A rule test alone evaluates the decision without sending a request or changing a record.

### Read the generated rule trace

Open a generated main service and choose **Business rules → Scenario
coverage → Rules only**. Review the local test scope and start the run.
Expand **Rule trace** for a saved case to compare its expected and
observed outcome and reason. A denial from the wrong decision row
can fail the test even when both rows deny the request.

Steps follow the declaration order of the individual comparisons inside
the rule, before applying negation. **Unknown** means the comparison
lacked a valid input. **Skipped** means the interpreter did not run
the comparison. For example, Go can stop evaluating an AND group
after a false comparison. Node.js may evaluate all comparisons in
the same group. A rule outside its effective dates skips every step.

**Failures only** narrows **Export results** to the visible checks.
The trace contains an outcome, a reason and ordered step results.
It omits field names, expressions, actual values, credentials and
worker output. It describes the generated test on fictional data.
It provides no authorization to read live decisions or audit records.
Older generated tests can report a result without a trace. Regenerate
with a current CLI and core to capture steps. If the declared rule
or its stored input types have changed, regenerate before testing.

### Test a command sequence

In **Rules → Edit scenario → Add HTTP request**, choose a command, a fictional actor, the expected response code and the status that should remain in storage. Save up to 16 steps. Include a denied step to verify that the record stays unchanged. Each sequence starts by creating one record with the scenario's public facts. Supply all required fields for creation. Rule tests use the saved test time. HTTP tests use the service clock.

Use a top-level business module in a SQLite or PostgreSQL service with creation enabled. Choose immediate record PATCH commands that take no request fields and have one destination. Checks use a new loopback server and temporary SQLite for each sequence, including those from a PostgreSQL project. PostgreSQL behavior needs a separate native service test. External services, IAM deployments, MySQL and MongoDB are outside this replay.

The **creator** and **reviewer** have module permissions. **Anonymous** has no identity. **Unassigned** has read access. On assignment-scoped records the reviewer gets the created record's assignment and the unassigned actor has module permissions without the assignment. These cases exercise service authorization with synthetic identities. Real directory integration requires separate testing.

Open the saved main service in the project builder. Choose **Scenario coverage**, a test target and **Run generated tests**. Review the scope before starting. Only run generated tests for trusted local projects. The runner checks the saved cases against the generated inputs before starting. If a case changed outside the builder, regenerate it first. The service command lines are `go test -count=1 ./internal/modules/... -run TestHTTPScenarios` and `npm test -- -t "HTTP scenarios"`. **Run scenarios** in the designer still performs only an in-memory rule preview. **Export results** includes just the displayed checks and observed request counts.

Node.js projects need the SQLite driver to replay HTTP requests. A newly generated PostgreSQL project includes it in development dependencies when these checks are enabled. In a project with an existing lockfile or an edited package manifest, review `npm install --save-dev better-sqlite3@^12.4.1` in the service, then reopen the project. Keep the package and lockfile together. After removing the final HTTP sequence, review whether other tests use the driver before removing it from a PostgreSQL development setup.

Use **Simulate** to try a review with fictional record values. Run it again with the same reviewer to check for duplicate votes. **Next reviewer** selects a new fictional person and clears their reason. Check their grants before running the next vote. Editing the record or its status entry time clears the review. **Reset sample votes** starts over. Closing the dialog discards the entire simulation.

## Scope and trust

- `workflowPolicy` in module options contains a version, reusable rule IDs, transition guards and optional calendar and migration settings. The spec and generated service carry the policy. Richer, protected or unsupported authored definitions stay in source. The GUI rejects edits to protected facts, malformed dates, duplicate guards, missing rule IDs, invalid transitions, wildcard grants, formula ownership conflicts and unusable voting endpoints.
- Group conditions with all, any and not. Rules support typed literal and field comparisons, presence, exact decimal arithmetic, array counts and sums, supplied UTC time comparisons and effective dates. Missing or invalid data cannot become affirmative evidence by negation. A named rule may be attached to several transitions or checked on every covered record write.
- The transition inspector can require a permission, a named role grant, an independent human, a fresh decision reason, stored fields, evidence and signature references. References assert presence only. They do not verify files or digital signatures.
- Ordinary endpoint permissions, project authorization and tenant scope remain in force. Review permission grants and `role:<name>` are matched exactly. A verified `principalType` of `human` or an exact trusted issuer attestation `workflow:human` is required for independence. A known machine principal cannot use the human grant, including when the application's actor projection omits its type. Do not issue the attestation to machines. Wildcards never substitute for these grants.
- The interpreter reads merged stored facts inside the existing write transaction. It uses server time, the authenticated principal and the stored owner and editor. A partial vote advances the record version once. A second vote by the same person, an unauthorized decision or a failing rule leaves the record unchanged. A formula metadata refresh preserves only the current command's private reason.
- Browser drafts and Node generation validate in `gui/web/domain.mjs`. Node and the simulation use `templates/core/utils/workflow-policy.mjs`. Go mirrors the typed rules in `internal/schema/workflow_policy.go` and `workflow_rules.go`. The transactional adapters are `templates/core/utils/workflow.js` and `internal/application/workflow_policy.go`.
- A regenerated Go module carrying a policy references `schema.RequireWorkflow`. An older core lacking the policy implementation fails the build, preventing a silent bypass. Review the core upgrade and authored changes, then build again. Node modules with a policy require the generated workflow adapter at load time.

## Limit late reviews

Open a transition guard, expand **Timing and escalation** and enter the
deadline in minutes. Without a late review permission the path closes at
the deadline. An exact additional business permission can allow late review.
To end that access, enter an **Extension limit** of 1 to 10,080 minutes.
The deadline plus the extension may be at most 527,040 minutes.
An existing late permission without a limit keeps its previous behavior.

For example, a guard with `"withinMinutes":30`, `"escalation":"claims:late"`
and `"escalationMinutes":60` allows a qualified reviewer 30 working minutes,
then requires the extra permission for another 60. After that the path
closes. The clock counts UTC minutes from entry into the source status.
Calendar exclusions pause it for whole days. An edit, partial vote, reminder
or reassignment cannot restart the clock. The extension leaves the original
notification time and any earlier assignment or delegation expiry intact.

Use **Simulate** to check both cutoffs. The task view reports UTC times
and the remaining whole minutes, rounded up at the displayed instant.
The service rechecks the actual clock and permissions when committing.
Only a reviewed policy change can alter the limit. It never grants a role.
On an older project, review a framework upgrade before enabling the cap.

## Route a vote to one qualified reviewer

**Workflow → Edit transition guard → Reviewers and approvals** supports
**Require an assigned reviewer** on sequential groups. Set the request
window in minutes. The same option in a module spec is `claimMinutes`.
The service needs the find and status endpoints. Parallel reviews keep
their original voting model.

### Prepare the service

1. Enable **Account policy** on the embedded or standalone IAM service.
   Restart it, connect the consumer to that issuer and sign in again.
   The console uses its private issuer connection. Outside the console,
   configure the consumer's supported `KIMEPOP_IAM_ORIGIN` and matching JWT
   issuer, audience, tenant and purpose. Keep databases separate.
2. Give applicants and coordinators record read and status access, the
   guard's required permissions, and the explicit human attestation
   `workflow:human`. Give only the coordinator `workflow:assign`. Give
   applicants the exact business grant of their group. Choose distinct people
   independent of the creator and editor. No default account receives
   these grants. Wildcards alone cannot route or vote.
3. For a standalone issuer use a business permission such as `review:finance`
   and leave **Authorized role** blank. Local `role:` attestations cannot
   cross this boundary. Keep the consumer permission catalogue and the
   issuer registry current. Review and regenerate both before enabling a
   change. Static JWTs, development identities and the current external OIDC
   profiles cannot authorize this mode.

For example, a reviewed guard can use the following settings.

```json
{
  "from": "submitted",
  "to": "approved",
  "permission": "claims:approve",
  "reason": true,
  "claimMinutes": 30,
  "reviewers": [{ "permission": "review:finance", "count": 1 }]
}
```

### Review a record

Open **Records → Review tasks**. This narrows the current authorized page.
Open one record and choose **Review task**. Check its current step, evidence,
required grants and progress. A reference indicates a supplied value. Verify
its underlying evidence independently.

The applicant chooses **Request assignment** and supplies a non-sensitive
case reference. An independent coordinator reviews the request and chooses
**Assign reviewer** or **Decline request**. For a handoff, a different
qualified person requests the occupied vote and the coordinator chooses
**Reassign reviewer**. The original holder may vote until the reassignment
is confirmed, the assignment expires or a coordinator releases it.
The service checks current access on every attempt. Routing never counts as a
vote. Successful votes consume that assignment and require a new request for
any remaining slot.

### Find and delegate a task

Open **Records → Task inbox** in the service and module that own the work.
You can also open **Task inbox** beside the saved module’s transition guards
in **Workflows**. The shortcut appears after assignment is saved to the service.
For example, the claim inbox is `?view=records&module=claim&queue=inbox`.
Sign in to that service first. A linked IAM issuer can authenticate the same
operator across services. Each service still checks its own tenant, purpose,
record visibility and grants. Changing the module or service requires a fresh
inbox, and this view never moves a record to another service.

The inbox shows steps available to your reviewer group, your waiting
requests, active assignments and work requiring your coordination. It reads
up to 200 visible records per batch. Search, counts and sorting apply to the
current batch. Use **Next batch** for more records. The inbox uses your
device time for guidance. Opening a record fetches its current version, and
the service checks its own clock and current permissions on each command.

To allow a temporary handoff, choose **Allow temporary delegation** under
**Require an assigned reviewer** and enter the maximum number of minutes.
In a spec, add `"delegateMinutes": 10` alongside `"claimMinutes": 30`. The
limit must be a positive whole number at most equal to the assignment window.
For an existing service review the runtime upgrade, increase the policy
version and follow [Changing a live policy](#changing-a-live-policy).

1. A second qualified person chooses **Request assignment** on the same record.
2. The holder checks the request reference, chooses **Delegate vote**, enters
   a new case reference and confirms one record.
3. An independent person with `workflow:assign` reviews both references and
   chooses **Approve delegation**. Until this confirmation only the original
   holder may vote. A permanent **Reassign reviewer** has a different effect.
   It replaces the original assignment.
4. The applicant can now use **Record vote** with their own permissions. The
   holder can use **Reclaim vote** and the coordinator can use **Revoke
   delegation** before the vote. These actions also cancel a pending offer.
   The original assignment and deadline never extend.

The offer ends at the earliest of its own limit, either person’s original
expiry or the workflow deadline. A late escalation cannot extend it. No vote
or permission is granted by routing, and a recipient cannot delegate onward.
The API commands are `delegate`, `approveDelegation`, `reclaim` and
`revokeDelegation` using the same body shape below. Always read the latest
version. If a reply is lost, use **Check status** and refresh the record
before starting another action.

**Review history** appears on records with an authorized history endpoint.
Enable record history in Go’s endpoint settings. A managed Node.js service
requires `console:audit` alongside access to the record. The drawer filters
the latest visible service events to show routing, votes and status changes.
It cannot disclose other people’s account data or grant access to hidden
records. See the [assignment decision record](ADR-REVIEWER-CLAIMS.md).

Both generated OpenAPI documents distinguish these commands. Send a PATCH to
the record status endpoint with the reviewed record version. For example, to
request the vote on revision 2 of a submitted claim, send the following body.

```json
{ "reviewTask": { "action": "request", "to": "approved" }, "version": 2, "reason": "Case.47" }
```

Use `assign`, `reassign`, `release` or `decline` with a fresh revision to
coordinate a request. A vote uses the ordinary status body, for example
`{"status":"approved","version":4,"reason":"Evidence reviewed"}`.
Use the version returned by the service. A stale submission leaves the
previous decision intact. After a lost response use **Check status** and
inspect the latest record before attempting another action. See the
[reviewer decision record](ADR-REVIEWER-CLAIMS.md) for expiry, role changes
and rollback.

## Return work, cancel or reopen

In **Workflow**, add an explicit edge, open its transition guard and choose
**Decision type**. Put a short instruction in **Public guidance**. Everyone
who can read the record may see this line, so leave out private details.
Give each decision a specific business permission, such as `claims:reject`.
Standard transitions still work without any of these options.

| Decision | Eligible actor and evidence |
| --- | --- |
| Reject | An independent reviewer returns the record for correction. |
| Resubmit | The creator returns it to the prior status after a matching rejection or withdrawal. Corrections preserve the previous decision reference. |
| Withdraw | The creator takes a submission back. |
| Cancel | An independent reviewer ends this round. |
| Reopen | A different, independent reviewer reopens a nonfinal closed status after a completed decision. Keep terminal statuses final. |

For example, declare `submitted → returned` and `returned → submitted`.
Give the first guard `"decision":"reject"`, `"permission":"claims:reject"`,
`"reason":true` and `"independent":true`. Give the second guard
`"decision":"resubmit"`, `"permission":"claims:resubmit"` and `"reason":true`.
Keep any existing evidence, role and rule checks. A named decision is a
single explicit human step. Put a quorum or reassignment on a separate edge.
These same guard keys work in `workflowPolicy.guards` in the CLI module options.

Use live account verification. A reviewer needs `workflow:human`, the exact
decision permission, read and status access to this record and any additional
guard permissions. A role wildcard or an unattended service identity cannot
stand in for that person. A prior voter or routing coordinator cannot make
an independent exit during the same review.

Open **Task inbox** in Workflow or Records and select **Review task**.
Review the earlier reference and guidance. Enter a case reference of 3–80
characters, beginning with a letter or digit and using letters, digits,
underscores, dots, slashes or hyphens. Confirm the exact record, version
and status. The status request carries only the destination, version and
reference as `reason`. The audit and decision receipt are written together.
A lost response needs **Check status** before another decision.

For modules with named decisions, restoring an archived record keeps its
pre-archive state, clock and receipt. Restore cannot reopen a cancelled
case. Review older archived records without a saved prior state separately.
Before enabling this feature on a generated service, preview its upgrade
and review the policy version and any record migrations below.

## Recover a failed local step

In **Workflow** open **Add recovery**. Choose the starting status and
enter the status reached by the step and the status for a confirmed failure.
You can add new statuses here. Existing checks stay in place. Review the three
exact business permissions and the three new protected transitions together.
After generation, grant each permission in IAM. Use separate people with
live sign-in, record read and status access. The record creator and last
editor cannot perform these decisions.

For example, a team can reserve a local resource and release it after
confirmed failure. With `available` as the initial status, declare
`available → reserved`, `reserved → failed` and `failed → available`.
The CLI uses these same entries in `workflowPolicy.guards`.

```json
[
  { "from": "available", "to": "reserved", "decision": "perform", "permission": "claims:perform", "independent": true, "reason": true },
  { "from": "reserved", "to": "failed", "decision": "reportFailure", "permission": "claims:reportFailure", "independent": true, "reason": true },
  { "from": "failed", "to": "available", "decision": "compensate", "permission": "claims:compensate", "independent": true, "reason": true }
]
```

1. Select **Perform step** in **Records → Task inbox**. Enter the case
   reference and confirm the record and version. A normal successful exit
   such as `reserved → used` can be configured separately.
2. If the operation failed, a second person reviews its receipt before
   selecting **Report failure**. Check an uncertain outcome against its
   authoritative source first. Neither a timeout nor a scheduler reports
   failure on your behalf.
3. A third person selects **Compensate locally**, reviews both receipts
   and confirms the original status. The service checks the live rights,
   actor separation, workflow version, stored evidence and current record
   revision together. The completion receipt links both earlier decisions.

Recovery restores only the local status. Standard status events, configured
integrations and audit behavior continue to apply. Reconcile any external
transactions separately. This path cannot roll back a payment, number
allocation or file release. One complete recovery path is allowed per
module. Keep it separate from number reservations and document release.
Do not add a direct return from the performed status or another way into
the performed or failed states.

Complete open work under the current policy before changing the design.
An unresolved failure cannot adopt a newer policy. **Remove recovery**
retires all three paths and their checks in one draft change. Review the
source before applying. Removal leaves statuses, records and prior evidence
intact. Restore the previous source version if pending records need the old
workflow. Review any later changes before rolling back source.

## Send a delivery after a status change

Open the source module in **Workflow**. A project with more than one service
shows **Transition deliveries** beside **Status transitions**. For an existing
project, open the service from its workspace and apply pending workflow edits
first. The builder checks both the service and the saved workspace before
opening the matching module on the architecture map.

1. Choose **Completed transition**. Check the source and destination statuses.
   The list includes deliveries for that pair and those covering every change.
   **Edit for all transitions** affects every completed change on the module.
2. Choose **Add delivery**. The service, module and transition stay fixed.
   Choose another service that accepts a create request. Map its required
   public fields. A service delivery cannot act as a human assignee.
3. Set **Delivery policy**. Check when the first attempt becomes eligible
   and how many retries a failure allows. Use **Test mapping** to inspect
   sample values without contacting the target. Enable the delivery only
   after both owners agree on its scope, permissions and version.
4. Review and save the integration. Generate the new project, or use
   **Review architecture** and **Save architecture** on a saved workspace.
   Check both generated contracts and follow the service rollout procedure.

Only a committed status change can queue this work. A partial vote has
no effect on the receiving service. Use **Activity** on a saved project to
check pending and failed deliveries before any retry. The original decision
stands if delivery fails. A [compensating entry](PLATFORM-INTEGRATIONS.md#trigger-a-compensating-entry-on-a-completed-decision)
requires a separate authorized decision.

Before removing a bound transition, drain pending work and change the binding
in **Architecture → Integrations**. Move it to another declared transition,
or disable it and remove the disabled integration. Review and save that
change first. A paused integration still names its transition. Source review
checks the member’s own installed contracts even when the workspace is closed.

## Label an audited decision

Choose **Record decision** for an independently authorized transition that
needs a distinct audit event. Or open an existing named decision and enter
an optional **Audit event**. For example, a guard can specify
`"decision":"record"`, `"auditEvent":"claims.submitted"`,
`"permission":"claims:submit"`, `"reason":true` and `"independent":true`.
Use a unique business label with two lowercase names separated by a dot.
Each part starts with a letter and can contain letters, digits and underscores
up to 31 characters. Keep both the label and case reference non-sensitive.

The existing status change and its audit entry commit together. The label
identifies which transition ran. It cannot invoke another action, issue
another event, change a subscription or grant access. Use a different label
when the business meaning changes. The decision receipt carries the event
label and the case reference supplied at confirmation.

Open **Audit → Service history**, choose the module and enter the record ID.
Search the visible events by label or inspect the workflow receipt. An
authorized service client can request the exact label with
`GET /api/v1/claims/{claimId}/audit?workflowEvent=claims.submitted`.
The history response adds `workflowEvent` and `workflowReceipt` to labelled
entries. It never projects the raw decision reason from the audit log.
Go requires record history to be enabled and, for this example, `claim:read`
and `claim:audit`. Node.js requires the console audit endpoint, `claim:read`
and `console:audit`. Existing record access and additional export permissions
still apply. Review the framework upgrade before adding labels to an older
service. Existing events keep their original identities and receive no
retrospective labels.

## Protect a pending decision

Once a reviewer has voted, archive, restore and delete cannot discard the unfinished decision. A rejected batch leaves the other records unchanged. A reviewer must complete the quorum or use an allowed transition to return the record for changes. A partial vote can update the record and its audit without delivering a completed status-change event.

On an older runtime, use **Review changes → Upgrade** or inspect the CLI's `upgrade --dry-run` before upgrading. Ordinary generation checks for lifecycle protection before creating a module, a child specification, shared actor files or IAM modules. The console runs upgrade inside the review copy before adding modules. It retains managed parent fields and refuses to overwrite an altered permission catalogue. Inspect the diff before applying.

## Changing a live policy

A changed saved policy needs a higher version. Existing rows keep their prior version, fingerprint, entry time and any pending votes. An incompatible fingerprint or version blocks ordinary edits. Keep earlier source and its matching generated service available for rollback. Resolve pending reviews on their prior version before changing the policy.

To opt in to a record migration, set the accepted prior version explicitly. Version 0 represents a pre-policy record. An independent human with the exact `workflow:migrate` grant and normal endpoint permission must submit the record's current status and a fresh reason through the status endpoint. This advances the policy marker without changing the status. Pending decisions cannot be migrated. A rejected adoption leaves the original record intact. Rolling source back after adopting records does not reverse those markers. Plan a separately reviewed recovery with backups before deploying either direction.

In an assignment-enabled service, open **Records → Review tasks** and inspect
one earlier record. **Adopt policy** appears for an eligible prior version
and an authorized live account. Enter a fresh reason and review the record ID,
revision and policy change before confirming. An unfinished decision stays
on its previous policy. The service rejects changes from an unchecked JWT.

For Node.js services with a migration ledger, review and apply a migration
after regenerating a changed workflow. The ledger includes the generated
workflow binding. Verify the new revision before restarting the service.

## Local verification

For task routing and delegation, use a disposable GUI home, a current Go CLI,
and the generated Node application dependencies on `NODE_PATH`. Set
`KIMEPOP_GO` and `KIMEPOP_GUI_TEST_GO` to that Go binary. The service
fixtures create isolated projects on SQLite. The workflow-claims tests
include a separate generated IAM issuer for each runtime combination.
The browser fixtures sign in to generated embedded IAM services.

```sh
export KP_OPERATIONS_LIVE=1
node --test --test-concurrency=1 tests/workflow-delegation.cjs tests/workflow-claims.cjs
node --test --test-concurrency=1 tests/browser/task-inbox.cjs
```

### Previous policy and rule checks

The run used synthetic projects on a modified checkout based on `768c9690a848`. No real account, customer database or deployment was used. Evidence paths below are relative to the handoff folder `completion/platform/workflows/`. Raw token values and local scratch paths are excluded from evidence.

```sh
go build -o "$W/go-guarded" ./cmd/kimepop-go
export KIMEPOP_GO="$W/go-guarded" KIMEPOP_GUI_TEST_GO="$W/go-guarded" KP_OPERATIONS_LIVE=1
node --test --test-concurrency=1 tests/gui-domain.test.js tests/gui-workflow-policy.test.js
export KP_PRIVATE_PG_BIN="$D/pglocal/bin" KP_PRIVATE_MONGOD=/opt/homebrew/bin/mongod
KP_PRIVATE_WORKFLOW_DB=mysql node --test --test-concurrency=1 --test-name-pattern='private MySQL' tests/gui-workflow-policy.test.js
KP_PRIVATE_WORKFLOW_DB=mongodb node --test --test-concurrency=1 --test-name-pattern='private MongoDB' tests/gui-workflow-policy.test.js
KP_PRIVATE_WORKFLOW_DB=postgres node --test --test-concurrency=1 --test-name-pattern='private PostgreSQL' tests/gui-workflow-policy.test.js
node --test --test-concurrency=1 --test-name-pattern='node generated SQLite workflow preserves' tests/gui-workflow-policy.test.js
node --test --test-concurrency=1 tests/browser/workflow-policy.cjs
KIMEPOP_GUI_ENGINE=webkit node --test --test-concurrency=1 tests/browser/workflow-policy.cjs
node --test --test-concurrency=1 --test-name-pattern='visual defaults' tests/browser/domain.cjs
go test -race -count=1 ./internal/schema ./internal/application ./internal/identity ./internal/scaffold -run 'Workflow|Token'
go vet ./internal/schema ./internal/application ./internal/identity ./internal/scaffold
```

Use an isolated GUI home and evidence folder for each run. The fresh Node fixtures need the generated application's dependencies on `NODE_PATH`. The private fixtures use a locally cached MySQL 8.4 image, a dedicated MongoDB replica set and isolated PostgreSQL clusters. The narrow Go race run compiled application code but selected no application unit tests there. See `workflow-race-final.log` and `workflow-vet-final.log`. The paired SQLite HTTP tests exercised actual application writes.

| Acceptance check | Verdict | Evidence |
|---|---|---|
| Rule creation, transition guard and simulation | Met | Chromium and WebKit each passed one complete editor journey with no non-GET browser requests. See `browser-chromium.log`, `browser-webkit.log` and `rule-simulation-1440-light.png`. |
| Decision tables | Met | Before the editor the browser could not add a table. `table-before.log`, `table-runtime.log` and `table-clip-green.log` cover reloading a table, undoing removal, reopening full conditions, duplicate values, permitted cases and default denial in real SQLite services. |
| Simulated multiple reviewers | Met | The first simulation accepted the same voter twice. `approval-simulation-red2.log` and `approval-simulation-green.log` cover rejection, a second sample reviewer, reset on changed facts, rejection of an impossible date and unchanged stored policy. |
| New and existing applications | Met | `workflow-release.log` records 32 passed checks, including regeneration, source review, stale version rejection and real SQLite requests in both runtimes. |
| Old Go core | Met | `go-policy-core-red.log` and `go-policy-core-green.log` record the missing compile guard and correction. An older runtime failed to compile a policy-bearing module, then an upgrade built successfully with authored hooks intact. |
| Human approval, ordered and parallel votes | Met | Both services originally accepted a contradictory machine grant. Both now reject it. The first eligible vote leaves status unchanged. The second completes it. See `before-principal-protection.log`, `principal-protection.log` and `review-quorum-migration.log`. |
| Formula and action interaction | Met | The first Node run dropped a fresh reason during formula evaluation. `formula-red2.log` and `formula-green.log` distinguish the failure and paired pass. An earlier recorded reason cannot authorize the next change. |
| Audit identity | Met | SQLite journals in both runtimes distinguish a partial vote, a final status change and an explicit migration. A Node partial vote initially logged a generic update. `workflow-audit-red.log` and `workflow-audit-green.log` show the correction. Ordinary update and status links no longer match the partial review or migration labels. Outbound delivery for those exact records was not exercised. |
| Private PostgreSQL, MySQL and MongoDB | Met | Fresh PostgreSQL 16.16, MySQL 8.4.13 and MongoDB 8.0.10 fixtures. Both generated services rejected a negative quantity, self-approval and machine approval. Two simultaneous eligible decisions yielded one winner, version 3 and three journal entries including the creation and submission. See `postgres-guarded.log`, `mysql-guarded.log` and `mongodb-guarded.log`. Initial fixture failures concerned Node's PostgreSQL payload cast, the Go MySQL audit envelope and MongoDB bootstrap. See `guard-postgres1.log`, `guard-mysql1.log` and `guard-mongo1.log` and their second runs. |
| Existing composite indexes | Met | A mixed run exposed a missing-status assumption in index-only validation. `paired-final.log` records four failures. `paired-rerun.log` records all 29 passing after guarding validation. |
| B1 connected borders | Met | Chromium, 1440 light and 768 dark. Sampled rule and guard sections have a single perimeter and connected separators. See `rule-form-768-dark.png` and `transition-inspector-1440-light.png`. |
| B2 pickers | Met | Both engines, 1440 px. Pointer selection configured field and comparison, keyboard initiated transition, Escape protected edits and keeping edits restored the typed ID. Browser logs above. |
| B3 joined choices | Not applicable | This addition uses the existing status graph, pickers and checkboxes. It adds no short segmented choices. |
| B4 responsive space | Met | Both engines at 1440 light, 768 dark, 768 forced colors and 320 px with 200% root text and reduced motion. The original decision table had four vertically clipped cells at 320 px despite fitting horizontally. See `table-metrics/decision-table-320-dark.png`, `table-clip-red.log`, `table-clip-green/decision-table-320-dark.png` and `table-clip-webkit.log`. The regression checks control heights and cell containment as well as document and dialog widths. |
| B5 headers and values | Met | The sampled wide and narrow forms retain shared headings and actions. See `workflow-1440-light.png` and `rule-form-320-dark.png`. |
| W1 return | Met | At 1440 px, saving a named rule, opening the same module's workflow and reloading retained the selected transition and rule. No filtered queue is involved. |
| W2 identity | Met | Protected and undeclared fields, stale destinations, duplicate guards and an unauthorized principal were rejected in `paired-rerun.log`. |
| W3 draft | Met | Both engines retained the rule ID through Escape and Keep editing, then preserved the grouped expression and transition after reload. |
| W4 files | Not applicable | These editors use references to already stored fields. They upload no files. |
| W5 confirmed writes | Met | Synthetic HTTP and source review checks verify no change on denial, one winning concurrent status move, exact record versions and explicit policy migration. |
| W6 uncertain writes | Not verified | The policy editors stage changes locally. Lost-response recovery for an application approval was not exercised. Re-read the authoritative record before attempting another decision. |
| W7 bulk decisions | Not applicable | Review groups vote on a single record. No bulk eligibility or batch decision UI was added. |
| W8 export scope | Not applicable | These editors provide no scoped export job. |

## Remaining limits

The broader workflow and business-rule brief remains partially covered. This exercise did not verify graphical multi-service orchestration, reassignment and delegation queues, an autonomous scheduler across both runtimes, external record lookups inside a rule, a shared cross-project rule registry or a bulk migration wizard. Reusable copies stay within one service. Saved scenarios exercise individual rules. They do not persist simulated votes or identity attributes. Decision tables support one or two scalar columns and a Boolean outcome. The SQLite tests cover more policy and migration cases than the focused private PostgreSQL, MySQL and MongoDB approval checks. Production identity integration remains unverified. The local fixture results do not grant release approval.

## Saved scenario and library verification

These are local synthetic runs against the modified working tree based on `768c9690a848`. Logs and screenshots below are under `completion/platform/workflows/`. Keep a private GUI home and use a fresh `KP_EVIDENCE` directory per browser run. The CLI tests need the generated Node project's dependencies on `NODE_PATH`. The paired decision checks use SQLite and real generated HTTP handlers. The module tests use fixture values and do not call a live service.

```sh
export GOMAXPROCS=2 KIMEPOP_NODE_CLI="$PWD/bin/cli.js"
go build -o "$T/go-rules-ready" ./cmd/kimepop-go
export KIMEPOP_GO="$T/go-rules-ready" KIMEPOP_GUI_TEST_GO="$T/go-rules-ready"
KP_OPERATIONS_LIVE=1 node --test --test-concurrency=1 tests/workflow-scenarios.cjs tests/gui-source-inspection.test.js tests/gui-source-receipts.test.js
KP_OPERATIONS_LIVE=1 node --test --test-concurrency=1 --test-name-pattern='generated HTTP decisions|generated SQLite decision tables|typed decision tables' tests/gui-workflow-policy.test.js
KP_OPERATIONS_LIVE=1 node --test --test-concurrency=1 tests/workflow-scenarios.cjs
KIMEPOP_GUI_ENGINE=chromium node --test --test-concurrency=1 tests/browser/generated-work.cjs tests/browser/workflow-policy.cjs
KP_RULES_PROJECT_LIVE=1 KIMEPOP_GUI_ENGINE=chromium node --test --test-concurrency=1 tests/browser/workflow-scenarios.cjs
KP_RULES_PROJECT_LIVE=1 KIMEPOP_GUI_ENGINE=webkit node --test --test-concurrency=1 tests/browser/workflow-scenarios.cjs
go test -p 1 -v -run 'TestFieldValuesEmbeddedValidator|TestSavedRuleAggregates|TestWorkflowRules|TestRuleScenarioAndSchedule|TestWithdrawGeneratedWork|TestWorkflowPolicyModuleOptions' ./gui ./internal/schema ./internal/scaffold
```

| Case | Verdict | Evidence |
| --- | --- | --- |
| Stored cases and source boundaries | Met | `scenario-core-live.log` passed 19/19 before the list extension, including old-core rejection and existing source and receipt checks. `saved-scenarios-red-validated.log` and `scenario-library-facts-red.log` expose the original omissions. Unsupported or stale facts were withheld from both the designer and line previews. |
| Actual generated tests | Met | `scenario-array-core-live.log` passed 13/13 with sum and count, malformed and protected input checks. Both suites passed, failed on a deliberate mismatch, passed after correction and retired withdrawn cases. The initial Node Jest ESM failure is in `saved-scenarios-node-live-render.log` and `saved-scenarios-node-live-loader.log`. The first Go binary predates optional file cleanup. Rebuilding from the active generator fixed that test in `saved-scenarios-go-live-marker.log`. |
| Generated decision tables | Met | `decision-tables-live-loaded.log` passed 5/5 after the loader fix. SQLite and HTTP handlers used typed matches and explicit denials. A separate copy test preserved deny rows. |
| Offline editor and schedule regression | Met | `scenario-offline-go.log` passed seven checks. The command above ran with an additional temporary `-overlay "$T/workflow-overlay.json"` and `TestWorkflowOfflineRoutes` in the filter. The extra local probe checked JavaScript MIME, the copy and evaluation exports and rejection of different hosts. `scenario-ui-neighbors/` passed 2/2 for portable schedules and transient reviewer simulations. |
| Saved design to project | Met | `scenario-array-verified-chromium/` and `scenario-array-verified-webkit/` passed 2/2 each. Both runtimes generated a ZIP, reopened the selected folder, reviewed a changed input, applied it and reloaded the revised case with its custom policy intact. |

The initial browser probe lacked **Copy rule** (`scenario-ui-red/`). `scenario-compact-red/` and `scenario-array-ui-list-red/` captured an oversized three-control drawer and a default-height list editor. The first WebKit run failed focus return on pointer-opened confirmations (`scenario-compact-webkit/`). `scenario-return-webkit/` covers the corrected trigger behavior. An intermediate WebKit fixture interrupted initial script loading by navigating immediately after seeding a different view (`scenario-project-webkit-trace/`). The final fixture seeds storage before startup and opens Rules directly. After a separate ZIP timeout during page switching (`scenario-array-project-webkit/`), the final test generates directly on the edited Rules page and checks exactly one HTTP 200 response and the downloaded bytes.

| Check | Verdict | State, method and evidence |
| --- | --- | --- |
| B1 | Met | Inspected full perimeters, square joined results and uninterrupted row dividers in the final browser directories. The test checks that results meet the panel edge. |
| B2 | Met | Field mapping used one SVG chevron, excluded incompatible text, returned focus on Escape and accepted a pointer choice. |
| B3 | Not applicable | The new controls select a module rule or field from a variable-length list. There is no new view, period or filter toggle. |
| B4 | Met | Tested 1440 light, 768 dark and forced colors, plus 320 CSS px at 200% text. No horizontal overflow. Measured matching controls, full-row list inputs and a compact list height. |
| B5 | Met | Verified panel action placement, case count, result summary, mapping review and visible list-field labels. Compact copies use a centered modal. Scenarios use a drawer. |
| W1 | Met | Returned from field pickers, copy dialogs, creation and removal. Reload restored the selected module on the direct Rules route. |
| W2 | Met | Excluded hidden, archived, identity, out-of-service and ambiguous sources. A changed source version blocked copying. A repeated name in another service did not change the selected rule. |
| W3 | Met | A discard cancellation kept input. Invalid integers and mixed lists retained the scenario ID. A corrected case survived save, reload and download. |
| W4 | Met | Parsed the downloaded declaration and generated ZIP, compared authored policy bytes and checked that the generated tests changed after Apply. |
| W5 | Met | Copy and review did not overwrite the original rule. Disk still held 0 before Apply and held −1 after. Test-only changes kept policy version 1. Both runtimes rejected a stale helper before review. |
| W6 | Not verified | Response loss during this specific scenario Apply was not simulated. The separate source-receipt tests passed. |
| W7 | Not applicable | Running a group of cases is a read-only local check. Removal targets a single named case. |
| W8 | Not applicable | The full design and service archive are unfiltered project artifacts, without a report selection. |

### Additional permission outside a standard rule

See the conditional permission guide and evidence. The optional pair `unlessRule` and `extraPermission` belongs to the transition guard. The service evaluates the standard rule against the same transactional facts as the normal rule. A failed standard check requires the exact additional business grant. An unavailable rule or unauthorized related record fails closed. The additional grant never waives the normal checks.
