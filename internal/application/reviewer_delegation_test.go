package application

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

// Use the application transaction, including a reloaded snapshot at each
// revision. A coordinator never gains the right to vote on a routed item.
func TestReviewDelegation(t *testing.T) {
	const id = "item-1"
	const reviewer, router = "review:legal", "workflow:assign"
	began := time.Date(2026, 12, 1, 9, 0, 0, 0, time.UTC)
	maker := Record{"userId": "maker"}
	m := Module{
		Validate: func(Record) error { return nil },
		Authorize: func(actor Record, operation string, row Record) bool {
			return actor["record"] == row["claimId"] && (operation == "find" || operation == "changeStatus")
		},
	}
	m.ID, m.Key, m.Prefix = "claimId", "claim", "CLAIM"
	m.Statuses = []string{"submitted", "approved", "returned"}
	m.Actions = []string{"find", "changeStatus"}
	m.Routes = []schema.Route{{Action: "find", Permission: "claim:read"}, {Action: "changeStatus", Permission: "claim:changeStatus"}}
	raw := `{"version":1,"guards":[{"from":"submitted","to":"approved","reviewers":[{"permission":"review:legal","count":1}],"claimMinutes":15,"delegateMinutes":3,"withinMinutes":10,"escalation":"claims:late"}]}`
	if err := json.Unmarshal([]byte(raw), &m.WorkflowPolicy); err != nil {
		t.Fatal(err)
	}
	initial := Record{m.ID: id, "status": "submitted", "version": 1, "createdBy": maker, "lastModifiedBy": maker}
	if _, err := (Service{}).enforceWorkflow(m, nil, initial, maker, nil, "create", "", began.Format(time.RFC3339), nil); err != nil {
		t.Fatal(err)
	}
	db := &memoryUnit{record: initial}
	clock := began
	app := New(db, []Module{m}, Auth{}).WithRecordSources(func() time.Time { return clock }, nil)
	routing := func(who, action, event string, grants ...string) {
		t.Helper()
		body := Record{"reason": "Reference." + action, "version": db.record["version"]}
		if action == "vote" {
			body["status"] = "approved"
		} else {
			body["reviewTask"] = Record{"action": action, "to": "approved"}
		}
		input := Request{Module: m, Route: m.Routes[1], ID: id, Actor: Record{"userId": who, "record": id}, Items: []Record{body},
			Grants: append([]string{"claim:read", "claim:changeStatus", "workflow:human"}, grants...)}
		previous := db.saved
		if _, _, err := app.Execute(context.Background(), input); err == nil || previous != db.saved {
			t.Fatalf("%s accepted a static role snapshot", action)
		}
		input.LiveSession = true
		data, _, err := app.Execute(context.Background(), input)
		if event == "" {
			if err == nil || previous != db.saved {
				t.Fatalf("unexpected %s by %s", action, who)
			}
			return
		}
		if err != nil {
			t.Fatalf("%s expected to succeed, got %v", action, err)
		}
		db.record = data.(Record)
		if db.audit.Actor["userId"] != who || db.audit.Reason != "Reference."+action || db.audit.Version != db.saved {
			t.Fatal("routing audit missing")
		}
		if action == "vote" {
			if db.record["status"] != "approved" {
				t.Fatal("expected a completed vote")
			}
			return
		}
		prior, err := storedWorkflow(db.record)
		if err != nil || prior.Pending == nil || len(prior.Pending.Votes) != 0 ||
			!prior.EnteredAt.Equal(began) || db.record["status"] != "submitted" ||
			db.record["lastModifiedBy"].(Record)["userId"] != "maker" || db.audit.EventName != "CLAIM_REVIEW_"+event {
			t.Fatalf("%s failed to preserve status, history or deadline", action)
		}
	}
	routing("owner", "request", "REQUESTED", reviewer)
	routing("router", "assign", "ASSIGNED", router)
	routing("peer", "request", "REQUESTED", reviewer)
	routing("peer", "delegate", "", reviewer)
	routing("owner", "delegate", "", router, reviewer)
	routing("owner", "delegate", "DELEGATION_REQUESTED", reviewer)
	routing("owner", "approveDelegation", "", router)
	routing("peer", "approveDelegation", "", router)
	routing("maker", "approveDelegation", "", router)
	routing("other", "approveDelegation", "", reviewer)
	routing("peer", "vote", "", reviewer)
	routing("owner", "reclaim", "RECLAIMED", reviewer)
	routing("peer", "request", "REQUESTED", reviewer)
	routing("owner", "delegate", "DELEGATION_REQUESTED", reviewer)
	routing("router", "approveDelegation", "DELEGATED", router)
	routing("owner", "vote", "", reviewer)
	routing("peer", "vote", "", router, reviewer)
	routing("peer", "vote", "", "review:other")
	routing("router", "release", "", router)
	routing("peer", "delegate", "", reviewer)
	routing("peer", "reclaim", "", reviewer)
	routing("router", "revokeDelegation", "DELEGATION_REVOKED", router)
	routing("peer", "vote", "", reviewer)
	routing("peer", "request", "REQUESTED", reviewer)
	routing("owner", "delegate", "DELEGATION_REQUESTED", reviewer)
	clock = began.Add(2 * time.Minute)
	routing("router", "approveDelegation", "DELEGATED", router)
	clock = began.Add(3 * time.Minute)
	routing("peer", "vote", "", reviewer)
	routing("peer", "request", "REQUESTED", reviewer)
	clock = began.Add(9 * time.Minute)
	routing("owner", "delegate", "DELEGATION_REQUESTED", reviewer)
	clock = began.Add(11 * time.Minute)
	routing("router", "approveDelegation", "", router, "claims:late")
	routing("peer", "request", "REQUESTED", reviewer, "claims:late")
	routing("owner", "delegate", "", reviewer, "claims:late")
	routing("owner", "vote", "APPROVED", reviewer, "claims:late")
}
