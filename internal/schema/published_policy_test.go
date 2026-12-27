package schema

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestRuleLibraryBoundaries(t *testing.T) {
	series := strings.Repeat("a", 32)
	base := func() Module {
		rule := WorkflowRule{ID: "positive", Condition: WorkflowCondition{All: []WorkflowCondition{
			{Field: "units", Op: "gt", Value: "0"},
			{Not: &WorkflowCondition{Any: []WorkflowCondition{{Field: "units", Op: "eq", Value: "9"}, {Field: "units", Op: "eq", Value: "10"}}}},
		}}}
		first := RuleRelease{Series: series, Version: 1, Rule: rule, Inputs: []PublishedInput{{Name: "units", Type: "integer"}}}
		second := first
		second.Version = 2
		return Module{Key: "claim", Spec: Spec{Name: "claim", Fields: map[string]Field{"units": {Type: "integer"}},
			RuleLibrary: &RuleLibrary{Releases: []RuleRelease{first, second}}}}
	}
	m := base()
	if err := m.validateRuleLibrary(); err != nil {
		t.Fatal(err)
	}
	data, err := json.Marshal(m.RuleLibrary)
	if err != nil {
		t.Fatal(err)
	}
	var lib RuleLibrary
	if err = json.Unmarshal(data, &lib); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{`{"unknown":true}`, `{"releases":[{"rule":{"onWrite":false}}]}`} {
		if json.Unmarshal([]byte(bad), &RuleLibrary{}) == nil {
			t.Error("unexpected released metadata")
		}
	}
	pin := func() Module {
		m := base()
		m.WorkflowPolicy = &WorkflowPolicy{Version: 1, Rules: []WorkflowRule{m.RuleLibrary.Releases[0].Rule}}
		m.RuleLibrary = &RuleLibrary{Pins: []RulePin{{Series: series, ID: "positive", Version: 2, Fields: []string{"units"}}}}
		return m
	}
	if err := pin().validateRuleLibrary(); err != nil {
		t.Fatal(err)
	}
	for name, edit := range map[string]func(*Module){
		"identity": func(m *Module) { m.IAM = true },
		"gap":      func(m *Module) { m.RuleLibrary.Releases[1].Version = 3 },
		"write":    func(m *Module) { m.RuleLibrary.Releases[1].Rule.OnWrite = true },
		"type":     func(m *Module) { m.Fields["units"] = Field{Type: "string"} },
		"mapping":  func(m *Module) { m.RuleLibrary.Releases[0].Inputs[0].Name = "other" },
		"extra": func(m *Module) {
			m.RuleLibrary.Releases[0].Inputs = append(m.RuleLibrary.Releases[0].Inputs, PublishedInput{Name: "unused"})
		},
		"pin":     func(m *Module) { *m = pin(); m.RuleLibrary.Pins[0].ID = "absent" },
		"repeat":  func(m *Module) { *m = pin(); m.RuleLibrary.Pins[0].Fields = []string{"units", "units"} },
		"unknown": func(m *Module) { *m = pin(); m.RuleLibrary.Pins[0].Fields = []string{"missing"} },
	} {
		m := base()
		edit(&m)
		if m.validateRuleLibrary() == nil {
			t.Errorf("%s accepted", name)
		}
	}
}

func TestGeneratedContextPolicyBoundaries(t *testing.T) {
	fresh := func() Module {
		protected := ContextField{Read: "claim:sensitive", Write: "claim:edit", Mask: "last4"}
		rule := ContextRule{Name: "assigned", Subject: "assigned", Actions: []string{"find"}, Effect: "allow", Purpose: "triage", From: "2026-01-01T00:00:00Z", Until: "2027-01-01T00:00:00Z"}
		return Module{Routes: []Route{{Action: "lookup"}, {Action: "create"}}, Spec: Spec{Name: "claim", Fields: map[string]Field{"phone": {Type: "phone", Classification: "restricted", ReadPermission: protected.Read, WritePermission: protected.Write, Mask: protected.Mask}},
			ContextPolicy: &ContextPolicy{Version: 1, Tenant: "north", Fields: map[string]ContextField{"phone": protected}, Rules: []ContextRule{rule}}}}
	}
	if RequireContextPolicy(fresh()).Name != "claim" {
		t.Fatal("lost owning module")
	}
	for name, edit := range map[string]func(*Module){
		"iam":        func(m *Module) { m.IAM = true },
		"mask":       func(m *Module) { f := m.Fields["phone"]; f.Mask = ""; m.Fields["phone"] = f },
		"subject":    func(m *Module) { m.ContextPolicy.Rules[0].Subject = "nobody" },
		"duplicate":  func(m *Module) { p := m.ContextPolicy; p.Rules = append(p.Rules, p.Rules[0]) },
		"tenant":     func(m *Module) { m.ContextPolicy.Tenant = "shared tenant" },
		"assignment": func(m *Module) { m.ContextPolicy.Rules[0].Actions = []string{"create"} },
		"route":      func(m *Module) { m.ContextPolicy.Rules[0].Actions = []string{"update"} },
		"expiry":     func(m *Module) { m.ContextPolicy.Rules[0].Until = m.ContextPolicy.Rules[0].From },
		"zone":       func(m *Module) { m.ContextPolicy.Rules[0].From = "2026-01-01T00:00:00+03:00" },
	} {
		m := fresh()
		edit(&m)
		if m.ValidateContextPolicy() == nil {
			t.Errorf("accepted invalid %s", name)
		}
	}
}
