# Executable service integrations

An approved link connects one module event to one independently authorized collection create. Each service owns its own database. Nothing in this feature grants another service database access.

## From design to executable code

1. Choose a source service, business module and trigger. Supported triggers are create, update, archive, restore, delete and status change. The generated module must actually declare the operation.
2. Choose a different service and its collection. For a child collection, map the receiving parent ID from a public string field. Copy the ID unchanged. The receiving service checks its own active parent. Use its exact generated POST path, including any custom API prefix or plural, and the route's create permission. Keep IAM, managed users and protected fields out of the mapping.
3. Map the public scalars the receiver needs. Supported representations are string (including dates, UUIDs and references), integer, number and boolean. Copy preserves false and zero. Trim and case conversions apply only to strings. The sender validates required fields before commit. The receiver still applies its own schema, policy, authorization and constraints.
4. Choose REST for one immediate attempt after commit, or choose an event, message queue or webhook for background delivery. Events require a topic. Queues require a name unique to that sender. All use authenticated HTTP. Set a version and approve the link explicitly. Disabled links perform no delivery.
5. Generate both ends. Inspect each service's `integrations/README.md` and `contracts.json` before launching either process. The [fixture](../tests/fixtures/service-links.json) shows the canonical shape of `architecture.integrations`. Project generation filters both endpoints by service ownership. No automatic grant, inferred link or third-party destination is added.

The Go and Node.js generators emit the same public contract, OpenAPI operations and AsyncAPI event channels, plus a Go client or JavaScript client with TypeScript declarations. The generated client test checks local bindings. Run `go test ./integrations` or `node --test integrations/client.test.cjs` from the service root. Direct client calls are one transport attempt. The generated module write path also adds transactional delivery and retry handling.

Run the service from its project root. Include `integrations/contracts.json` in the runtime image. The generated Go image carries this file when present. A project without the file continues to work without integrations. Invalid active route bindings stop initialization. Upgrading the generator runtime and changing the design are separate steps. Review any authored startup code left untouched by the upgrade and ensure its module registration still mounts the generated service links.

## Confirm a REST delivery

In **Architecture → Integrations**, choose **REST**. Under **Delivery policy**, use **Receipt field** to name the confirmed delivery ID, for example `invoiceConfirmation`. This works when either owner runs Go or Node.js. For an existing link, increment its version and review both owners before applying the change.

| Direct call outcome | What the generated client can confirm |
| --- | --- |
| HTTP 201 | The receiver committed a new record. The named receipt contains the delivery ID. |
| HTTP 200 with `duplicate: true` | The same ID and payload were already accepted. No second record was created. |
| HTTP 409 | The same ID was used for different data. Check the original request before continuing. |
| No response, missing receipt or a mismatched ID | The outcome is unconfirmed. Check delivery activity and the receiving service before deciding whether to replay. |

The generated client's optional result contains the named ID, HTTP status and duplicate flag. The receiver confirms the exact `Idempotency-Key` through `X-Kimepop-Receipt` and a successful JSON acknowledgement. The custom name belongs to the client result. It is not a field on the receiving record. Both owners' OpenAPI documents describe the header and the two success responses. Without a mapping, callers keep the standard result type.

## Import a request and download a service contract

1. In **Architecture → Integrations**, create or edit a link. Select the two services and their modules, then choose **REST request → Import OpenAPI**.
2. Choose one local OpenAPI 3.0 or 3.1 JSON file up to 8 MiB. Pick the matching POST operation and version if several match. Review the path, create permission and required fields. **Use request** changes only the open editor and sets delivery to disabled.
3. Map the required target fields and review the delivery settings. **Back → Edit manually** keeps the proposed values and lets you change the endpoints. Raise the version when changing a saved contract. **Save integration** updates the design. In a source workspace, also select **Review architecture** and inspect the affected files before **Save architecture**.
4. To share public definitions, search the integration list, choose **Export contracts**, then choose a service. **Download OpenAPI** includes the matching incoming and outgoing POST requests, including disabled links. **Download AsyncAPI** appears when there are matching events. Clear search to export the complete service document. Both files use the same format as project generation.

The importer reads a request shape for an existing business module. It accepts local component references, a bearer requirement, a JSON object with supported public scalar properties and a 200 or 201 success response. Only a matching destination collection can be selected. The target defines the permission. Required fields stay required even when optional in the module. The editor always checks the current module before saving.

