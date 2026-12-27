package application

import (
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"testing"
)

func TestAssignedRecordScope(t *testing.T) {
	m := Module{Module: schema.Module{Key: "note", ID: "noteId", Spec: schema.Spec{RecordScope: "assigned"}}, Authorize: func(Record, string, Record) bool { return true }}
	row := Record{"noteId": "one", "createdBy": Record{"userId": "maker"}}
	if scopedModule(m).Authorize(Record{"userId": "other"}, "find", row) {
		t.Fatal("unscoped access permitted an unrelated caller")
	}
}

func TestAssignedAccessMatrix(t *testing.T) {
	m := Module{Module: schema.Module{Key: "note", ID: "noteId", Spec: schema.Spec{RecordScope: "assigned"}}, Authorize: func(_ Record, action string, _ Record) bool { return action != "restricted" }}
	row := Record{"noteId": "one", "createdBy": Record{"userId": "maker"}}
	actor := Record{"userId": "reviewer"}
	const assignment = "note:assigned:one"
	const human = "workflow:human"
	for _, tc := range []struct {
		name    string
		caller  Record
		grants  []string
		action  string
		allowed bool
	}{
		{"creator", Record{"userId": "maker"}, []string{human}, "create", true},
		{"assignment", actor, []string{human, assignment}, "find", true},
		{"cannot create for another", actor, []string{human, assignment}, "create", false},
		{"denied by authored policy", actor, []string{human, assignment}, "restricted", false},
		{"different module", actor, []string{human, "other:assigned:one"}, "find", false},
		{"different record", actor, []string{human, "note:assigned:two"}, "find", false},
		{"wildcards", actor, []string{human, "*", "note:*", "note:assigned:*"}, "find", false},
		{"no human grant", actor, []string{assignment}, "find", false},
		{"no principal", Record{}, []string{human, assignment}, "find", false},
		{"service", Record{"userId": "reviewer", "principalType": "service"}, []string{human, assignment}, "find", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			bound := scopedModule(m, tc.grants...)
			clear(tc.grants)
			if bound.Authorize(tc.caller, tc.action, row) != tc.allowed {
				t.Fatal("wrong assignment result")
			}
			if bound.Authorize(tc.caller, tc.action, nil) {
				t.Fatal("accepted a missing record")
			}
		})
	}
}
