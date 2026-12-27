package schema

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestWorkflowEventContract(t *testing.T) {
	parse := func(name string) (Module, error) {
		var m Module
		m.Statuses = []string{"waiting", "settled"}
		m.Actions = []string{"find", "changeStatus"}
		m.Transitions = map[string][]string{"waiting": {"settled"}, "settled": {}}
		raw := `{"version":2,"guards":[{"from":"waiting","to":"settled","permission":"invoices:settle","independent":true,"reason":true,"decision":"record","auditEvent":` + name + `}]}`
		err := json.Unmarshal([]byte(raw), &m.WorkflowPolicy)
		return m, err
	}
	// Check the same public, namespaced labels through source and model validation.
	m, err := parse(`"invoices.settled"`)
	if err != nil || m.ValidateWorkflow() != nil {
		t.Fatalf("expected a scoped audit event, got %v", err)
	}
	for _, name := range []string{`"STATUS_CHANGED"`, `"invoices."`, `"invoices.settled "`,
		`"invoices.due\n"`, `"system.issued"`, `""`, `null`, `false`, `"audit.read"`, `"invoice.` + strings.Repeat("k", 40) + `"`} {
		if _, err := parse(name); err == nil {
			t.Errorf("accepted ambiguous event %s", name)
		}
	}
	guard := m.WorkflowPolicy.Guards[0]
	guard.Reason = false
	m.WorkflowPolicy.Guards[0] = guard
	if m.ValidateWorkflow() == nil {
		t.Fatal("unattributed event")
	}
}
