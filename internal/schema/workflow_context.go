package schema

import "strings"

// Context facts are rule operands only. They can never become stored fields,
// required evidence, command parameters, or saved scenario identity values.
func (m Module) ruleFact(key string) (Field, bool) {
	switch key {
	case "@command.action", "@actor.userId", "@actor.organizationId", "@actor.principalType", "@previous.status":
		return Field{Type: "string"}, true
	}
	if strings.HasPrefix(key, "@related.") {
		_, ok := m.RelatedStatusField(key)
		return Field{Type: "string"}, ok
	}
	if field, ok := strings.CutPrefix(key, "@previous."); ok {
		f, ok := m.fact(field)
		return f, ok && f.ReadPermission == "" && f.WritePermission == "" && f.Mask == ""
	}
	if field, ok := strings.CutPrefix(key, "@input."); ok {
		f, visible := m.fact(field)
		return f, visible && f.Computed == nil && f.ReadPermission == "" && f.WritePermission == "" && f.Mask == ""
	}
	return m.fact(key)
}

func (m Module) ruleType(name string) string {
	if !strings.HasPrefix(name, "@") {
		return m.Fields[name].Type
	}
	f, _ := m.ruleFact(name)
	return f.Type
}

func (p *WorkflowPolicy) UsesContext() bool       { return p.usesOperand("@") }
func (p *WorkflowPolicy) UsesRelatedStatus() bool { return p.usesOperand("@related.") }

func (p *WorkflowPolicy) usesOperand(prefix string) bool {
	if p == nil {
		return false
	}
	var used func(WorkflowCondition) bool
	used = func(c WorkflowCondition) bool {
		if strings.HasPrefix(c.Field, prefix) || strings.HasPrefix(c.CompareField, prefix) || strings.HasPrefix(c.WithField, prefix) {
			return true
		}
		if c.Not != nil && used(*c.Not) {
			return true
		}
		for _, group := range [][]WorkflowCondition{c.All, c.Any} {
			for _, child := range group {
				if used(child) {
					return true
				}
			}
		}
		return false
	}
	for _, r := range p.Rules {
		if used(r.Condition) {
			return true
		}
	}
	return false
}

// RelatedStatusField limits lookups to one explicit, checked, local link.
// The target's other columns, including copied data, are never rule facts.
func (m Module) RelatedStatusField(key string) (string, bool) {
	name, ok := strings.CutPrefix(key, "@related.")
	if !ok {
		return "", false
	}
	name, ok = strings.CutSuffix(name, ".status")
	f, exists := m.Fields[name]
	if !ok || !exists || strings.Contains(name, ".") || privateFact.MatchString(name) ||
		!f.Checked() || f.Array || !f.Public() || f.Parent || f.ReadPermission != "" || f.WritePermission != "" ||
		f.Mask != "" || f.To == "" || f.ExternalContract != "" || f.Computed != nil || f.Classification != "" {
		return "", false
	}
	return name, true
}
