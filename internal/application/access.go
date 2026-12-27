package application

import (
	"slices"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

type Decision struct {
	Allowed bool
	Reason  string
}

func matchesAccess(rule schema.AccessRule, actor Record, action string, row Record, now time.Time) bool {
	if !slices.Contains(rule.Actions, action) {
		return false
	}
	if rule.From != "" {
		start, err := time.Parse(time.RFC3339, rule.From)
		if err != nil || now.Before(start) {
			return false
		}
	}
	if rule.Until != "" {
		end, err := time.Parse(time.RFC3339, rule.Until)
		if err != nil || !now.Before(end) {
			return false
		}
	}
	for key, expected := range rule.Claims {
		if expected == "" || text(actor, key) != expected {
			return false
		}
	}
	for key, claim := range rule.Match {
		val := text(actor, claim)
		if val == "" {
			return false
		}
		if m, ok := row[key].([]any); ok {
			if !slices.Contains(m, any(val)) {
				return false
			}
		} else if text(row, key) != val {
			return false
		}
	}
	return !rule.Independent || independentReviewer(actor, row)
}

// ExplainAccess evaluates record policy without executing a mutation.
// Authentication and route-level grants remain independent requirements.
func ExplainAccess(m Module, actor Record, action string, row Record, now time.Time) Decision {
	if m.Authorize == nil || !m.Authorize(actor, action, row) {
		return Decision{false, "domain policy"}
	}
	if p := m.QueryPolicy; p != nil && row != nil {
		for key, claim := range p.Scope {
			expected := text(actor, claim)
			if expected == "" || text(row, key) != expected {
				return Decision{false, "query scope"}
			}
		}
	}
	if len(m.AccessRules) == 0 {
		return Decision{true, "domain policy"}
	}
	result := Decision{false, "no matching grant"}
	for _, rule := range m.AccessRules {
		if !matchesAccess(rule, actor, action, row, now) {
			continue
		}
		if rule.Effect != "allow" {
			return Decision{false, rule.Name}
		}
		result = Decision{true, rule.Name}
	}
	return result
}

// ExplainDeclaredRecord checks a synthetic candidate without importing the
// service's authored hooks or reading an assignment directory. It must never
// be used to authorize an authenticated request.
func ExplainDeclaredRecord(def schema.Module, actor Record, grants []string, action string, row Record, now time.Time) Decision {
	m := Module{Module: def, Authorize: func(Record, string, Record) bool { return true }}
	if action == "list" || action == "lookup" || m.CustomActions[action].Builtin == "records" {
		// Lists and projected queries check each candidate as a find.
		action = "find"
	}
	d := ExplainAccess(m, actor, action, row, now)
	if !d.Allowed {
		return d
	}
	if m.ContextPolicy != nil {
		d = ExplainContext(m, actor, grants, action, row, now)
		if !d.Allowed {
			return d
		}
	}
	if m.RecordScope == "" {
		return d
	}
	owner, _ := row["createdBy"].(Record)
	uid, maker := text(actor, "userId"), text(owner, "userId")
	if uid == "" || maker == "" {
		return Decision{Reason: "missing record facts"}
	}
	// Creator and shared-register guards are normally emitted in the
	// generated module. Assigned records use the runtime's exact grants.
	switch m.RecordScope {
	case "creator":
		return Decision{uid == maker, "creator record scope"}
	case "register":
		return Decision{action == "find" || uid == maker, "register record scope"}
	case "assigned":
		if text(row, m.ID) == "" {
			return Decision{Reason: "missing record facts"}
		}
		// The other layers already ran at the requested evaluation time.
		m.AccessRules, m.ContextPolicy, m.QueryPolicy = nil, nil, nil
		return Decision{scopedModule(m, grants...).Authorize(actor, action, row), "assigned record scope"}
	default:
		return Decision{Reason: "unknown record scope"}
	}
}

// Assignments are exact record grants issued by the verified identity
// provider. A route wildcard or an assignment for a different ID cannot
// confer this authority. Never copy the grants into actor snapshots.
func scopedModule(m Module, grants ...string) Module {
	if m.RecordScope == "assigned" {
		authorize := m.Authorize
		permissions := slices.Clone(grants)
		m.Authorize = func(actor Record, action string, row Record) bool {
			id := text(actor, "userId")
			owner, _ := row["createdBy"].(Record)
			maker := text(owner, "userId")
			key := text(row, m.ID)
			if id == "" || maker == "" || key == "" || action == "" || authorize == nil ||
				actor["principalType"] != nil && actor["principalType"] != "human" || !slices.Contains(permissions, "workflow:human") {
				return false
			}
			if id != maker && (action == "create" || !slices.Contains(permissions, m.Key+":assigned:"+key)) {
				return false
			}
			return authorize(actor, action, row)
		}
	}
	if m.ContextPolicy != nil {
		original := m
		permissions := slices.Clone(grants)
		m.Authorize = func(actor Record, action string, row Record) bool {
			return original.Authorize != nil && original.Authorize(actor, action, row) && ExplainContext(original, actor, permissions, action, row, time.Now()).Allowed
		}
	}
	if len(m.AccessRules) == 0 && (m.QueryPolicy == nil || len(m.QueryPolicy.Scope) == 0) {
		return m
	}
	original := m
	m.Authorize = func(actor Record, action string, row Record) bool {
		return ExplainAccess(original, actor, action, row, time.Now()).Allowed
	}
	return m
}

// Restricted fields stay absent from record snapshots, hook arguments,
// search, relations and exports. A view can reveal a value after a separate
// field grant. Masking never makes a short string entirely visible.
func presentation(m Module, row Record, list bool, grants []string) Record {
	out := public(m, row, list)
	for key, f := range m.Fields {
		if f.Classification == "" || row[key] == nil || list && f.InList != nil && !*f.InList || !f.Visible(row) {
			continue
		}
		if f.ReadPermission != "" && slices.Contains(grants, f.ReadPermission) {
			out[key] = row[key]
		} else if f.Mask != "" {
			display := "****"
			if f.Mask == "last4" {
				v := []rune(text(row, key))
				if len(v) > 4 {
					display += string(v[len(v)-4:])
				}
			}
			out[key] = display
		}
	}
	return out
}
