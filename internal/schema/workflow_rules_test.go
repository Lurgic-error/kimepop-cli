package schema

import (
	"testing"
	"time"
)

func TestWorkflowRules(t *testing.T) {
	m := Module{Spec: Spec{Fields: map[string]Field{"rate": {Type: "decimal"}, "units": {Type: "integer"}, "expires": {Type: "dateOnly"}}}}
	facts := map[string]any{"rate": "9007199254740992.02", "units": float64(2)}
	now, _ := time.Parse(time.RFC3339, "2026-12-18T22:00:00Z")
	checks := []struct {
		condition WorkflowCondition
		want      bool
	}{
		{WorkflowCondition{Field: "rate", Op: "gt", Value: "9007199254740992.01"}, true},
		{WorkflowCondition{Field: "rate", Op: "eq", Value: "18014398509481984.04", Calc: "multiply", WithField: "units"}, true},
		{WorkflowCondition{Not: &WorkflowCondition{Field: "expires", Op: "beforeNow"}}, false},
		{WorkflowCondition{Field: "expires", Op: "missing"}, true},
	}
	for _, test := range checks {
		if got := m.PassesRule(WorkflowRule{Condition: test.condition}, facts, now); got != test.want {
			t.Errorf("%v = %t", test.condition, got)
		}
	}
	cal := WorkflowCalendar{Weekdays: []int{1, 2, 3, 4, 5}, Holidays: []string{"2026-12-21"}}
	if got := cal.Deadline(now, 180).UTC().Format(time.RFC3339); got != "2026-12-22T01:00:00Z" {
		t.Fatalf("deadline %q", got)
	}
}
