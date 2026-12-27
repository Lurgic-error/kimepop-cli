# Workflow deadlines and scheduled checks

The service checks a deadline when somebody asks to change status. A separate
worker can count late records. By default it sends nothing. An operator can
enable signed, generic reminders for a team. Neither counting nor delivery
can grant permissions, make a business decision, assign a reviewer or edit a record.
For a simple record with a finite lifetime, a separate [expiry timer](#expire-eligible-records)
can request the one approved status change through the generated service.

## Configure one transition

1. In **Workflow**, select the transition. Enter **Deadline** in minutes from
   status entry. Use **Policy** to set working weekdays and holidays. Workflow
   time counts elapsed UTC minutes on working dates.
2. To allow late decisions, choose a dedicated **Late review permission** such
   as `claims:escalate`. A blank permission closes the transition at expiry.
   Use a unique business grant with two simple, colon-separated identifiers.
   Keep it separate from route permissions and reserved identity, role,
   workflow and infrastructure names.
3. Save the design. Generate the service or review and apply the source changes.
   Review the permission catalogue and assign the exact business grant to
   the authorized reviewer. Existing role seeds stay unchanged. For a linked
   issuer, check its active catalogue too. Wildcards alone do not qualify for
   a late decision. The actor still needs route access, any reviewer assignment,
   evidence, and every other guard on the transition.
4. Open **Records → Overdue** for the selected module. This filters the current
   authorized page. The dialog shows the due time and any additional permission.
   The service rechecks the real record and its clock on submission. An old
   record can require a separate, reviewed workflow migration.

## Add a scheduled count

Use a trusted, dedicated SQLite or PostgreSQL service with generated deadline
support. For older projects, preview the framework upgrade, keep a backup, review
the diff, regenerate and apply the required database migrations first. The
console blocks tenant deployments, enterprise projects, tenant or purpose
bindings and unsupported drivers. A database operator can see service-wide
counts, which may exceed the signed-in reviewer's visible rows. Keep this role
separate from access to individual records.

1. Use **Workflow → Schedule checks** after setting a deadline. Enter UTC as
   `2027-01-04 07:00` or `2027-01-04T07:00:00Z`. The editor shows your local
   date, time and time zone before review. Changing the daily time zone does
   not reinterpret the first check. The saved declaration and CLI require the
   full timestamp ending in `Z`. Enter 0 minutes for one run, or 1–525600
   minutes for repeated checks. Daily schedules use
   an IANA time zone and a first check on a whole minute of a working day.
   They skip missing local times and run repeated times once. The service
   deadline itself still uses the workflow's UTC calendar.
2. Set 1–16 attempts. The first retry delay defaults to one second. Repeated
   failures double it up to one day. For a recurring check, a positive
   **Skip after** limit skips an occurrence that is already too late.
   **Review schedule** shows the proposed version. Saving and generating a
   version leave it inactive.
3. In the opened service, use **Workflow → Open Jobs**, or **Jobs & schedules**.
   Choose an active saved connection. Confirm the database name, all affected
   modules and their schedule versions before **Activate checks**. Managed Go
   services provision worker storage through migrations. Unmanaged Go services
   install it during activation. Back up the database first. Repeating
   activation with identical versions does not restart a completed or cancelled
   job.
4. Choose **Run due check** for one due scan. For recurring work, explicitly
   choose **Start automatic checks**. The existing project host checks for due
   work every five seconds while available. It runs at most one scan at a time.
   It does not install a system scheduler or start the application server.
   Closing a browser tab does not stop the host.
5. **Pause automatic checks** stops new scans on this host. A scan already in
   progress can finish. Closing the host, changing operator sessions, replacing
   the project folder, changing the source, gateway profile or approved connection
   ends the authorization. It never resumes automatically on host restart.
   **Cancel check** stops that particular schedule version in the service
   database, including for other workers. Stop external workers separately.

The latest scan reports a timestamp, a module, and the counts **overdue** and
**need review**. A record on an earlier policy or with missing workflow timing
needs review. Archived records are excluded. Counts are observations during
scanning. They cannot authorize a decision.

After a lost console response, use **Check status** to look up the same request.
If the worker outcome is unknown use **Refresh deadlines** to read the durable
queue before trying another command. A lost count result cannot be reconstructed
from a job receipt. Inspect the current schedule and last successful timestamp.
**Retry check** becomes available for failed checks. Automatic scanning requires
fresh consent after an uncertain operation.

## Expire eligible records

Use this option for a simple coupon, invitation or other record that stops
being valid after a fixed wait. Anyone who needs a human decision stays on
the normal review path. Leave the timer off for approvals, assignments,
release, compensation, personal data or records with sensitive fields.

1. On a dedicated Go or Node.js service using SQLite or PostgreSQL, create a
   simple top-level module. For example, set `coupon` to start in `open` and
   end in `expired`. The only allowed transition is `open → expired`. The
   other supported initial statuses are `active`, `available`, `draft`,
   `issued`, `live` and `pending`. Use ordinary public scalar fields and the
   generated permissions for **Find** and **Change status**.
2. In **Workflow**, edit the transition. Choose `coupon:expire` as its
   **Required permission**. Set **Minimum wait** to 5 and **Deadline** to 60.
   Leave the other guard fields empty. The first eligible instant is five
   UTC working minutes after status entry. Eligibility ends after 60 UTC
   working minutes. Closed dates in the policy calendar pause this clock.
   A missed window leaves the record unchanged for review.
3. In **Schedule checks**, choose **Expire eligible records**. Review the
   time, interval and effect. Save the schedule. For existing projects,
   preview the source change, preserve authored policy, apply migrations
   where needed and restart the generated service. Use a new schedule version
   after changing a rule. Earlier workflow fingerprints require review.
4. In **Jobs & schedules → Expiry setup**, copy the empty template for the
   current service, source revision and active connection. An operator sets
   `KIMEPOP_GUI_DEADLINE_DIR` to a private directory outside the project.
   Store the file under the displayed name. Use directory mode 700 and file
   mode 600 on macOS or Linux. Fill in only `KIMEPOP_EXPIRY_URL` with the
   exact HTTPS collection URL, for example `https://api.example.invalid/api/v1/coupons`,
   and `KIMEPOP_EXPIRY_CA` with the absolute path of the private PEM CA bundle.
   The worker requires TLS 1.3 and hostname verification. Redirects, public
   root fallback and proxy inheritance are disabled. Use your own trusted TLS
   endpoint for this service and database. Jobs never creates a certificate,
   starts a server or sends a credential to a browser.
5. The trusted token issuer supplies a dedicated HS256 service JWT through
   the service-specific environment variable shown in **Expiry setup** at
   host startup. For a standalone CLI worker supply `KIMEPOP_EXPIRY_TOKEN`
   directly to the worker process. Keep the credential out of shell
   arguments, designs and files. Use the exact displayed job ID for `userId`,
   `principalType` set to `service`, integer `iat` and `exp` at most one hour
   apart, and only `coupon:changeStatus` and `coupon:expire` in `permissions`.
   Match the configured issuer and audience. If `sub` is present it must
   equal `userId`. Only `iss`, `aud`, `sub`, `jti` and `nbf` are optional.
   The actor ID has the form `deadline-<SHA-256 of the module key>-v<version>`.
   The service authenticates each request and applies its route policy.
   A profile check validates configuration and credential shape. It cannot
   confirm that the service will accept a future request.
6. **Activate checks** queues the schedule. **Run due check** scans once.
   **Start automatic checks** separately authorizes this host while open.
   A dedicated worker may run `serve` instead. Replace the short-lived
   credential and restart the host or worker before expiration. Host consent
   stops on an expired or changed profile and requires another review.

The equivalent `--module-options` value for the two-state coupon is below.
Both CLIs require the same two statuses in this order.

```json
{
  "transitions": { "open": ["expired"], "expired": [] },
  "workflowPolicy": {
    "version": 1,
    "guards": [
      { "from": "open", "to": "expired", "permission": "coupon:expire", "afterMinutes": 5, "withinMinutes": 60 }
    ]
  },
  "schedule": {
    "version": 1, "first": "2027-01-04T07:00:00Z",
    "minutes": 5, "attempts": 2, "expireFrom": "open"
  }
}
```

The timer requires direct JWT authentication on a dedicated service.
Development identity, enterprise federation, OIDC, tenant or purpose binding,
account sessions and linked IAM issuers cannot provide this worker identity.
Ordinary scans are unchanged. One expiry timer may coexist with count-only
scans in the same service. Keep signed team notices in a separate service.
Activation grants no permissions. Reject a setup that also has other protected
workflows or private fields in the timer module.

The worker sends a versioned `PATCH` to the status endpoint. The service
checks the signed actor, both grants, the time window and a proof tied to
one record, revision and live lease. A cancelled or replaced lease cannot
commit a later request. A write that already holds the transaction lock can
finish. Each successful write has normal audit history. If a response is
lost or a later item fails, earlier commits stand. Inspect the queue and
record history before retrying. Retries skip terminal records. Totals measure
only the last completed scan. They cannot reconstruct missed acknowledgements.
Removing the option restores the ordinary transition policy. Revoke the
credential, cancel old jobs and review those permissions first. See the
[expiry decision record](ADR-WORKFLOW-EXPIRY.md) for recovery.

## Send a reminder and escalate late work

1. Turn on **Notify a team when work is overdue**. In **Notify for**, select
   a specific timed transition or keep **Any overdue transition**. Enter a
   team alias and choose one of the two built-in messages. To escalate, add
   a different team and a delay of 1–10,080 minutes after the due time.
   Select aliases the gateway has already approved. Each alias starts with
   a lowercase letter and uses at most 40 lowercase letters, digits or hyphens.
2. Review the exact transition, recipients, delay and schedule version.
   A recurring check delivers escalation on the first scan after its delay.
   A one-off check cannot issue a future reminder. If both times have passed
   at the first scan, both recipients can receive a message. The worker
   counts each overdue record once across all transitions. Selecting one
   transition limits delivery, not those counts.
3. Generate or upgrade the service. Apply the source changes and review the
   database migration. In **Jobs → Gateway setup**, copy the empty JSON
   template for the current revision and active database. The operator
   completes it privately. Do not paste a key or a completed file into
   Kimepop, source control or a support request.
4. Point `KIMEPOP_GUI_DEADLINE_DIR` at a private directory outside the project
   when launching the host. Save the completed JSON there under the exact
   filename shown. The directory needs mode 700 and the regular file mode
   600 on Unix. The filename is the SHA-256 digest of the canonical service
   path plus `.json`. The file repeats the service identifier, name, database
   driver, runtime, source revision and connection binding. Do not reuse
   another service's profile.
5. Within `environment` supply only `KIMEPOP_DEADLINE_URL` (an HTTPS
   destination without credentials, query or fragment) and a dedicated
   `KIMEPOP_DEADLINE_KEY` of 32–4,096 bytes. For a private CA, add
   `KIMEPOP_DEADLINE_CA` as an absolute path to its PEM bundle outside
   the project. The certificate and hostname are verified. Keep the
   gateway's independent confirmation key out of this profile.
6. Refresh Jobs. Confirm the displayed host, team aliases and versions before
   running the trusted worker. A missing or stale profile keeps inspection
   and cancellation available. A changed profile or CA stops future automatic
   runs. Check the revised routing and explicitly restart checks to resume.
   A running request cannot be recalled.

The same settings can be supplied directly to the generated worker instead
of the host profile. For CLI designs, place this optional value under
`schedule.notification`. Omit both `from` and `to` to cover any timed
transition. Omit both `escalation` and `after` for a single team.

```json
{
  "from": "draft",
  "to": "submitted",
  "team": "intake",
  "template": "follow-up",
  "escalation": "supervisors",
  "after": 60
}
```

The other template is `overdue`. The gateway receives a generic queue reminder,
an alias and an opaque message ID. No customer fields, user identity or
record ID leave the service. A successful HTTPS response must include
`X-Receipt`. The gateway must deduplicate `Idempotency-Key` across retries.
After an uncertain send, inspect the queue and gateway before retrying.
Do not route unresolved deliveries to another gateway without reconciling IDs.
The console reports service-wide numbers at the last refresh, across all
schedule versions. Each notice is in exactly one state.

| State | Meaning |
| --- | --- |
| Queued | The service saved a delivery intent. |
| Awaiting a gateway receipt | A dispatch started. Acceptance is unknown. |
| Accepted | The gateway issued a receipt. Final delivery is unconfirmed. |
| Confirmed | The worker verified a separate signed delivery report. This does not imply that anyone read or acted on the message. |

The delivery service sends a JSON object containing `id`, `receipt` and
`signature` to the operator's trusted confirmation process. Use the worker
command below with `KIMEPOP_DELIVERY_KEY` in the protected environment of
that process only. Keep it separate from the signing key. The generated
worker reads one report of at most 2,048 bytes from stdin. Repeat confirmation
of the same accepted ID and receipt is safe. No console endpoint accepts
an unsigned acknowledgment. See `tests/fixtures/deadline-gateway.cjs` for
the local protocol example and `tests/workflow-notices.cjs` for the
lost-response and restart checks.

## Change or retire a schedule

In **Workflow**, save a newer version to change the frequency or retry policy.
Before removing a saved version, pause automatic checks, stop any separate
workers and cancel all waiting or running checks for that module in **Jobs**.
Keep a backup and record the queue status.

Choose **Remove schedule**. Check the module, version, saved connection and
queue state. Removing the declaration changes the draft only. The transition
deadline, past scans and queue history remain. Use **Undo** or **Redo** to
revise the draft. **Review changes** checks the saved queue and names each
affected module. **Apply changes** verifies the operator, approved connection,
source and queue again before writing. If any check fails, keep the draft,
resolve the issue in Jobs and review again. After a lost reply, use **Check
status** for the same source change.

The console serializes its own operations. It cannot lock external workers
across a database read and a filesystem update. Keep them stopped through the
source change. Hand edits to specification files and CLI regeneration also
require this manual coordination.

In an existing service, **Schedule version** lets you replace a removed
declaration. Use 1 for a module's first schedule. For a replacement, use a
number higher than any version previously activated for that module. A retired
version remains in queue history.

Node.js includes schedules in the generated schema. If that service tracks
schema revisions, the worker refuses to start against an older revision. Back
up the database, pause writes and use **Migrations & backfills → Review
schema** to review and apply the matching revision. Return to **Jobs** and
choose **Refresh deadlines** to inspect both the retired version and the new,
inactive one.

Go migration plans include `kp_job_queue` for a scheduled service and
`kp_deadline_receipts` for signed notices. Enabling notifications on an
existing managed service requires reviewing these additions. If an older
worker installed its own storage after the recorded migration, stop it and
cancel active jobs first. Use a separate revision containing only the worker
tables. The migration verifies their stock structures, compares the prior
catalog exactly and leaves queue history and receipts intact. Unrelated
drift, mixed changes, custom tables and active legacy work block adoption.
An earlier signed schedule without a routing fingerprint must be retired and
reactivated as a higher version. Removing the last schedule retains both
tables. Never drop them to clear a drift report. Rolling back their
introduction requires restoring a verified pre-change snapshot separately
and reconciling deliveries and subsequent writes.

## Generated service commands

Both CLIs accept the same JSON in `--module-options`. For a module that already
declares an allowed transition from `draft` to `submitted`, this example gives
reviewers 30 minutes and counts late work every hour. In an existing specification
merge the guard and schedule with the other settings and advance their versions.

```json
{
  "workflowPolicy": {
    "version": 1,
    "guards": [
      { "from": "draft", "to": "submitted", "withinMinutes": 30, "escalation": "claims:escalate" }
    ]
  },
  "schedule": {
    "version": 1,
    "first": "2027-01-04T07:00:00Z",
    "minutes": 60,
    "attempts": 3
  }
}
```

Run commands inside the generated project with operator-provided `DB_DRIVER`
and `DATABASE_URL` for that service. Keep secrets in the protected runtime
environment. Never pass a personal access token. Only opt-in expiry needs a
separate, restricted service credential.

| Action | Go | Node.js |
| --- | --- | --- |
| Activate | `go run ./cmd/deadlines activate` | `node src/core/jobs/deadlines.js activate` |
| Read queue | `go run ./cmd/deadlines status` | `node src/core/jobs/deadlines.js status` |
| Check one due item | `go run ./cmd/deadlines run-once` | `node src/core/jobs/deadlines.js run-once` |
| Retry a failed ID | `go run ./cmd/deadlines retry "$id"` | `node src/core/jobs/deadlines.js retry "$id"` |
| Cancel an active ID | `go run ./cmd/deadlines cancel "$id"` | `node src/core/jobs/deadlines.js cancel "$id"` |
| Run a separate foreground loop | `go run ./cmd/deadlines serve` | `node src/core/jobs/deadlines.js serve` |
| Verify a signed delivery report on stdin | `go run ./cmd/deadlines confirm` | `node src/core/jobs/deadlines.js confirm` |

Use the exact schedule ID returned by `status`. The CLI's foreground loop is
independent of the GUI. Stop it before changing the approved code or connection.
A failed worker may exit. Inspect the queue before restarting it.

## Decision and rollback

The generated workflow owns deadlines. Both runtimes persist a service-local
queue and a short-lived, exclusive lease. Go uses `kp_job_queue`. Node.js
uses the reserved `_deadline_checks` collection in `kp_documents` under the
SQL adapter's transaction and write guard. Neither worker can vote or act as
a user. The GUI holds permission to dispatch future checks only in memory.
The private operation registry stores confirmation receipts and summary
history. No operator identity or credential is stored with the toggle.

Before removing a schedule or rolling back the worker, pause automatic checks,
stop other workers, and cancel superseded waiting or running versions. Record
the queue status and keep the database backup. Restore the reviewed source
and regenerate using the matching CLI. To resume a cancelled schedule, create
and approve a higher version. A source rollback alone never cancels a queued
check or rolls back business decisions.
