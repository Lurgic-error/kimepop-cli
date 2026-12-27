package application

import (
	"context"
	"testing"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func TestQualifiedReviewerExpiry(t *testing.T) {
	const id = "record-one"
	submitted := time.Date(2026, 12, 1, 9, 0, 0, 0, time.UTC)
	maker := Record{"userId": "maker"}
	m := Module{
		Validate: func(Record) error { return nil },
		Authorize: func(actor Record, operation string, row Record) bool {
			return actor["record"] == row["claimId"] && (operation != "find" || actor["mayInspect"] == true)
		},
	}
	m.ID, m.Key, m.Prefix = "claimId", "claim", "CLAIM"
	m.Statuses = []string{"submitted", "approved", "returned"}
	m.Actions = []string{"find", "changeStatus"}
	m.Routes = []schema.Route{{Action: "find", Permission: "claim:read"}, {Action: "changeStatus", Permission: "claim:changeStatus"}}
	m.WorkflowPolicy = &schema.WorkflowPolicy{Version: 1, Guards: []schema.WorkflowGuard{{
		From: "submitted", To: "approved", Reviewers: []schema.WorkflowReview{{Permission: "review:legal", Count: 1}}, ClaimMinutes: 1,
	}}}
	first := Record{m.ID: id, "status": "submitted", "version": 1, "createdBy": maker, "lastModifiedBy": maker}
	if _, err := (Service{}).enforceWorkflow(m, nil, first, maker, nil, "create", "", submitted.Format(time.RFC3339), nil); err != nil {
		t.Fatal(err)
	}
	db := &memoryUnit{record: first}
	clock := submitted
	app := New(db, []Module{m}, Auth{}).WithRecordSources(func() time.Time { return clock }, nil)
	run := func(who, grant, action string, inspect bool, permitted bool) {
		t.Helper()
		body := Record{"reason": "Ref.123", "version": db.record["version"]}
		if action == "vote" {
			body["status"] = "approved"
		} else {
			body["reviewTask"] = Record{"action": action, "to": "approved"}
		}
		actor := Record{"userId": who, "record": id, "mayInspect": inspect}
		input := Request{Module: m, Route: m.Routes[1], ID: id, Actor: actor, Items: []Record{body},
			Grants: []string{"claim:read", "claim:changeStatus", "workflow:human", grant}}
		previous := db.saved
		if permitted {
			if _, _, err := app.Execute(context.Background(), input); err == nil || previous != db.saved {
				t.Fatalf("%s acted on a static role snapshot", action)
			}
		}
		input.LiveSession = true
		data, _, err := app.Execute(context.Background(), input)
		if permitted {
			if err != nil {
				t.Fatalf("%s expected to succeed, got %v", action, err)
			}
			db.record = data.(Record)
			if db.audit.Actor["userId"] != who || db.audit.Reason != "Ref.123" || db.audit.Version != db.saved {
				t.Fatal("audit must describe the routing operation")
			}
		} else if err == nil || previous != db.saved {
			t.Fatalf("%s changed the record without authorization", action)
		}
	}
	run("person", "review:legal", "request", false, false)
	run("person", "review:legal", "request", true, true)
	run("coordinator", "workflow:assign", "assign", false, false)
	clock = submitted.Add(59 * time.Second)
	run("coordinator", "workflow:assign", "assign", true, true)
	if db.audit.EventName != "CLAIM_REVIEW_ASSIGNED" || db.record["status"] != "submitted" ||
		db.record["lastModifiedBy"].(Record)["userId"] != "maker" {
		t.Fatal("routing must preserve the original editor and status")
	}
	clock = submitted.Add(time.Minute)
	run("person", "review:legal", "vote", true, false)
	run("person", "review:legal", "request", true, true)
	clock = clock.Add(time.Minute)
	run("coordinator", "workflow:assign", "assign", true, false)
	run("person", "review:legal", "request", true, true)
	run("coordinator", "workflow:assign", "assign", true, true)
	run("person", "review:legal", "vote", false, false)
	run("person", "review:legal", "vote", true, true)
	if db.record["status"] != "approved" || db.audit.EventName == "CLAIM_REVIEW_ASSIGNED" {
		t.Fatal("a fresh, qualified vote did not complete")
	}
}
