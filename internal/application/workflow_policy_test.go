package application

import (
	"encoding/json"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"testing"
)

func TestReviewedWorkflowRevisions(t *testing.T) {
	const stamp = "2026-01-02T03:04:05Z"
	const later = "2026-01-02T03:14:05Z"
	var m Module
	m.Key, m.ID, m.Prefix = "request", "requestId", "REQUEST"
	p := &schema.WorkflowPolicy{Version: 1, Guards: []schema.WorkflowGuard{{From: "submitted", To: "approved", Independent: true, Reason: true, Required: []string{"evidence"}, Parallel: true, Reviewers: []schema.WorkflowReview{{Permission: "review:legal", Count: 1}, {Permission: "review:finance", Count: 1}}}}}
	m.WorkflowPolicy = p
	maker := Record{"userId": "maker"}
	first := Record{m.ID: "id", "status": "submitted", "evidence": "confirmation", "createdBy": maker, "lastModifiedBy": maker}
	if _, err := (Service{}).enforceWorkflow(m, nil, first, maker, nil, "create", "", stamp, nil); err != nil {
		t.Fatal(err)
	}
	// Simulate reading the persisted JSON after each transition.
	apply := func(before Record, who, permission, reason, to string, want bool) Record {
		t.Helper()
		raw, err := json.Marshal(before)
		if err != nil {
			t.Fatal(err)
		}
		var source, row Record
		if json.Unmarshal(raw, &source) != nil || json.Unmarshal(raw, &row) != nil {
			t.Fatal("round trip")
		}
		row["status"] = to
		a := Service{grants: []string{"workflow:human", permission}}
		actor := Record{"userId": who}
		_, err = a.enforceWorkflow(m, source, row, actor, nil, "changeStatus", reason, later, nil)
		if (err == nil) != want {
			t.Fatalf("%s %s got %v", who, to, err)
		}
		row["lastModifiedBy"] = actor
		return row
	}
	apply(first, "maker", "review:legal", "yes", "approved", false)
	apply(first, "reviewer", "review:legal", "", "approved", false)
	delete(first, "evidence")
	apply(first, "reviewer", "review:legal", "yes", "approved", false)
	first["evidence"] = "confirmation"
	pending := apply(first, "reviewer", "review:finance", "yes", "approved", true)
	if pending["status"] != "submitted" {
		t.Fatal("premature approval")
	}
	apply(pending, "reviewer", "review:legal", "yes", "approved", false)
	apply(pending, "other", "review:finance", "yes", "approved", false)
	final := apply(pending, "other", "review:legal", "yes", "approved", true)
	if final["status"] != "approved" {
		t.Fatal("quorum failed")
	}
	p.Version = 2
	apply(first, "admin", "workflow:migrate", "revision", "submitted", false)
	previous := 1
	p.MigrateFrom = &previous
	apply(pending, "admin", "workflow:migrate", "revision", "submitted", false)
	apply(first, "admin", "workflow:migrate", "", "submitted", false)
	apply(first, "admin", "workflow:migrate", "revision", "submitted", true)
}
