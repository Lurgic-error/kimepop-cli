package schema

import (
	"encoding/json"
	"testing"
	"time"
)

func TestDecisionOutcomes(t *testing.T) {
	var m Module
	if err := json.Unmarshal([]byte(`{"fields":{"rate":{"type":"decimal"}},"workflowPolicy":{"version":1,"rules":[{"id":"charge","match":"unique","outcomes":["deny","allow"],"condition":{"any":[{"all":[{"field":"rate","op":"eq","value":"1.00"}]},{"all":[{"field":"rate","op":"eq","value":"2"}]}]}}]}}`), &m); err != nil {
		t.Fatal(err)
	}
	if err := m.ValidateWorkflow(); err != nil {
		t.Fatal(err)
	}
	r := m.WorkflowPolicy.Rules[0]
	now := time.Now()
	for k, v := range map[string]bool{"1": false, "2.0": true, "3": false} {
		if m.PassesRule(r, map[string]any{"rate": k}, now) != v {
			t.Error(k)
		}
	}
	r.Condition.Any[1].All[0].Value = "01.000"
	if m.ValidateWorkflow() == nil {
		t.Fatal("ambiguous table")
	}
	for _, op := range []string{"absent", "null"} {
		r = WorkflowRule{ID: "exists", Condition: WorkflowCondition{Field: "rate", Op: op}}
		m.WorkflowPolicy.Rules[0] = r
		if m.ValidateWorkflow() != nil || m.PassesRule(r, map[string]any{}, now) != (op == "absent") || m.PassesRule(r, map[string]any{"rate": nil}, now) != (op == "null") {
			t.Error(op)
		}
	}
}
