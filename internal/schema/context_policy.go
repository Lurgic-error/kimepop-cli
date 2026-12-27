package schema

import (
	"fmt"
	"regexp"
	"slices"
	"time"
)

// ContextPolicy narrows route grants. It never confers an endpoint permission.
// Assignments are current principal grants, not editable record attributes.
type ContextPolicy struct {
	Fields       map[string]ContextField `json:"fields,omitempty"`
	Version      int                     `json:"version"`
	Tenant       string                  `json:"tenant,omitempty"`
	Organization string                  `json:"organization,omitempty"`
	Rules        []ContextRule           `json:"rules"`
}
type ContextField struct {
	Read  string `json:"read"`
	Write string `json:"write"`
	Mask  string `json:"mask,omitempty"`
}
type ContextRule struct {
	Name    string   `json:"name"`
	Actions []string `json:"actions"`
	Effect  string   `json:"effect"`
	Subject string   `json:"subject"`
	Role    string   `json:"role,omitempty"`
	Purpose string   `json:"purpose,omitempty"`
	From    string   `json:"from,omitempty"`
	Until   string   `json:"until,omitempty"`
}

var contextCode = regexp.MustCompile("^[A-Za-z][A-Za-z0-9_-]{0,62}$")

var contextPermission = regexp.MustCompile("^[A-Za-z][A-Za-z0-9_.-]*(:[A-Za-z0-9_.-]+)+$")

func (m Module) ValidateContextPolicy() error {
	p := m.ContextPolicy
	if p == nil {
		return nil
	}
	if m.IAM || len(m.AccessRules) > 0 || p.Version < 1 || p.Version > 2147483647 || len(p.Rules) == 0 || len(p.Rules) > 64 {
		return fmt.Errorf("use a versioned context policy with 1 to 64 rules on a business module without authored access rules")
	}
	for name, protection := range p.Fields {
		f, ok := m.Fields[name]
		if !ok || f.Required || f.Array || f.InputOnly || f.Internal || f.Immutable || f.Default != nil || f.DynamicDefault != "" || f.Computed != nil || f.Numbering != nil || f.Unique || f.Parent ||
			!slices.Contains([]string{"string", "email", "phone"}, f.Type) ||
			f.Classification != "restricted" || f.ReadPermission != protection.Read || f.WritePermission != protection.Write || f.Mask != protection.Mask ||
			len(protection.Read) > 128 || len(protection.Write) > 128 || !contextPermission.MatchString(protection.Read) || !contextPermission.MatchString(protection.Write) ||
			!slices.Contains([]string{"", "redact", "last4"}, protection.Mask) {
			return fmt.Errorf("inconsistent or unsupported field access for %s", name)
		}
	}
	valid := map[string]bool{}
	for _, r := range m.Routes {
		switch r.Action {
		case "list", "lookup", "summary":
			valid["find"] = true
		default:
			valid[r.Action] = true
		}
	}
	seen := map[string]bool{}
	for _, r := range p.Rules {
		if seen[r.Name] || !contextCode.MatchString(r.Name) || (r.Effect != "allow" && r.Effect != "deny") ||
			!slices.Contains([]string{"any", "creator", "assigned", "independent"}, r.Subject) || len(r.Actions) == 0 {
			return fmt.Errorf("invalid context policy rule or repeated name")
		}
		seen[r.Name] = true
		for _, v := range []string{p.Tenant, p.Organization, r.Role, r.Purpose} {
			if v != "" && !contextCode.MatchString(v) {
				return fmt.Errorf("use exact context grant codes")
			}
		}
		for i, k := range r.Actions {
			if !valid[k] || slices.Contains(r.Actions[:i], k) || k == "create" && (r.Subject == "assigned" || r.Subject == "independent") {
				return fmt.Errorf("unsupported context action %s for %s", k, r.Name)
			}
		}
		var from time.Time
		for _, value := range []string{r.From, r.Until} {
			if value == "" {
				continue
			}
			at, err := time.Parse(time.RFC3339, value)
			if err != nil || value[len(value)-1] != 'Z' || !from.IsZero() && !from.Before(at) {
				return fmt.Errorf("use an increasing UTC access window for %s", r.Name)
			}
			from = at
		}
	}
	return nil
}

func RequireContextPolicy(m Module) Module {
	if m.ContextPolicy == nil {
		panic("missing generated context policy")
	}
	if err := m.ValidateContextPolicy(); err != nil {
		panic(err)
	}
	return m
}
