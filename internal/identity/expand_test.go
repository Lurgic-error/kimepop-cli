package identity

import (
	"slices"
	"testing"
)

func TestNodeExpandPermissions(t *testing.T) {
	known := []string{"invoice:read", "asset:read", "asset:create", "asset:read"}
	for _, tc := range []struct{ grants, want []string }{
		{[]string{"asset:*"}, []string{"asset:create", "asset:read"}},
		{[]string{"*"}, []string{"asset:create", "asset:read", "invoice:read"}},
		{[]string{"invoice:read", "bogus:read"}, []string{"invoice:read"}},
		{nil, nil},
	} {
		if got := ExpandPermissions(tc.grants, known); !slices.Equal(got, tc.want) {
			t.Fatalf("%v -> %v", tc.grants, got)
		}
	}
	if known[0] != "invoice:read" {
		t.Error("catalogue reordered")
	}
}
