package application

import (
	"testing"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func TestDeclaredRecordAssignmentAndOwnership(t *testing.T) {
	at := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	owner := Record{"userId": "maker", "principalType": "human"}
	reader := Record{"userId": "peer", "principalType": "human"}
	robot := Record{"userId": "peer", "principalType": "service"}
	unrestricted := []string{"workflow:human", "claim:*", "claim:assigned:other"}
	granted := []string{"workflow:human", "claim:assigned:item"}
	row := Record{"claimId": "item", "createdBy": owner}
	for _, c := range []struct {
		scope, action string
		actor         Record
		grants        []string
		want          bool
	}{
		{"creator", "list", owner, nil, true}, {"creator", "list", reader, granted, false},
		{"register", "lookup", reader, nil, true}, {"register", "update", reader, nil, false},
		{"register", "update", owner, nil, true}, {"assigned", "find", reader, granted, true},
		{"assigned", "create", reader, granted, false}, {"assigned", "find", robot, granted, false},
		{"assigned", "update", owner, unrestricted, true}, {"assigned", "find", reader, unrestricted, false},
		{"assigned", "find", reader, granted[1:], false}, {"assigned", "find", nil, granted, false},
		{"unknown", "find", reader, granted, false},
	} {
		def := schema.Module{Key: "claim", ID: "claimId", Spec: schema.Spec{RecordScope: c.scope}}
		got := ExplainDeclaredRecord(def, c.actor, c.grants, c.action, row, at)
		if got.Allowed != c.want || got.Reason == "" {
			t.Errorf("%s %s: %v", c.scope, c.action, got)
		}
		if ExplainDeclaredRecord(def, c.actor, c.grants, c.action, Record{}, at).Allowed {
			t.Error("missing owner should deny")
		}
		if c.scope == "assigned" && ExplainDeclaredRecord(def, c.actor, c.grants, c.action, Record{"createdBy": owner}, at).Allowed {
			t.Error("missing id should deny")
		}
	}
}

func TestIndependentScopedAccessWindow(t *testing.T) {
	start := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	end := start.Add(time.Hour)
	rule := schema.AccessRule{Name: "review", Effect: "allow", Actions: []string{"find"}, Independent: true, Claims: map[string]string{"purpose": "audit"}, Match: map[string]string{"teams": "office"}, From: start.Format(time.RFC3339), Until: end.Format(time.RFC3339)}
	m := Module{Authorize: func(Record, string, Record) bool { return true }}
	m.AccessRules = []schema.AccessRule{rule}
	m.QueryPolicy = &schema.QueryPolicy{Scope: map[string]string{"tenant": "tenantId"}}
	actor := Record{"userId": "peer", "principalType": "human", "purpose": "audit", "office": "north", "tenantId": "a"}
	row := Record{"tenant": "a", "teams": []any{"north", "south"}, "createdBy": Record{"userId": "maker"}, "lastModifiedBy": Record{"userId": "editor"}}
	check := func(at time.Time, action string, want bool, reason string) {
		t.Helper()
		if d := ExplainAccess(m, actor, action, row, at); d.Allowed != want || d.Reason != reason {
			t.Fatalf("unexpected decision %v", d)
		}
	}
	check(start, "find", true, "review")
	check(start.Add(-time.Second), "find", false, "no matching grant")
	check(end, "find", false, "no matching grant")
	check(start, "update", false, "no matching grant")
	for _, c := range []struct{ field, value string }{
		{"office", "other"}, {"office", ""}, {"purpose", "export"}, {"principalType", "service"}, {"userId", "editor"}, {"userId", "maker"},
	} {
		original := actor[c.field]
		actor[c.field] = c.value
		check(start, "find", false, "no matching grant")
		actor[c.field] = original
	}
	row["teams"] = "south"
	check(start, "find", false, "no matching grant")
	row["teams"] = "north"
	check(start, "find", true, "review")
	m.AccessRules = append(m.AccessRules, schema.AccessRule{Name: "suspended", Effect: "deny", Actions: []string{"find"}})
	check(start, "find", false, "suspended")
	row["tenant"] = "b"
	check(start, "find", false, "query scope")
	m.Authorize = nil
	check(start, "find", false, "domain policy")
}
