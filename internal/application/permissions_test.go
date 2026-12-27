package application

import (
	"github.com/Lurgic-error/kimepop-cli/internal/identity"
	"github.com/Lurgic-error/kimepop-cli/scripts/replay"
	"slices"
	"testing"
)

type catalogue map[string]any

func (c catalogue) Get(string, string) (Record, error) { return nil, ErrNotFound }
func (c catalogue) Visit(_ string, _ Query, visit func(Record) bool) error {
	for name, grants := range c {
		if !visit(Record{"name": name, "permissions": grants}) {
			break
		}
	}
	return nil
}
func TestNodePermissionResolution(t *testing.T) {
	c := catalogue{"administrator": []string{"*"}, "clerk": []string{"asset:read", "asset:create"}, "auditor": []any{"asset:read", "invoice:read"}, "invalid": []any{"*", 42}, "wrong": "*"}
	for _, tc := range []struct {
		name          string
		roles, direct any
		want          []string
	}{
		{"union", []string{"clerk", "auditor"}, nil, []string{"asset:create", "asset:read", "invoice:read"}},
		{"order", []any{"auditor", "clerk"}, nil, []string{"asset:create", "asset:read", "invoice:read"}},
		{"direct", []any{"clerk"}, []string{"asset:read", "report:export"}, []string{"asset:create", "asset:read", "report:export"}},
		{"unknown", []any{"missing"}, nil, nil},
		{"wildcard", []any{"administrator"}, nil, []string{"*"}},
		{"malformed", []any{"wrong", "invalid"}, []any{"*", 42}, nil},
		{"nil", nil, nil, nil},
		{"non-array", "administrator", "*", nil},
		{"null roles", nil, []any{"direct:read"}, []string{"direct:read"}},
		{"malformed roles", true, []any{"asset:create"}, []string{"asset:create"}},
		{"null direct", []any{"auditor"}, nil, []string{"asset:read", "invoice:read"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := permissions(c, Record{"roles": tc.roles, "directPermissions": tc.direct})
			if err != nil || !slices.Equal(got, tc.want) {
				t.Errorf("got %v, want %v, err %v", got, tc.want, err)
			}
		})
	}
}

func TestMissingRoleCatalogue(t *testing.T) {
	var empty catalogue
	got, err := permissions(empty, Record{"roles": []string{"administrator"}})
	if err != nil || len(got) != 0 {
		t.Fatal("null catalogue must grant nothing")
	}
}

func TestOriginalPermissionAssertions(t *testing.T) {
	replay.Run(t, "iamPermissions", func(method string, args []any) (any, error) {
		switch method {
		case "resolve":
			user := args[0].(map[string]any)
			roles, _ := user["roleCatalogue"].(map[string]any)
			grants, err := permissions(catalogue(roles), user)
			if grants == nil {
				grants = []string{}
			}
			return grants, err
		case "expand":
			return identity.ExpandPermissions(grantList(args[0]), grantList(args[1])), nil
		case "allows":
			return identity.Allows(grantList(args[0]), args[1].(string)), nil
		}
		panic("unrecognized permission operation")
	})
}
