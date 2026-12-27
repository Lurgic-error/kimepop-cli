package schema

import (
	"encoding/json"
	"testing"
)

func TestWorkflowExpiry(t *testing.T) {
	const valid = `{"name":"claim","fields":{"quantity":{"type":"integer"}},"statuses":["open","expired"],
	"transitions":{"open":["expired"],"expired":[]},
	"workflowPolicy":{"version":1,"guards":[{"from":"open","to":"expired","permission":"claim:expire","afterMinutes":5,"withinMinutes":60}]},
	"schedule":{"version":1,"first":"2026-01-01T00:00:00Z","minutes":0,"attempts":2,"expireFrom":"open"}}`
	baseline := func() Module {
		var m Module
		if err := json.Unmarshal([]byte(valid), &m); err != nil {
			t.Fatal(err)
		}
		if err := m.ValidateWork(); err != nil {
			t.Fatal(err)
		}
		return m
	}
	for name, change := range map[string]func(*Module){
		"interactive":   func(m *Module) { m.WorkflowPolicy.Guards[0].Role = "supervisor" },
		"late":          func(m *Module) { m.WorkflowPolicy.Guards[0].Escalation = "claim:late" },
		"approval":      func(m *Module) { m.WorkflowPolicy.Guards[0].Independent = true },
		"required":      func(m *Module) { m.WorkflowPolicy.Guards[0].Required = []string{"quantity"} },
		"immediate":     func(m *Module) { m.WorkflowPolicy.Guards[0].AfterMinutes = 0 },
		"timeout":       func(m *Module) { m.WorkflowPolicy.Guards[0].AfterMinutes = 60 },
		"grant":         func(m *Module) { m.WorkflowPolicy.Guards[0].Permission = "claim:read" },
		"endpoint":      func(m *Module) { m.Actions = []string{"read"} },
		"route":         func(m *Module) { m.Permissions = map[string]string{"changeStatus": "claim:update"} },
		"nested":        func(m *Module) { m.Key = "owner/claim" },
		"disclosure":    func(m *Module) { m.Fields["other"] = Field{Type: "string", ReadPermission: "claim:private"} },
		"private":       func(m *Module) { m.Fields["other"] = Field{Type: "string", Classification: "secret"} },
		"assignment":    func(m *Module) { m.RecordScope = "creator" },
		"repeat":        func(m *Module) { m.Transitions["expired"] = []string{"open"} },
		"initial":       func(m *Module) { m.InitialStatus = "expired" },
		"notifications": func(m *Module) { m.Schedule.Notification = &DeadlineNotification{Team: "staff", Template: "overdue"} },
	} {
		m := baseline()
		change(&m)
		if m.ValidateWork() == nil {
			t.Errorf("accepted %s for scheduled expiry", name)
		}
	}
	for _, raw := range []string{`{"expireFrom":""}`, `{"expireFrom":null}`, `{"expireFrom":false}`} {
		var s DeadlineSchedule
		if json.Unmarshal([]byte(raw), &s) == nil {
			t.Errorf("accepted %s", raw)
		}
	}
}
