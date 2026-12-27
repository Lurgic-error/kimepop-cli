package schema

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestWorkflowPaths(t *testing.T) {
	const policy = `{"version":1,"finalStatuses":["done"],"guards":[{"from":"draft","to":"sent","reason":true}]}`
	for _, tc := range []struct {
		name, issue string
		edit        func(*Module)
	}{
		{"corrections", "", func(*Module) {}},
		{"unreachable", "unreachable", func(m *Module) { m.Transitions["sent"] = []string{"done"} }},
		{"dead end", "no path", func(m *Module) { m.Transitions["correction"] = nil }},
		{"terminal", "final status", func(m *Module) { m.Transitions["done"] = []string{"draft"} }},
		{"endpoint disabled", "unreachable", func(m *Module) { m.Actions = []string{"find"} }},
		{"command owner", "unreachable", func(m *Module) {
			m.CustomActions = map[string]Action{"submit": {From: Strings{"correction"}, To: Strings{"sent"}}}
		}},
		{"closed cycle", "no path", func(m *Module) {
			m.Transitions["draft"] = []string{"sent", "done"}
			m.Transitions["sent"] = []string{"correction"}
			m.Transitions["correction"] = []string{"sent"}
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var m Module
			m.Statuses = []string{"draft", "sent", "correction", "done"}
			m.Transitions = map[string][]string{"draft": {"sent"}, "sent": {"correction", "done"}, "correction": {"draft"}}
			if err := json.Unmarshal([]byte(policy), &m.WorkflowPolicy); err != nil {
				t.Fatal(err)
			}
			tc.edit(&m)
			err := m.ValidateWorkflow()
			if tc.issue == "" && err != nil || tc.issue != "" && (err == nil || !strings.Contains(err.Error(), tc.issue)) {
				t.Fatalf("expected %q got %v", tc.issue, err)
			}
		})
	}
}
