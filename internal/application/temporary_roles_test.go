package application

import "testing"

func TestTemporaryRolesExcludeProtectedAuthority(t *testing.T) {
	for _, grant := range []string{"workflow:human", "Console:readAudit", "user:delegate", "role:approve", "product:read", "workflowStep:write"} {
		policy := &AccountPolicy{
			TemporaryRoles: map[string]TemporaryRole{
				"reader": {Permissions: []string{grant}},
				"parent": {Inherits: []string{"reader"}},
			},
			EmergencyRoles: []string{"parent"},
		}
		business := grant == "product:read" || grant == "workflowStep:write"
		if policy.validRoles() != business || (len(policy.resolveRole("parent")) != 0) != business {
			t.Errorf("expected temporary role eligibility for %s to be %t", grant, business)
		}
	}
}
