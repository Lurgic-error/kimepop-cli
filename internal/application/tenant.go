package application

import (
	"context"
	"maps"
	"slices"
	"strings"
)

// TenantProfile is an operator-managed policy scoped to one service.
// Deactivation is terminal and deliberately preserves the data.
type TenantProfile struct {
	Branding             *Branding           `json:"branding,omitempty"`
	MinimumRetentionDays *int                `json:"minimumRetentionDays,omitempty"`
	Holds                []LegalHold         `json:"holds,omitempty"`
	ReleaseHolds         []string            `json:"releaseHolds,omitempty"`
	Tenant               string              `json:"tenant"`
	Service              string              `json:"service"`
	Operator             string              `json:"operator"`
	Reason               string              `json:"reason"`
	State                string              `json:"state"`
	Version              int                 `json:"version"`
	DisplayName          string              `json:"displayName"`
	RecordLimit          int64               `json:"recordLimit"`
	RetentionDays        int                 `json:"retentionDays"`
	Roles                map[string][]string `json:"roles"`
}

func (p TenantProfile) ValidAfter(prev TenantProfile) bool {
	if !p.validPreservation() || p.Version != prev.Version+1 || prev.State == "deactivated" || p.Tenant == "" || p.Service == "" || p.RecordLimit < 0 || p.RetentionDays < 0 || p.RetentionDays > 36500 || !caseReference.MatchString(p.Reason) || !roleName.MatchString(p.Operator) || len(p.DisplayName) > 128 || strings.ContainsAny(p.DisplayName, "\r\n\t") || len(p.Roles) > 100 {
		return false
	}
	if prev.Version == 0 && p.State != "active" {
		return false
	}
	if p.State != "active" && p.State != "suspended" && p.State != "deactivated" {
		return false
	}
	for name, grants := range p.Roles {
		if !roleName.MatchString(name) || len(grants) == 0 || len(grants) > 128 {
			return false
		}
		for _, grant := range grants {
			resource, action, _ := strings.Cut(grant, ":")
			if !roleName.MatchString(resource) || !roleName.MatchString(action) {
				return false
			}
		}
	}
	return true
}

// TenantRoles can only narrow an identity provider's grants. Machine
// principals still require an explicit permission in the signed token.
type TenantRoles interface {
	TenantRoles(context.Context) (map[string][]string, error)
}

func (auth Auth) TenantPermissions(ctx context.Context, claims Record, grants []string) ([]string, error) {
	source, ok := auth.Revocations.(TenantRoles)
	if !ok {
		return grants, nil
	}
	roles, err := source.TenantRoles(ctx)
	if err != nil {
		return nil, err
	}
	if len(roles) == 0 {
		return grants, nil
	}
	permitted := map[string]bool{}
	for _, name := range grantList(claims["tenantRoles"]) {
		for _, grant := range roles[name] {
			if auth.Allows(claims, grants, grant) {
				permitted[grant] = true
			}
		}
	}
	return slices.Sorted(maps.Keys(permitted)), nil
}
