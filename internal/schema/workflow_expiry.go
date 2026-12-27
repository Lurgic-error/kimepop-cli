package schema

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"slices"
)

// Bind execution to the compiled source and status route. Changing a wait,
// endpoint or schedule cannot inherit a previous activation.
func (m Module) ExpiryJob() (string, string) {
	if !m.SupportsExpiry() {
		return "", ""
	}
	data, err := json.Marshal([]any{m.Key, m.ID, m.Path, m.Schedule, m.WorkflowPolicy})
	if err != nil {
		return "", ""
	}
	return fmt.Sprintf("deadline-%x-v%d", sha256.Sum256([]byte(m.Key)), m.Schedule.Version),
		fmt.Sprintf("%x", sha256.Sum256(data))
}

func RequireExpiry(m Module) Module {
	if !m.SupportsExpiry() {
		panic("invalid scheduled expiry")
	}
	return RequireScheduleTiming(m)
}

// Absent retains advisory scans. A malformed opt-in must never silently turn
// the timer off or select another transition.
type ExpirySource string

func (s *ExpirySource) UnmarshalJSON(raw []byte) error {
	var value string
	if json.Unmarshal(raw, &value) != nil || !expirySource(value) {
		return errors.New("invalid initial state for scheduled expiry")
	}
	*s = ExpirySource(value)
	return nil
}

func expirySource(s string) bool {
	switch s {
	case "open", "active", "available", "draft", "issued", "live", "pending":
		return true
	}
	return false
}

// This is a positive allowlist. New interactive guard fields are ineligible
// until reviewed. A timer cannot be combined with an approval or a decision.
func (m Module) SupportsExpiry() bool {
	p, s := m.WorkflowPolicy, m.Schedule
	if m.IAM || m.Name == "" || m.Key != "" && m.Key != m.Name || m.Domain != "" || m.Entity != "" && m.Entity != m.Name ||
		s == nil || s.Notification != nil || p == nil || len(p.Guards) != 1 || p.MigrateFrom != nil || len(p.Rules) != 0 ||
		len(m.CustomActions)+len(m.Permissions)+len(m.AccessRules)+len(m.Relations)+len(m.ManagedStatuses)+len(m.Rules) != 0 ||
		m.ContextPolicy != nil || m.RecordScope != "" || m.Release != nil || m.Portal != nil || m.ExistingTable != nil ||
		m.Files || m.SoftDelete || m.PrivacySubject != "" || m.BusinessContext != "" ||
		m.Actions != nil && (!slices.Contains(m.Actions, "find") || !slices.Contains(m.Actions, "changeStatus")) {
		return false
	}
	from := string(s.ExpireFrom)
	if !expirySource(from) || m.InitialStatus != "" && m.InitialStatus != from ||
		!slices.Equal(m.Statuses, []string{from, "expired"}) || len(m.Transitions) != 2 ||
		!slices.Equal(m.Transitions[from], []string{"expired"}) || len(m.Transitions["expired"]) > 0 ||
		len(p.FinalStatuses) != 0 && !slices.Equal(p.FinalStatuses, []string{"expired"}) {
		return false
	}
	for _, f := range m.Fields {
		switch f.Type {
		case "string", "text", "integer", "number", "boolean", "date", "dateOnly", "timestamp", "decimal":
		default:
			return false
		}
		if f.Internal || f.InputOnly || f.Classification != "" || f.ReadPermission != "" || f.WritePermission != "" ||
			f.Mask != "" || f.Parent || f.Computed != nil || f.Numbering != nil || f.Ref != "" ||
			f.VisibleWhen != nil || f.RequiredWhen != nil || f.MutableWhen != nil {
			return false
		}
	}
	g := p.Guards[0]
	return g.AfterMinutes > 0 && g.WithinMinutes > g.AfterMinutes && g.WithinMinutes <= 527040 &&
		reflect.DeepEqual(g, WorkflowGuard{From: from, To: "expired", Permission: m.Name + ":expire",
			AfterMinutes: g.AfterMinutes, WithinMinutes: g.WithinMinutes})
}
