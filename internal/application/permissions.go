package application

import (
	"maps"
	"slices"
	"strings"

	"github.com/Lurgic-error/kimepop-cli/internal/identity"
)

// Allows applies the same grant semantics to HTTP and nested use cases.
func (auth Auth) Allows(actor Record, grants []string, permission string) bool {
	if strings.TrimSpace(permission) == "" {
		return false
	}
	if auth.Authority != nil && actor["principalType"] == "service" {
		return slices.Contains(grants, permission)
	}
	return identity.Allows(grants, permission)
}

// A grant list is an all-or-nothing declaration. Both native repositories
// and JSON-backed repositories must enforce the same rule.
func grantList(value any) []string {
	switch list := value.(type) {
	case []string:
		return list
	case []any:
		result := make([]string, len(list))
		for i, v := range list {
			s, ok := v.(string)
			if !ok {
				return nil
			}
			result[i] = s
		}
		return result
	}
	return nil
}

func permissions(tx Reader, user Record) ([]string, error) {
	allowed := map[string]bool{}
	grant := func(value any) {
		for _, p := range grantList(value) {
			allowed[p] = true
		}
	}
	grant(user["directPermissions"])
	roles := grantList(user["roles"])
	if len(roles) > 0 {
		err := tx.Visit("roles", Query{Equal: map[string]string{"isArchived": "false"}}, func(row Record) bool {
			if slices.Contains(roles, text(row, "name")) {
				grant(row["permissions"])
			}
			return true
		})
		if err != nil {
			return nil, err
		}
	}
	return slices.Sorted(maps.Keys(allowed)), nil
}
