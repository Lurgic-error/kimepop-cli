package schema

import (
	"strings"
	"testing"
	"time"
)

func TestDecisionRanges(t *testing.T) {
	for _, tc := range []struct{ kind, lower, upper string }{
		{"integer", "100", "100"}, {"decimal", "9007199254740993.01", "9007199254740993.010"},
		{"dateOnly", "2027-01-01", "2027-01-01"}, {"timestamp", "2026-12-24T00:00:00Z", "2026-12-24T00:00:00.000Z"},
	} {
		t.Run(tc.kind, func(t *testing.T) {
			m := Module{Spec: Spec{Fields: map[string]Field{"value": {Type: tc.kind}, "group": {Type: "string"}}}}
			row := func(op, value, group string) WorkflowCondition {
				return WorkflowCondition{All: []WorkflowCondition{{Field: "value", Op: op, Value: value}, {Field: "group", Op: "eq", Value: group}}}
			}
			r := WorkflowRule{ID: "rate", Match: "unique", Outcomes: []string{"deny", "allow"}, Condition: WorkflowCondition{Any: []WorkflowCondition{row("lt", tc.lower, "a"), row("gte", tc.upper, "a")}}}
			valid := func(msg string) {
				t.Helper()
				m.WorkflowPolicy = &WorkflowPolicy{Version: 1, Rules: []WorkflowRule{r}}
				err := m.ValidateWorkflow()
				if msg == "" && err != nil || msg != "" && (err == nil || !strings.Contains(err.Error(), msg)) {
					t.Fatalf("want %q, got %v", msg, err)
				}
			}
			valid("")
			if ok, path := m.EvaluateRulePath(r, map[string]any{"value": tc.lower, "group": "a"}, time.Now()); !ok || path != "case:2" {
				t.Fatal("boundary mismatch", path)
			}
			r.Condition.Any[0] = row("lte", tc.lower, "a")
			valid("ambiguous")
			r.Condition.Any[0] = row("lte", tc.lower, "b")
			valid("")
			r.Match = "first"
			r.Condition.Any[0] = row("lte", tc.lower, "a")
			valid("")
			r.Condition.Any = append(r.Condition.Any, row("eq", tc.upper, "a"))
			r.Outcomes = append(r.Outcomes, "allow")
			valid("unreachable")
		})
	}
}
