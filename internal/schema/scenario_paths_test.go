package schema

import (
	"encoding/json"
	"testing"
)

func TestRuleScenarioPathPersistence(t *testing.T) {
	m := Module{Spec: Spec{
		Fields: map[string]Field{"amount": {Type: "integer"}},
		WorkflowPolicy: &WorkflowPolicy{Version: 1, Rules: []WorkflowRule{
			{ID: "valid", Condition: WorkflowCondition{Field: "amount", Op: "gt", Value: "0"}},
		}},
	}}
	for _, tc := range []struct {
		path  any
		valid bool
	}{
		{"condition:false", true}, {"condition:true", true}, {"unknown", true}, {"inactive", true},
		{"condition", false}, {"case:1", false}, {"unmatched", false}, {"", false}, {nil, false}, {false, false},
	} {
		encoded, err := json.Marshal(map[string]any{
			"id": "sample", "rule": "valid", "expected": "deny", "expectedPath": tc.path,
			"facts": map[string]any{}, "at": "2026-12-24T00:00:00Z",
		})
		if err != nil {
			t.Fatal(err)
		}
		var entry RuleScenario
		err = json.Unmarshal(encoded, &entry)
		m.Scenarios = []RuleScenario{entry}
		if err == nil {
			err = m.ValidateWork()
		}
		if (err == nil) != tc.valid {
			t.Errorf("unexpected validation result for path %v", tc.path)
		} else if tc.valid {
			raw, err := json.Marshal(entry)
			var stored map[string]any
			if err != nil || json.Unmarshal(raw, &stored) != nil || stored["expectedPath"] != tc.path {
				t.Error("lost expected path during scenario round trip")
			}
		}
	}
}
