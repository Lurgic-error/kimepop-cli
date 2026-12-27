package schema

import (
	"encoding/json"
	"slices"
	"testing"
)

func TestWorkflowCompensationContract(t *testing.T) {
	build := func() Module {
		var m Module
		m.Statuses = []string{"available", "reserved", "failed", "used"}
		m.Actions = []string{"find", "changeStatus"}
		m.Transitions = map[string][]string{"available": {"reserved"}, "reserved": {"failed", "used"}, "failed": {"available"}, "used": {}}
		raw := `{"version":2,"guards":[
			{"from":"available","to":"reserved","permission":"claims:perform","reason":true,"independent":true,"decision":"perform"},
			{"from":"reserved","to":"failed","permission":"claims:reportFailure","reason":true,"independent":true,"decision":"reportFailure"},
			{"from":"failed","to":"available","permission":"claims:compensate","reason":true,"independent":true,"decision":"compensate"}
		]}`
		if err := json.Unmarshal([]byte(raw), &m.WorkflowPolicy); err != nil {
			t.Fatal(err)
		}
		return m
	}
	m := build()
	if err := m.ValidateWorkflow(); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(m.WorkflowPolicy.ReviewerGrants(), []string{"claims:compensate", "claims:perform", "claims:reportFailure", "workflow:human"}) {
		t.Fatal("a recovery path should grant no additional rights")
	}
	for i, mutate := range []func(*Module){
		func(m *Module) { m.WorkflowPolicy.Guards = m.WorkflowPolicy.Guards[:2] },
		func(m *Module) { m.WorkflowPolicy.Guards = m.WorkflowPolicy.Guards[1:] },
		func(m *Module) { m.WorkflowPolicy.Guards[1].Decision = "cancel" },
		func(m *Module) { m.WorkflowPolicy.Guards[2].Permission = "claims:perform" },
		func(m *Module) { m.WorkflowPolicy.Guards[2].Independent = false },
		func(m *Module) { m.WorkflowPolicy.Guards[0].Reason = false },
		func(m *Module) { m.Transitions["used"] = []string{"failed"} },
		func(m *Module) { m.Transitions["reserved"] = []string{"failed", "available"} },
		func(m *Module) { m.Transitions["failed"] = []string{"available", "used"} },
		func(m *Module) { m.Transitions["used"] = []string{"reserved"} },
		func(m *Module) { m.Statuses = []string{"failed", "available", "reserved", "used"} },
		func(m *Module) { m.WorkflowPolicy.Guards[2].To = "used"; m.Transitions["failed"] = []string{"used"} },
	} {
		m := build()
		mutate(&m)
		if m.ValidateWorkflow() == nil {
			t.Errorf("accepted an incomplete or ambiguous compensation policy %d", i)
		}
	}
}
