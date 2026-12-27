package core

import (
	"net/http/httptest"
	"slices"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/integration"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func linkedOrder(t *testing.T, trigger string) (*store.DB, Module, *linkJournal) {
	t.Helper()
	db, err := store.Open(t.Context(), "sqlite", ":memory:", nil, store.WithOutbox)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	var m Module
	m.Key, m.ID, m.Prefix = "order", "orderId", "ORDER"
	m.Fields = map[string]schema.Field{"code": {Type: "string"}, "note": {Type: "string"}}
	m.Validate = func(Record) error { return nil }
	m.Authorize = func(_ Record, _ string, row Record) bool { return row["code"] != "denied" }
	link := integration.Link{ID: "record-invoice", Version: 1, Protocol: "event", SourceModule: m.Key, Trigger: trigger,
		Mappings: []integration.Mapping{{From: "code", To: "reference", Type: "string", Required: true, Transform: "uppercase"}}}
	journal := &linkJournal{engine: &serviceLinks{repo: db, wake: make(chan struct{}, 1)}, response: httptest.NewRecorder(), sources: []integration.Link{link}, trace: integration.RandomHex(16)}
	return db, m, journal
}

func checkLinkedOrders(t *testing.T, db *store.DB, journal *linkJournal, count, events int, want ...string) {
	t.Helper()
	for _, table := range []string{"kp_audit", "kp_outbox"} {
		var got int
		if err := db.QueryRow("SELECT count(*) FROM " + table).Scan(&got); err != nil || got != events {
			t.Fatalf("%s count %d, want %d, error %v", table, got, events, err)
		}
	}
	var linked []string
	var orders, pending int
	err := db.Transaction(t.Context(), func(tx Tx) error {
		if err := tx.Visit("order", application.Query{}, func(Record) bool { orders++; return true }); err != nil {
			return err
		}
		stats, err := readLinkStats(tx, journal.sources[0])
		if err != nil {
			return err
		}
		pending = stats.Pending
		return tx.Visit(linkOutbox, application.Query{}, func(row Record) bool {
			task, err := linkTask(row)
			reference, ok := task.Payload["reference"].(string)
			if err != nil || !ok || len(task.Payload) != 1 || task.TraceID != journal.trace || task.ID == "" || task.Binding != binding(journal.sources[0]) {
				t.Error("invalid or excessive delivery payload")
				return false
			}
			linked = append(linked, reference)
			return true
		})
	})
	if err != nil {
		t.Fatal(err)
	}
	slices.Sort(linked)
	if orders != count || pending != len(want) || !slices.Equal(linked, want) {
		t.Errorf("orders %d, pending %d, deliveries %d, want %d orders and %d matching deliveries", orders, pending, len(linked), count, len(want))
	}
}