Remote references, YAML, arbitrary operations, protected properties, nested payloads and ordered event streams are outside this import. Author validation rules in the module. The importer discards examples, server addresses, raw file contents and credentials. Loading a document never calls the described API.

## Identity and configuration

- Give the sending process only its enabled outgoing link settings. The variable prefix is `KIMEPOP_LINK_` plus the uppercase link ID with hyphens replaced by underscores. Append `_ORIGIN` and `_TOKEN`. Supply these through the runtime environment or secret manager. Use an HTTPS origin without a path, credentials or query. Local nonproduction tests may use loopback HTTP. The transport refuses redirects.
- Use a short-lived bearer token issued for the target service and accepted by its existing authentication provider. Its user ID must be `service:<source>:<link-id>` and its only grant the target's exact create permission. A supplied subject must agree, and a supplied principal type must be `service`. This principal format remains reserved even after the last integration is retired. Revoke outstanding credentials at the issuer when retiring a contract.
- Set matching tenant and organization claims. An omitted tenant means `default` in an unscoped deployment. An omitted organization means no organization. If the receiving service has a `SERVICE_PURPOSE`, supply that exact purpose. Otherwise omit the purpose. Isolated deployments require the canonical `tenant` and `purpose` claims. All supplied aliases must agree with the signed scope. The target checks both the signed principal and the delivery headers. Development-mode machine authorization, wildcards, extra grants, expired tokens, wrong scopes and mismatched versions are refused.
- Rotate through the issuer and replace the sender's runtime credential before expiry. A linked service does not mint tokens or relax an issuer's revocation checks. A local console launch supplies independent process-only monitor and operator credentials. The console reads sender settings only for the currently managed service's approved outgoing links. Keep actual credentials out of designs, source files, logs and browser input.
- Runtime credentials allow work as the named machine, never as the original human. A received machine creation triggers no other integration by default. An explicit follow-up can deliver one additional asynchronous step, using the intermediate owner’s own identity.

## Delivery and recovery

The sender commits the local mutation, audit and mapped outbox entry together. The entry contains only the approved values and delivery metadata. Delete events use the prior record. Protect the service's private storage and backups accordingly. The receiver commits a durable receipt in the same transaction as the created record. Replaying the delivery with the same payload returns the original receipt and a duplicate indicator. Reusing its ID with a different payload returns HTTP 409.

A successful source write confirms the local commit. Inspect `X-Kimepop-Delivery` for `confirmed`, `queued` or `failed`. Multiple deliveries run in the background. A timed-out service can have committed the change. Leave the same ID on retries. The worker uses leases, a timeout, bounded exponential backoff, a circuit breaker and a failed-delivery queue that survive restart. A completed transfer requires the destination's matching `X-Kimepop-Receipt`. Failed attempts and completed business records are different counts.

| Operation | Credential | Result |
| --- | --- | --- |
| `GET /_kimepop/integrations` | `KIMEPOP_INTEGRATION_MONITOR_TOKEN` | Per-contract counters, breaker state, last latency in ms, recent traces and failed delivery IDs |
| `GET /_kimepop/integrations?link=record-invoice&version=1&queue=pending` | `KIMEPOP_INTEGRATION_MONITOR_TOKEN` | One page of delivery metadata for an active outgoing link. Choose `pending` or `failed`. |
| `POST /_kimepop/integrations/redrive` | `KIMEPOP_INTEGRATION_OPERATOR_TOKEN` | Requeue one matching failed delivery after checking the latest attempt count |
| `GET /_kimepop/integrations/redrive/{requestId}` | Same operator credential | Check whether that requeue was accepted |

Use distinct, independently generated bearer secrets of at least 32 random bytes. The operator cannot edit message contents. When running independently, set the credentials only on the managed service. The console's project session proxy binds these operations to its own running child and returns only validated metadata. It accepts no custom destination, token or delivery payload.

