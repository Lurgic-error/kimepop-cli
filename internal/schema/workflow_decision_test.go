package schema

import (
	"encoding/json"
	"slices"
	"testing"
)

func TestWorkflowDecisionContract(t *testing.T) {
	parse := func(raw string) (Module, error) {
		var m Module
		m.Statuses = []string{"submitted", "returned"}
		m.Actions = []string{"find", "changeStatus"}
		m.Transitions = map[string][]string{"submitted": {"returned"}, "returned": {"submitted"}}
		err := json.Unmarshal([]byte(`{"version":1,"guards":[{"from":"submitted","to":"returned","permission":"claims:reject","independent":true,"reason":true,"decision":`+raw+`}]}`), &m.WorkflowPolicy)
		return m, err
	}
	valid := func() Module {
		m, err := parse(`"reject"`)
		if err != nil {
			t.Fatal(err)
		}
		if err := m.ValidateWorkflow(); err != nil {
			t.Fatal(err)
		}
		return m
	}
	m := valid()
	if !slices.Equal(m.WorkflowPolicy.ReviewerGrants(), []string{"claims:reject", "workflow:human"}) {
		t.Fatal("publish only the configured decision, never assignment rights")
	}
	for _, value := range []string{`""`, `"other"`, `null`, `false`, `"withdraw"`, `"resubmit"`} {
		if m, err := parse(value); err == nil && m.ValidateWorkflow() == nil {
			t.Fatalf("accepted malformed or incompatible decision %s", value)
		}
	}
	for _, permission := range []string{"", "role:review", "claims:*", "system:read", "workflow:assign", "iam:edit"} {
		m := valid()
		m.WorkflowPolicy.Guards[0].Permission = permission
		if m.ValidateWorkflow() == nil {
			t.Errorf("accepted decision permission %q", permission)
		}
	}
	for _, mutate := range []func(*Module){
		func(m *Module) { m.WorkflowPolicy.Guards[0].Reason = false },
		func(m *Module) { m.WorkflowPolicy.Guards[0].Independent = false },
		func(m *Module) {
			m.WorkflowPolicy.Guards[0].Reviewers = []WorkflowReview{{Permission: "claims:approve", Count: 1}}
		},
		func(m *Module) { m.Actions = []string{"find"} },
		func(m *Module) { m.Actions = []string{"changeStatus"} },
		func(m *Module) { m.Transitions = nil },
	} {
		m := valid()
		mutate(&m)
		if m.ValidateWorkflow() == nil {
			t.Error("accepted incompatible decision boundary")
		}
	}
}
