package application

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

// A policy receipt never replaces the current source, caller or version checks.
func TestWorkflowDecision(t *testing.T) {
	const id = "decision-1"
	m := Module{
		Validate: func(Record) error { return nil },
		Authorize: func(actor Record, operation string, _ Record) bool {
			return operation == "changeStatus" || operation == "find" && actor["record"] == id
		},
	}
	m.ID, m.Key, m.Prefix = "claimId", "claim", "CLAIM"
	m.Statuses, m.Actions = []string{"submitted", "returned"}, []string{"find", "changeStatus"}
	m.Routes = []schema.Route{{Action: "find", Permission: "claim:read"}, {Action: "changeStatus", Permission: "claim:changeStatus"}}
	raw := `{"version":1,"guards":[{"from":"submitted","to":"returned","independent":true,"permission":"claims:reject","reason":true,"decision":"reject"},{"from":"returned","to":"submitted","permission":"claims:resubmit","reason":true,"decision":"resubmit"}]}`
	if err := json.Unmarshal([]byte(raw), &m.WorkflowPolicy); err != nil {
		t.Fatal(err)
	}
	maker := Record{"userId": "maker"}
	initial := Record{m.ID: id, "status": "submitted", "version": 1, "createdBy": maker, "lastModifiedBy": maker}
	began := time.Date(2026, 12, 1, 9, 0, 0, 0, time.UTC)
	if _, err := (Service{}).enforceWorkflow(m, nil, initial, maker, nil, "create", "", began.Format(time.RFC3339), nil); err != nil {
		t.Fatal(err)
	}
	db := &memoryUnit{record: initial}
	app := New(db, []Module{m}, Auth{}).WithRecordSources(func() time.Time { return began }, nil)
	test := func(who, target, right string, allowed bool) {
		t.Helper()
		attempt := func(live, reviewed, read, bulk, success bool) {
			t.Helper()
			item := Record{"status": target, "reason": "Case-123"}
			if reviewed {
				item["version"] = db.record["version"]
			}
			actor := Record{"userId": who}
			if read {
				actor["record"] = id
			}
			r := Request{Module: m, Route: m.Routes[1], ID: id, Actor: actor, Items: []Record{item}, LiveSession: live,
				Grants: []string{"claim:read", "claim:changeStatus", "workflow:human", right}}
			r.Route.Bulk = bulk
			previous := db.saved
			data, _, err := app.Execute(context.Background(), r)
			if !success {
				if err == nil || db.saved != previous {
					t.Fatalf("accepted an unauthorized decision by %s", who)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			db.record = data.(Record)
			if db.record["status"] != target || db.audit.Actor["userId"] != who || db.audit.Reason != item["reason"] {
				t.Fatal("decision and audit differ")
			}
		}
		attempt(false, true, true, false, false)
		attempt(true, false, true, false, false)
		attempt(true, true, false, false, false)
		attempt(true, true, true, true, false)
		attempt(true, true, true, false, allowed)
	}
	test("maker", "returned", "claims:reject", false)
	test("reviewer", "returned", "claims:*", false)
	test("reviewer", "returned", "claims:reject", true)
	test("reviewer", "submitted", "claims:resubmit", false)
	test("maker", "submitted", "claims:resubmit", true)
}