1. Check the failed link, delivery ID, response status and attempt count. Status zero represents no HTTP response. Inspect the binding and rotate or restore credentials as needed.
2. Requeue one item with `id`, `deliveryId`, the reviewed `attempts` and a fresh UUID v4 `requestId`. A stale count gives HTTP 409. Reusing the same operation ID and request returns its receipt. Keep the original delivery ID.
3. If the response is lost, look up the same operation ID. HTTP 202 means the request was queued. Verify completion through the monitor, the destination record and the paired trace. The service keeps up to 12 recent trace samples per link and returns at most 64 traces and 64 failed items per snapshot. Trace context uses the W3C `traceparent` header.
4. Drain outstanding work before changing a contract. An entry cannot silently switch to another configuration. If work stalls after a change, restore the exact approved binding and compatible receiver, then reconcile the original IDs before rolling forward. Keep the receipts and outbox with any database recovery. Deleting either risks duplicate or missing work.

### Check a delivery across two services

In a saved workspace, start the sending and receiving services. Open **Architecture → Integrations → Activity** for the link. **Check services** reads the two managed monitors in order. It checks the selected service, integration ID, version and enabled state. An unconfirmed response can mean a stopped process, a changed version or an unavailable monitor. Use **Operations → Check health** for an independent readiness check.

The source summary shows pending deliveries, the circuit breaker and the latest recorded HTTP status and latency. The failure rate counts failed attempts divided by all attempts with an outcome. A pending attempt does not enter that denominator. A dash means there is no measurement yet. Choose **Refresh activity** for a new snapshot.

Open **Recent attempts** and choose **Check receiver** beside an attempt. The receiver confirms a committed write only when one retained receiving span has both the same trace ID and that attempt's span ID as its parent. Retries can share a trace ID. A duplicate response may refer to a write committed on an earlier attempt. **Receipt unconfirmed** means the receiver has no unique retained match. Check the destination record before considering replay.

Choose **Trace deliveries** to see recent attempts from one saved change. The sender assigns an opaque change identifier to the outgoing work for each changed record. It persists with the queued work through retries and restart. Two changes can share a trace ID, even when both move from the same initial status to the same final status. Only attempts with the selected change identifier appear together. This identifier stays on the sender and contains no record ID, audit key or field value.

Older senders and previously queued work can lack this identifier. In that case the drawer explains that a trace may include several changes. It keeps those attempts separate from newly grouped deliveries. Both runtimes keep at most 12 recent spans per binding and return at most 64 spans across the service. Older receivers lack parent IDs. These lookups are read-only, use the managed project sessions and never accept an operator-supplied URL. A trace is diagnostic information and grants no permission. This view does not reconstruct a complete multi-hop timeline.

### Find a failed or pending delivery

Open the saved source workspace and start the sending service in the console. Choose **Architecture → Integrations → Activity** for the link. **Failed** lists items that reached the end of their delivery cycle. **Pending** lists unresolved work. Use the copy controls beside a delivery or trace ID to compare a row with the destination's records. The attempt count covers all cycles for that ID.

| State | Interpretation |
| --- | --- |
| Queued | The worker has yet to claim the first attempt. |
| Attempt unconfirmed | A worker claimed the delivery. The displayed time is the lease expiry. Check the destination before assuming failure. |
| Retry pending | The latest attempt failed. The time indicates when a retry becomes eligible. An open circuit can postpone delivery. |
| Replay queued | An operator requeued a failed item. Its next attempt has yet to start. |
| Failed | Review the last HTTP result or missing response and the failure time. Only this queue offers **Review replay**. |

Each page reads up to 32 items in delivery ID order for one active binding. The source reports the observation time separately from attempt and eligibility times. Page totals and queue counters can change between reads. Use **Refresh activity** if the cursor has left the queue or if a delivery changes state. Absence from both queues alone cannot prove receipt. A confirmed replay still needs a delivery receipt.

When reading the API directly, check for `deliveryPageSize: 32` on the summary. Supply the exact link ID and version from the sending service. Append `&after=` and the previous page's `next` value only when it is nonempty. Keep the same service, link, version and queue. HTTP 409 means the binding or cursor is no longer current. Refresh the summary and start again. Older services offer a shared summary of up to 64 failures across all integrations. Upgrade and restart the source to inspect individual queues.

### Upgrading projects that enable service links

Reconcile pending and failed deliveries before changing a contract. Back up each service and stop all its workers before upgrading. Restart them together with the same reviewed contract. Older binaries use a different counter key and cannot coordinate a recovery trial with upgraded workers.

The monitor now separates counters, traces and breaker state by the complete binding, including its version. Older totals remain in private storage because they cannot be attributed reliably. The worker reconstructs pending and failed queues from deliveries matching the current binding. Keep existing delivery IDs. After cooldown, one worker attempts recovery. A late result still counts toward its original delivery but cannot release a newer trial.

