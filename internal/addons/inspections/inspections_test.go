package inspections

import (
	"testing"
	"time"
)

func TestInspectionHistory(t *testing.T) {
	at := time.Now().UTC()
	v, err := Plan("site", "assigned", at, []string{"permit", "access"})
	if err != nil {
		t.Fatal(err)
	}
	first := Finding{"permit", "observed", "file-1", "major", "obtain permit", at.Add(time.Hour)}
	if v.Sync("other", "one", 0, first) == nil || v.Sync("assigned", "one", 0, first) != nil || v.Sync("assigned", "one", 0, first) != nil || v.Sync("assigned", "two", 0, first) == nil {
		t.Fatal("offline conflict")
	}
	if v.Sync("assigned", "two", 1, Finding{Item: "access", Note: "ok", Class: "pass"}) != nil {
		t.Fatal("results")
	}
	report := v.Report(at.Add(2 * time.Hour))
	if report.Score != 50 || len(report.History) != 2 || len(report.Escalate) != 1 {
		t.Fatal(report)
	}
	next, err := v.FollowUp("next", at.AddDate(0, 1, 0))
	if err != nil || len(next.Items) != 1 || next.Items[0] != "permit" {
		t.Fatal(next, err)
	}
}
