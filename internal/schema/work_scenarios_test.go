package schema

import (
	"strings"
	"testing"
	"time"
)

func TestSavedRuleAggregates(t *testing.T) {
	field := Field{Type: "integer", Array: true, UniqueItems: true}
	rule := WorkflowRule{ID: "total", Condition: WorkflowCondition{All: []WorkflowCondition{
		{Field: "items", Calc: "sum", Op: "eq", Value: "5"},
		{Field: "items", Calc: "count", Op: "eq", Value: "2"},
	}}}
	facts := map[string]any{"items": []any{float64(2), float64(3)}}
	m := Module{Spec: Spec{Fields: map[string]Field{"items": field},
		WorkflowPolicy: &WorkflowPolicy{Version: 1, Rules: []WorkflowRule{rule}},
		Scenarios:      []RuleScenario{{ID: "totalCheck", Rule: rule.ID, At: "2026-12-24T00:00:00Z", Expected: "allow", Facts: facts}}}}
	if err := m.ValidateWork(); err != nil {
		t.Fatal(err)
	}
	now, _ := time.Parse(time.RFC3339, m.Scenarios[0].At)
	if !m.PassesRule(rule, facts, now) {
		t.Fatal("valid count and sum did not pass")
	}
	bad := func(msg string) {
		t.Helper()
		if m.ValidateWork() == nil {
			t.Fatal("accepted " + msg)
		}
	}
	for _, invalid := range []any{[]any{"2", float64(3)}, []any{float64(2), float64(2)}, []any{float64(1), nil}, []any{[]any{float64(2)}}, float64(5)} {
		facts["items"] = invalid
		bad("invalid typed list")
	}
	many := make([]any, 33)
	for i := range many {
		many[i] = float64(i)
	}
	facts["items"] = many[:32]
	if err := m.ValidateWork(); err != nil {
		t.Fatal("rejected 32 valid items")
	}
	facts["items"] = many
	bad("more than 32 items")
	facts["items"] = many[:2]
	for _, private := range []Field{
		{Type: "integer", Array: true, ReadPermission: "scope:read"},
		{Type: "integer", Array: true, WritePermission: "scope:write"},
		{Type: "integer", Array: true, Internal: true},
	} {
		m.Fields["items"] = private
		bad("non-public field")
	}
	m.Fields["items"] = Field{Type: "string", Array: true}
	facts["items"] = []any{strings.Repeat("x", 257)}
	bad("overlong test text")
}
