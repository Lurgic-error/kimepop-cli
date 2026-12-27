# Apply changes to a reviewed QuerySet

Use the [snapshot QuerySet](ADVANCED-QUERIES.md) to prepare a command from records a caller may inspect. Send that command once through the owning module's authenticated bulk route. Each service uses its existing action permission, record policy, validator and audited repository. A command carries the reviewed versions and gives the caller no new permissions.

## Choose the affected records

Start with an authorized list or report projection containing the actual module ID and version. Include only the public scalar fields needed for the change. Keep the selection within one module and one authorization scope. Inspect the IDs, count and proposed changes before sending. A paginated list covers only the rows loaded into the snapshot.

In a generated Go project, import its `internal/analytics` package. This example uses a previously authorized slice of `analytics.Row` values.

```go
selected := analytics.Query(rows, "claimId", "version", "quantity").
    Filter(analytics.Where("quantity", "exact", 1)).
    OrderBy("claimId")
command, err := selected.Update("claimId", analytics.Row{"quantity": 2})
if err != nil {
    return err
}
body, err := json.Marshal(command)
if err != nil {
    return err
}
// Send body with the application's authenticated HTTP client.
```

Node.js uses the same wire format. The client below is the application's authenticated request function.

```js
import { query, condition } from "./src/core/utils/query.mjs";

const selected = query(rows, ["claimId", "version", "quantity"])
  .filter(condition("quantity", "exact", 1))
  .orderBy("claimId");
const command = selected.update("claimId", { quantity: 2 });
const response = await client("/api/v1/claims/bulk", {
  method: "PATCH",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(command)
});
```

| Go | Node.js | Route relative to the module |
| --- | --- | --- |
| `Update(idField, changes)` | `update(idField, changes)` | `PATCH /bulk` |
| `BulkUpdate(idField, patches)` | `bulkUpdate(idField, patches)` | `PATCH /bulk` |
| `Archive(idField, reason)` | `archive(idField, reason)` | `PATCH /bulk/archive` |
| `Restore(idField)` | `restore(idField)` | `PATCH /bulk/restore` |
| `Delete(idField, reason)` | `delete(idField, reason)` | `DELETE /bulk` |

For different changes per record, pass a Go `map[string]analytics.Row` or JavaScript `Map` keyed by ID. Include one patch for every selected record and no others. Both builders detach the patch values and keep the selection order. Archive and permanent delete require a nonblank reason of at most 1,000 Unicode code points. Recheck the selected records before permanent deletion.

An update for two rows has this JSON body.

```json
{
  "op": "update",
  "queryBatch": [
    { "claimId": "a", "version": 3, "quantity": 4 },
    { "claimId": "b", "version": 8, "quantity": 2 }
  ]
}
```

Lifecycle commands use just the ID and version in each entry, with a top-level `reason` where required. The service verifies that the action matches the route, the batch contains 1–100 distinct string IDs and each version is a positive safe integer. Protected, conditionally hidden and server-owned fields are excluded. Use the module's dedicated status and review operations for workflow decisions.

## Commit and reconcile

Go passes the entire command through its existing application transaction. Node.js opens one SQL transaction around the generated controller and uses the audited single-record operations inside it. A controller error rolls back earlier rows and journal entries. Node.js queues generated event publications until commit. Subscribers remain best effort. Use a transactional outbox for required delivery. Authored code must keep irreversible external effects out of the transaction.

On success check every returned ID and its incremented version, or the deleted count for permanent deletion. A malformed selection returns 400. A denied request can return 403. A stale version returns 409. Reload the authorized records and review the changes again. After a lost response, check current versions and available history before deciding whether another change is needed.

Both generated services must support the new envelope on the selected module's bulk route. Older generated services reject a command because it contains neither legacy `items` nor `ids`. Never retry a rejected command using the legacy payload. Existing unversioned callers keep their previous behavior. The Node.js command path requires an authenticated, guarded route and audited SQL storage. Unsupported transaction contexts fail before execution. SQLite and PostgreSQL are covered by the local service tests. No direct SQL update, cross-service write or database migration is required.

## Verify locally

Use the local dependencies described in [Go parity](GO-PARITY.md), including the private PostgreSQL tools in `KP_PRIVATE_PG_BIN`. Run from the repository root.

```sh
go test -race ./internal/analytics ./internal/core -run 'TestScopedMutations|TestReviewedSealedFields'
mkdir -p tmp/query-writes
go build -o tmp/query-writes/go ./cmd/kimepop-go
KIMEPOP_GUI_TEST_GO="$PWD/tmp/query-writes/go" node --test tests/query-mutations.cjs
```

The tests generate disposable Go and Node.js services, exercise signed loopback requests, check a stale second row and rollback of the first row's audit, race two reviewed writes, deny a second owner's record and verify lifecycle changes. SQLite fixtures also build and restart after upgrade and regeneration with an authored test intact. A separate Node.js test uses an in-memory SQLite transaction and a simulated controller to check event timing. These checks cover the service API. They do not exercise a user interface or authorize deployment.

### Local verification record

The development tree based on `768c9690a8487a82fa3ae4458f508e50da8c8d47` included uncommitted changes. The first generated services returned 400 for a reviewed stale batch. After implementation both returned 409 and left the earlier record and its audit unchanged. Two simultaneous commands produced one success and one conflict. The successful command advanced each version and journal count once.

| Check | Evidence |
| --- | --- |
| Go 1.26.12 with SQLite 3.54.1 and PostgreSQL 16.16 | Generated HTTP services passed both cases. The fixture checked journal counts in its own private database. |
| Node.js 25.9.0 with SQLite 3.53.2 and PostgreSQL 16.16 | Generated HTTP services passed both cases. The fixture read journal counts through the authorized audit endpoint. |
| Deletion | Both owner lists were empty after deletion. Go returned 404 on the deleted detail. Node.js returned 403 under creator scope. |
| Node.js event delivery | A simulated controller could originally shorten its input and return partial success. With a separate copy of the reviewed IDs, the transaction rejects partial completion and suppresses the queued event. |
| Compatibility | The existing unversioned Node.js scoped bulk test passed on SQLite. Go's body validation tests passed. |

This evidence covers local fixtures. It does not establish production readiness, MongoDB support for this feature or complete Django API equivalence.
