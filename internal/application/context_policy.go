package application

import (
	"slices"
	"strings"
	"time"
)

// A wildcard resource permission is never a tenant, role, purpose or
// assignment. A conflicting tenant/organization binding fails closed.
func exactScope(grants []string, namespace, value string) bool {
	if value == "" {
		return true
	}
	prefix := namespace + ":"
	match := false
	for _, g := range grants {
		if strings.HasPrefix(g, prefix) {
			if g != prefix+value {
				return false
			}
			match = true
		}
	}
	return match
}

// ExplainContext only evaluates the contextual layer. It is deliberately
// separate from HTTP responses, which never include a policy or rule name.
func ExplainContext(m Module, actor Record, grants []string, action string, row Record, now time.Time) Decision {
	p := m.ContextPolicy
	if p == nil {
		return Decision{true, "no context policy"}
	}
	id := text(actor, "userId")
	if id == "" || !exactScope(grants, "tenant", p.Tenant) || !exactScope(grants, "organization", p.Organization) ||
		(p.Tenant != "" && actor["tenantId"] != nil && actor["tenantId"] != p.Tenant) ||
		(p.Organization != "" && actor["organizationId"] != nil && actor["organizationId"] != p.Organization) {
		return Decision{false, "missing or conflicting authority"}
	}
	owner, _ := row["createdBy"].(Record)
	key := text(row, m.ID)
	result := Decision{false, "no matching rule"}
	for _, r := range p.Rules {
		if !slices.Contains(r.Actions, action) || r.Role != "" && !slices.Contains(grants, "role:"+r.Role) ||
			r.Purpose != "" && (!slices.Contains(grants, "purpose:"+r.Purpose) || actor["purpose"] != nil && actor["purpose"] != r.Purpose) {
			continue
		}
		if r.From != "" {
			at, err := time.Parse(time.RFC3339, r.From)
			if err != nil {
				return Decision{false, "invalid window"}
			}
			if now.Before(at) {
				continue
			}
		}
		if r.Until != "" {
			at, err := time.Parse(time.RFC3339, r.Until)
			if err != nil {
				return Decision{false, "invalid window"}
			}
			if !now.Before(at) {
				continue
			}
		}
		switch r.Subject {
		case "creator":
			if text(owner, "userId") != id {
				continue
			}
		case "assigned":
			if key == "" || !slices.Contains(grants, m.Key+":assigned:"+key) {
				continue
			}
		case "independent":
			if !independentReviewer(actor, row) {
				continue
			}
		case "any":
		default:
			return Decision{false, "invalid subject"}
		}
		if r.Effect != "allow" {
			return Decision{false, r.Name}
		}
		result = Decision{true, r.Name}
	}
	return result
}