func TestLinksOnlyForCompletedWorkflowTransition(t *testing.T) {
	db, m, journal := linkedOrder(t, "changeStatus")
	m.Statuses = []string{"submitted", "approved"}
	m.InitialStatus = "submitted"
	m.Transitions = map[string][]string{"submitted": {"approved"}}
	m.WorkflowPolicy = &schema.WorkflowPolicy{Version: 1, Guards: []schema.WorkflowGuard{{From: "submitted", To: "approved", Independent: true, Reviewers: []schema.WorkflowReview{{Permission: "review:finance", Count: 2}}}}}
	var seen []string
	m.OnEvent = func(e Event) { seen = append(seen, e.EventName) }
	svc := application.New(db, []Module{m}, Auth{})
	ctx := application.WithDeliveryJournal(t.Context(), journal)
	data, _, err := svc.Execute(ctx, application.Request{Module: m, Route: schema.Route{Action: "create", Event: "ORDER_CREATED"}, Actor: Record{"userId": "maker"}, Items: []Record{{"code": "a"}}})
	if err != nil {
		t.Fatal(err)
	}
	id := data.(Record)[m.ID].(string)
	transition := func(actor, to, grant string) string {
		t.Helper()
		out, _, err := svc.Execute(ctx, application.Request{Module: m, ID: id, Route: schema.Route{Action: "changeStatus", Event: "ORDER_STATUS_CHANGED"}, Actor: Record{"userId": actor}, Grants: []string{"workflow:human", grant}, Items: []Record{{"status": to, "reason": "reviewed"}}})
		if err != nil {
			t.Fatal(err)
		}
		return out.(Record)["status"].(string)
	}
	prior := 1
	m.WorkflowPolicy.Version, m.WorkflowPolicy.MigrateFrom = 2, &prior
	if transition("migrator", "submitted", "workflow:migrate") != "submitted" || len(seen) != 2 || seen[1] != "ORDER_WORKFLOW_MIGRATED" {
		t.Fatal("missing policy adoption")
	}
	checkLinkedOrders(t, db, journal, 1, 2)
	if transition("reviewer1", "approved", "review:finance") != "submitted" || len(seen) != 3 || seen[2] != "ORDER_WORKFLOW_REVIEWED" {
		t.Fatal("missing partial vote")
	}
	checkLinkedOrders(t, db, journal, 1, 3)
	if transition("reviewer2", "approved", "review:finance") != "approved" || len(seen) != 4 || seen[3] != "ORDER_STATUS_CHANGED" {
		t.Fatal("missing quorum")
	}
	checkLinkedOrders(t, db, journal, 1, 4, "A")
}

func TestLinksBulkCreateStagesEachRecordAtomically(t *testing.T) {
	db, m, journal := linkedOrder(t, "create")
	var seen []Event
	m.OnEvent = func(e Event) { seen = append(seen, e) }
	svc := application.New(db, []Module{m}, Auth{})
	submit := func(rows ...Record) error {
		_, _, err := svc.Execute(application.WithDeliveryJournal(t.Context(), journal), application.Request{Module: m, Route: schema.Route{Action: "create", Event: "ORDER_BULK_CREATED", Bulk: true}, Actor: Record{"userId": "maker"}, Items: rows})
		return err
	}
	if err := submit(Record{"code": "a", "note": "unmapped"}, Record{"code": "b"}, Record{"code": "a"}); err != nil {
		t.Fatal(err)
	}
	if len(seen) != 1 || seen[0].EventName != "ORDER_BULK_CREATED" || seen[0].Metadata["count"] != float64(3) || seen[0].Entity != nil {
		t.Fatal("expected one aggregate audit notification")
	}
	checkLinkedOrders(t, db, journal, 3, 1, "A", "A", "B")
	if err := submit(Record{"code": "c"}, Record{"note": "missing destination field"}); err == nil {
		t.Fatal("accepted an unmappable row")
	}
	if err := submit(Record{"code": "c"}, Record{"code": "denied"}); err == nil {
		t.Fatal("accepted an unauthorized row")
	}
	if len(seen) != 1 {
		t.Fatal("published rolled-back changes")
	}
	checkLinkedOrders(t, db, journal, 3, 1, "A", "A", "B")
}

func TestLinksExcludeIdentityBatchRows(t *testing.T) {
	// The normal route binder already refuses identity modules. A journal
	// attached by other application wiring must not see those row details.
	for _, key := range []string{"auth", "roles"} {
		t.Run(key, func(t *testing.T) {
			db, m, journal := linkedOrder(t, "create")
			m.Key, m.IAM = key, key == "roles"
			journal.sources[0].SourceModule = key
			svc := application.New(db, []Module{m}, Auth{})
			_, _, err := svc.Execute(application.WithDeliveryJournal(t.Context(), journal), application.Request{
				Module: m, Route: schema.Route{Action: "create", Event: "BATCH_CREATED", Bulk: true},
				Actor: Record{"userId": "operator"}, Items: []Record{{"code": "a"}, {"code": "b"}},
			})
			if err != nil {
				t.Fatal(err)
			}
			if journal.queued != 0 {
				t.Fatal("identity batch rows reached the delivery journal")
			}
		})
	}
}