## Verification and boundaries

From the repository root with installed test dependencies and the generated service drivers available locally in `NODE_PATH`, use an isolated temporary directory. Set `KIMEPOP_GO` to a private binary built from this checkout.

```sh
go build -o "$KIMEPOP_GO" ./cmd/kimepop-go
go test -p 1 -run '^Test(IntegrationFiles|IntegrationPackaging|LinkTransport|LinkResponseValidation|TraceContext)' ./gui ./internal/integration ./internal/scaffold
node --test --test-concurrency=1 tests/integration-scope.cjs tests/integrations.cjs tests/integration-transport.cjs
node --test --test-concurrency=1 tests/service-links-live.cjs
KIMEPOP_LINKS_SWAP=1 node --test --test-concurrency=1 tests/service-links-live.cjs
node --test --test-concurrency=1 tests/integration-console.cjs
go test ./internal/core -run '^TestLinkDeliveryPages$' -count=1
node --test --test-concurrency=1 tests/service-link-backlog.cjs tests/service-link-breaker.cjs
KIMEPOP_GUI_ENGINE=chromium node --test --test-concurrency=1 --test-name-pattern='traces a committed request|pages a real managed|activity shows verified|traffic map reads' tests/browser/service-activity.cjs
```

The live tests generate and upgrade synthetic services, preserve an authored file, compile the Go project, run the generated client checks, apply migrations where required and launch loopback processes. They check the mapped values, omitted fields, authorization failures, retired identities, receipt conflicts, concurrent replay, receiver outages, worker restart, paired traces, webhook updates and a separately protected operator requeue. The swapped assignment exercises an isolated tenant, a named organization and separate service purposes. SQLite is the default. To exercise a disposable isolated PostgreSQL cluster, set `KP_PRIVATE_PG_BIN` to the absolute local PostgreSQL binary directory and `KIMEPOP_LINKS_POSTGRES=1` before either service test. The fixture checks that neither service owner can connect to the other's database.

To exercise the MySQL and MongoDB document profiles, select one engine per run. Each generated service gets an independent temporary instance and credentials. MongoDB needs an absolute local `mongod` path. MySQL needs a local Docker Unix socket and an existing `mysql:8.4` image. These tests bind to loopback and do not accept existing database URLs.

```sh
unset KIMEPOP_LINKS_POSTGRES KIMEPOP_LINKS_COMMIT
KP_PRIVATE_MONGOD=/absolute/path/to/mongod KIMEPOP_LINKS_DOCUMENT=mongodb node --test --test-concurrency=1 tests/service-links-live.cjs
KIMEPOP_LINKS_DOCUMENT=mysql node --test --test-concurrency=1 tests/service-links-live.cjs
```

Repeat with `KIMEPOP_LINKS_SWAP=1` to reverse the runtimes. The document tests omit a test sender's webhook credential and open its breaker on the first failure. They submit 67 authorized updates per sender, then restore the credential and restart the service during cooldown. The same failed delivery and 66 pending IDs must remain available in the original queue. The tests check every page, reject cursors belonging to other links or queues and verify the receiver's record count stays unchanged during the outage.

The transport covers versioned collection creates over authenticated HTTP, including topic-labelled event delivery. Arbitrary HTTP operations, complex object transformations and automatic compensation are outside this contract. Delivery is at least once, with deduplication for the generated receiver's transaction. Independently triggered external effects need their own idempotency. Verify storage transactions, identity rotation, TLS and isolation in the deployment environment separately.

### Review the whole project before enabling a link

Open **Architecture → Integrations → Check dependencies**. The review includes declared dependencies even if the project has no enabled deliveries. The search box filters the integration list only. Review the named caller, provider and contract. Expand any long group to see all entries. Proposed relationships are omitted. These findings come from saved definitions or the current draft.

