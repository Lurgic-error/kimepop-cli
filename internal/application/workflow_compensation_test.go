package application

import (
	"testing"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func TestWorkflowCompensation(t *testing.T) {
	m := Module{}
	m.Key, m.ID = "claim", "claimId"
	m.WorkflowPolicy = &schema.WorkflowPolicy{Version: 3, Guards: []schema.WorkflowGuard{
		{From: "available", To: "reserved", Permission: "claims:perform", Decision: "perform", Independent: true, Reason: true},
		{From: "reserved", To: "failed", Permission: "claims:reportFailure", Decision: "reportFailure", Independent: true, Reason: true},
		{From: "failed", To: "available", Permission: "claims:compensate", Decision: "compensate", Independent: true, Reason: true},
	}}
	stamp := time.Date(2026, 1, 1, 4, 8, 0, 0, time.UTC).Format(time.RFC3339)
	row := func(status string) Record {
		return Record{m.ID: "row", "status": status, "version": 3, "createdBy": Record{"userId": "maker"}, "lastModifiedBy": Record{"userId": "editor"}}
	}
	start := row("available")
	if _, err := (Service{}).enforceWorkflow(m, nil, start, Record{"userId": "maker"}, nil, "create", "", stamp, nil); err != nil {
		t.Fatal(err)
	}
	status := func(before Record, edge int, actor string, allow bool) Record {
		t.Helper()
		g := m.WorkflowPolicy.Guards[edge]
		after := row(g.To)
		after["version"] = before["version"].(int) + 1
		app := Service{liveSession: true, grants: []string{g.Permission, "workflow:human"}}
		_, err := app.enforceWorkflow(m, before, after, Record{"userId": actor}, nil, "changeStatus", "Case-1", stamp, nil, reviewCommand{reviewed: true})
		if (err == nil) != allow {
			t.Fatalf("step %d by %s should allow=%t, got %v", edge, actor, allow, err)
		}
		return after
	}
	run := status(start, 0, "worker", true)
	status(run, 1, "worker", false)
	failed := status(run, 1, "inspector", true)
	status(failed, 2, "worker", false)
	status(failed, 2, "inspector", false)
	status(failed, 2, "maker", false)
	fixed := status(failed, 2, "other", true)
	for _, item := range []Record{run, failed, fixed} {
		s, err := storedWorkflow(item)
		if err != nil || s.Receipt == nil || s.Receipt.Revision != item["version"] {
			t.Fatal("missing receipt")
		}
	}
	for _, i := range []int{1, 2} {
		forged := row(m.WorkflowPolicy.Guards[i].From)
		forged["metadata"] = start["metadata"]
		status(forged, i, "other", false)
	}
}