* **Permission not documented** means an HTTP or RPC declaration lacks an explicit permission. Verify the target policy before treating that endpoint as protected.
* **No matching delivery** compares the caller, provider, HTTP method and exact path with enabled generated operations. A hand-written client can still exist. A match alone cannot establish equivalent policies, versions or payloads.
* **Overlapping delivery targets** checks for multiple deliveries from the same source module and trigger to the same target module, method and path within a tenant and organization. Two distinct status pairs run on different decisions. A delivery covering every change overlaps each matching pair. Confirm that each delivery should produce an independent effect.
* **Different contract versions** compares a provider's named operation across callers. The protocol, method and path must match. Review the contract diff before retiring a version. An external provider stays separate from a local service with the same name.
* **Single intermediaries** shows one path per service whose removal would disconnect two other services. If the path is A → B → C, no enabled route from A to C avoids B. A disabled link or proposed relationship cannot supply a fallback. The diagram describes connectivity. It cannot establish forwarding, payload compatibility, redundancy or an actual outage.

* **Shared providers** lists distinct callers. Review their failure and retry behavior. **Review data access** calls out declared data dependencies so the owners can confirm that no private storage is shared.

Select the arrow beside a contract finding or intermediary to inspect its exact location on the map. Browser Back reopens the drawer at the finding and restores the search. Groups with more than six results open on demand. Use **Show more findings** for subsequent pages of up to 24.

Inspect the local evidence for browser comparisons. To check a live sender and receiver, see [trace export](GO.md#trace-a-delivery-across-services).

### Schedule events and webhooks

Choose **Delivery policy → First delivery**. **After commit** preserves the previous behavior. **Every minute** and **Hourly** use the next whole UTC minute or hour. **Daily** uses a 24-hour UTC clock such as 17:45. A change at exactly 17:45:00 is eligible the following day. Increase the contract version when changing a schedule and drain the old queue before replacement. Removing the schedule returns new changes to immediate delivery. The two contract documents expose the setting as `x-first-delivery-utc` on the mapped payload.

The sender saves each mapped payload and its first eligible time with the business change. The worker can deliver overdue items after a restart. **Pending** shows the due time. Retries follow the existing backoff policy. The schedule never runs a command without an originating change, merges records or releases an earlier failed record out of order. Synchronous REST stays immediate. See verification and limitations.

### Trigger a compensating entry on a completed decision

Start in [Workflow → Transition deliveries](PLATFORM-WORKFLOWS.md#send-a-delivery-after-a-status-change) to view the matching contracts and add the effect for a specific status pair. You can also configure it from the architecture map.

On a source module with declared transitions, choose **Trigger → changeStatus**. **When status changes** can select any completed change or one directed edge. Each filter is part of the versioned contract. Both API documents include the ordered status pair under `x-trigger-transition`. A partial vote, adoption of a policy or unrelated transition cannot dispatch that filtered command. Recheck published contracts before retiring a status. Older links continue to match any completed status change.

For recovery, configure the three independent decisions in the workflow editor. Map the performance edge to a receiving ledger and the compensation edge to a reversal collection owned by the receiver. Map an immutable business reference and amount. Require the receiver to validate the reference and scope according to its own rules. Confirm the first operation and the failure before requesting compensation. The recovery is an independently authorized entry. It never deletes or edits the other service’s original data. Delayed receivers can process separate messages in a different order. Use the monitor and reconcile both entries before treating a case as settled.

With KIMEPOP_LINKS_RECOVERY=1, tests/service-links-live.cjs passed both generated SQLite directions in 91.92 seconds. The first run used different test tenants and sent no charge. Matching the two tenant declarations allowed the first entry. The test generated, upgraded and rebuilt both projects, preserved the authored note, restarted the source after failure and rejected both prior actors. Concurrent authorized compensation returned 200 and 409. A replay returned 409. After receiver restart one original and one reversal of three units matched by reference, for a net quantity of zero. The human session authority is a synthetic loopback fixture. The application endpoints, delivery workers and stores are real. This covers human-confirmed compensation. There is no autonomous inference of failure or distributed transaction.

### Deliver a child record

In **Integrations → New integration**, choose the child by its full module name. The editor derives the route from every segment, including custom plurals and base paths. In **Map fields**, the row labelled **Parent ID** is required. Use the immediate parent's ID from the receiving service. The services keep separate databases. A known parent in another service cannot satisfy this requirement.

The generated sender reports a failed delivery when the receiver cannot resolve the parent. Check the sender's committed record before retrying. Inspect the delivery and restore the parent only through the owning service's authorized workflow.

Run the focused API checks with `KIMEPOP_LINKS_NESTED=1 node --test --test-name-pattern='child collection' tests/service-links-live.cjs`. Use the private PostgreSQL fixture above for the second run.

### Follow one decision across deliveries

From **Architecture → Map view → Workflows**, select the sending service. The workflow shows which transitions are defined. For an observed result, open a saved workspace, start the managed services and choose **Refresh deliveries**. Check the transition and contract, choose **Inspect** next to its name, then open **Recent attempts → Trace deliveries**. Switching services keeps each sender's results separate. You can also start from **Activity** for an enabled integration.

Each row pairs an outgoing attempt with the receiver's committed span when the receiver can confirm it. Other contracts appear together only for the same saved change, operation, module, sender, organization and tenant within that trace. Retries have their own rows. Older work without a change identifier carries a warning because the same trace ID can cover multiple decisions. Check the contract and destination before any recovery action. Missing or expired observations leave the outcome unknown.

**Refresh trace** reads the sender and each involved receiver. It never replays work. Return to **Activity** to review a specific failed delivery. The original business decision survives a delivery outage. Once the receiver is healthy, the authorized operator can requeue that exact delivery and look up the receipt after restart.

See the service tests and screenshots.

### Inject a typed sender

An outbound contract now adds an interface to the sender's generation preview. In Go, accept `integrations.Sender_record_invoice` in the consumer and pass `integrations.ServiceClient{}` when wiring the generated adapter. Its method `Send_record_invoice` delegates to the existing function, including delivery ID, stream and sequence for ordered links. A named receipt retains its declared type. Each generated assignment checks conformance at compile time.

For Node.js consumers, import the `Sender_record_invoice` type from `./integrations/senders` and pass the existing `./integrations/client` module. The field type comes from the generated function signature. Replace the example suffix with the contract ID, changing hyphens to underscores. Inbound-only owners receive no sender file.

A reviewed integration change adds the file to older projects. The preview rejects an existing, different file at that path. Keep authored implementations outside generated files. To roll back, use the matching reviewed backup and restore the prior contract on both owners after outstanding work has drained. Restore the old sender file if one existed. Keep operator credentials and databases outside source recovery.

### Review compatibility before writing

Edit an existing contract and choose **Review integration**. **Compatibility changes** compares the saved binding with the pending one. It identifies a changed receiver, operation, URL, permission, scope or receipt type, removed mappings, newly required fields, altered field types and changed transformations. Field order, optional additions and retry settings alone produce no warning. Existing version checks still reject changing the wire format at the same version. Review clients at both ends before changing a binding with work in flight.

**Check dependencies** flags an HTTP permission that differs from every enabled delivery with the same caller, provider, verb and path. Proposed links and disabled routes cannot supply a match. This compares declarations. Use the generated application's permission checks for enforcement.

### Monitor service readiness

In **Delivery activity**, use **Check services** for one observation or **Watch services** to repeat it while the tab is visible. The host checks the owned process, current revision and saved contract. A successful monitor response and a successful database readiness check have separate labels. Older health endpoints are identified separately. An absent, mismatched, stopped or unsupported service cannot receive a ready count.

The next sample runs 15 seconds after a check finishes. The view retains at most 20 observations while open. Use **Stop watching** to keep the counts on screen or close the drawer to discard them. These observations are local samples. They cannot establish uninterrupted availability between checks or a production uptime percentage.

In **Observed traffic**, choose **Refresh traffic**. **No recorded use** requires an enabled link with confirmed zero attempts and no pending or failed messages for the current binding. Missing monitors and stale versions remain unavailable. Review other versions and check with the service owner before retiring a link.

### Review a provider outage

In Architecture, open **Integrations → Check dependencies**. Choose an **Unavailable service**. The review uses one shortest path to each potential HTTP or RPC caller, assuming each synchronous call requires a response. A loop never counts the original provider as its own caller. Proposed calls, events and identifiers do not propagate an outage. The separate deliveries list shows enabled outbox links to affected receivers and the maximum attempts before manual replay. It excludes senders on the unavailable service. Committed writes survive a queued delivery failure. This analysis sends no requests and changes no configuration.

**Matching operations across providers** groups declared HTTP or RPC operations with the same contract, version, method and path across distinct service owners. Compare both owners before consolidating a service. Repeated callers of a single provider, proposed links and different versions do not establish duplication.

### Document safeguards on an existing dependency

In **Connect services** or **Edit dependency**, select **Authentication**, **On failure** and **Data access**. Leave an unknown value at **Not documented**. Selecting **None** for authentication states that the call is anonymous. An anonymous endpoint with no declared permission appears in **Unprotected endpoints**. The checks also distinguish explicit access denial, direct database access and no handler. An owner can return from a finding to its exact relationship on the map. Proposals are excluded.

Only an optional safeguards object in project.kimepop.json changes. The Go and JavaScript hosts validate the closed list of values. The declaration is descriptive. Selecting a value does not configure authentication, authorize a call, alter a receiver or start a database connection. Enabled generated deliveries continue to require service credentials. Keep secrets out of the record.

### Retain confirmed delivery receipts

In **Delivery policy**, turn on **Keep delivery receipts** and review the version before generating both owners. A changed policy requires a higher contract version. Existing contracts omit `auditReceipts` and keep their earlier behavior. Enabling the option publishes `auditReceipts: true` in the versioned contract and `x-audit-receipts` on the generated schema. The setting applies to outbox deliveries, including immediate dispatch after commit. A standalone client call does not use the outbox.

The sender records the successful attempt in its own store in the same transaction that removes the queue entry. It retains the delivery, change and trace identifiers, binding, link, attempt count, HTTP status and UTC confirmation time. Receipt rows do not contain the mapped body, credentials or lease. A duplicate acknowledgement can confirm an earlier delivery. A pending or failed attempt has no confirmed receipt. An interrupted sender can recover a claim with its original key.

Open **Activity → Delivery queue → Audit** for one enabled sender and version. The authenticated monitor accepts `queue=confirmed` with the existing link, version and optional cursor. A page lists up to 32 confirmations in ID order. Match change IDs to group effects of a single workflow change. The trace ID alone may belong to several changes. Audit entries have no replay action.

The receipt store grows with successful deliveries. Keep it in the service backup and apply the owner's approved retention rules. Disabling the setting stops new receipt collection for the updated contract. Prior bindings remain private and do not appear under a newer version. Export any required evidence under the existing access policy before retiring the old version. No automatic deletion is performed.

### Choose sender authentication

Open Architecture → Integrations → Edit → Map fields → Delivery policy. The default service bearer token reads the outgoing link's `_TOKEN` setting. To have the client obtain a fresh token for each attempt, choose **OAuth client credentials** and review the next version on both owners. Only `clientCredentials: true` is stored. The receiving service still validates the exact service identity, permission, tenant and organization. Configure the issuer to issue those claims for that client and the target audience.

For this option, bind the usual link prefix plus `_ORIGIN`, `_TOKEN_URL`, `_CLIENT_ID` and `_CLIENT_SECRET` in the sending environment. Set `_TOKEN_CA_FILE` only if a separate PEM trust root is necessary for the issuer. The issuer must be HTTPS without user information, query or fragment. Both generated senders authenticate with HTTP Basic, request the contract permission as the single scope and require a Bearer access token. Token acquisition and delivery share one deadline. The transport never follows redirects or falls back to the static token. Temporary errors use the existing retry budget. Check the identity binding before replaying a failed grant. To revert, review a fresh version using the service bearer option and restore the original environment binding.

### Route work through a named queue

Choose **Message queue** in the Protocol picker. Enter a queue name unique within the sending service and select the one receiving contract. Inspect both generated AsyncAPI documents. The queue name is stored in the channel field `topic`, carried as `X-Kimepop-Queue` and required by the receiving route. An event header cannot substitute for it. Both owners must agree on the binding. Version changes require draining the previous queue.

This is a durable database-backed point-to-point queue. The sender stores work atomically with the record, leases a message for delivery, and settles only after the receiver acknowledges the delivery ID. The receiver stores its deduplication receipt with its own write. Activity shows pending work and failed deliveries and supports controlled replay. Use separate queues to deliver to different owners. No broker or shared database is required. There is no AMQP endpoint, consumer group administration or FIFO guarantee.

### Send a follow-up after a received create

On a module that receives an existing integration, choose **create** and an asynchronous protocol. The **Create trigger** picker defaults to **Local create**. To react only to deliveries from one incoming integration, select its contract ID and version. Verify the tenant, organization, permission, field mapping and receiving endpoint. Enable the incoming link before its follow-up. Save and regenerate the owners. A version change to the incoming contract requires removing or reconfiguring dependent bindings before publication.

The intermediate service writes its receipt, its own record and the next queued message in the same transaction. A local create or a duplicate receipt cannot start this flow. A follow-up cannot be selected as another follow-up’s trigger. Use a workflow decision and separately scoped compensating entry for business reversal. No multi-service rollback takes place.

### Bind a compensating entry to an original effect

On a second status transition, choose **Compensates** and the original contract and version. Both links must belong to the same sending module and receiving owner and use the same tenant, organization, mapping order and field conversions. The return transition ends at the original starting status. Choose a distinct receiving collection for a reversal ledger. Match the original values exactly. Configure independent approval, reason and separation of duties on the original workflow. The communication setting grants no decision authority.

The sender keeps one private entry per active effect and source record. The entry contains a digest and delivery identity. The initial commit reserves the effect. An acknowledgement makes it eligible for compensation. An unconfirmed effect, changed mapped data or repeated reversal conflicts with the new transaction. An accepted reversal stores an independent delivery and remains reserved until its own acknowledgement. If either delivery fails, recover its original ID through Activity. Complete pending effects before changing the version or removing the pair. The feature does not retroactively enroll effects created before it was enabled. Omitting the binding preserves existing independent transitions.

### Synchronize a read model

For two Go services, use a **create** trigger and **Event**, then select **Synchronize creates and updates**. Add two public fields to the receiving collection, `sourceStream:string!` and `sourceSequence:integer!`. Neither field should be unique on its own. The contract reserves both names. Only the validated ordered headers supply them. Map the remaining public values. The ordered channel requires both the source create and update operations.

Each source record has its own opaque stream and increasing position within this contract version. The receiver appends a snapshot when it accepts the next position. Read the greatest sourceSequence per sourceStream for current state. A repeated delivery ID returns a receipt. A different ID with a stale position conflicts. A gap waits for the missing delivery. Check Activity and recover that message before retrying later positions. Dropping pending work or resetting the counter can break continuity.

Declare a separate contract in the opposite direction for data owned by the other service. Local changes do not overwrite the other owner's record. Existing records enter the stream on their next eligible change. No historical backfill, delete propagation, arbitrary multi-writer merge or Node.js ordering is provided. Retain prior contract versions when interpreting old snapshots.

### Deliver to an external webhook

Choose **Webhook** and select **External system** under **Webhook receiver**. The selected module is the contract owner. It defines the POST path, permission and scalar schema expected from the independent implementation. It keeps its generated contracts for review and rejects this machine identity at its own collection. Existing links continue to use generated receivers. Only the explicit `externalWebhook: true` option selects the separate binding.

Bind `KIMEPOP_EXTERNAL_` followed by the normalized link ID and the same suffixes as the selected sender authentication method. Never reuse an internal service credential. The design cannot contain a hostname, token or secret. Require HTTPS outside isolated loopback development. The external receiver must check the principal, action, tenant, organization and version, deduplicate Idempotency-Key, and return the same X-Kimepop-Receipt value with a successful JSON acknowledgement. Configure this on the independent system before enabling the link. Check sender receipts in Activity. The builder cannot inspect the external system’s private spans. An unknown result must be reconciled with that system before a manual retry. Reverting requires a reviewed contract version and new internal bindings.

### Ordered Go deliveries during restart

For each ordered source record, the generated sender checks the earliest outstanding sequence before it claims a delivery. A second worker leaves the next change queued while the preceding event has a lease or is waiting for retry. A dead letter holds up later changes to that record until the operator resolves and redrives it. Other records remain eligible under the contract's normal breaker policy. Receiver sequence checks, original delivery identifiers and deduplication still apply.

On a normal stop the generated Go server closes HTTP intake, stops taking new work, then waits for current attempts to settle within the existing shutdown deadline. A forced stop or expired deadline can leave a lease in the database. Wait for its recorded expiry before diagnosing a stuck delivery. Do not reset the stream or bypass the pending event. Inspect the sender's pending and failed deliveries and compare confirmed receipts against the owning receiver.

Fresh and recognized stock entry points include this hook. For an authored entry point, retain the result of `core.LinkShutdown(handler)` immediately after `core.Handler` creates the service handler, before wrapping it in HTTP middleware. Invoke the returned function with the shutdown context after a successful HTTP shutdown and before closing the database. Report any error and leave the outbox intact. To roll back, restore the earlier verified application and its authored entry point together. The change reuses existing outbox, dead-letter and receipt data without a schema migration.
