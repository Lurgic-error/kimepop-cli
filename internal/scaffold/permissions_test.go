package scaffold

import (
	"strings"
	"testing"
)

func TestPermissionInspection(t *testing.T) {
	startProject(t)
	run(t, true, "m", "ticket")
	write(t, "internal/modules/ticket/ticket.spec.json", `{"name":"ticket","fields":{"owner":"string!"},"accessRules":[{"name":"mine","match":{"owner":"userId"},"effect":"allow","actions":["find"]},{"name":"blocked","claims":{"locked":"yes"},"effect":"deny","actions":["find"]}]}`)
	run(t, true, "add-iam")
	args := func(actor, action string) []string {
		return []string{"permissions", "explain", "--actor", actor, "--module", "ticket", "--action", action, "--record", `{"owner":"administrator"}`}
	}
	check := func(actor, want, reason string, more ...string) {
		t.Helper()
		out := run(t, true, append(args(actor, "find"), more...)...)
		if !strings.Contains(out, want) || !strings.Contains(out, reason) || !strings.Contains(out, "ticket:read") || strings.Contains(out, "internal-only") {
			t.Fatal(out)
		}
	}
	check("administrator", "allow", "mine")
	check("administrator", "deny", "blocked", "--claims", `{"locked":"yes","details":"internal-only"}`)
	check("reviewer", "deny", "missing grant")
	check("reviewer", "deny", "no matching grant", "--grants", "ticket:read")
	run(t, false, append(args("administrator", "find"), "--claims", `{"userId":"override"}`)...)
	run(t, false, args("administrator", "unset")...)
	out := run(t, true, "permissions", "matrix")
	if !strings.Contains(out, "administrator") || !strings.Contains(out, "ticket:read") || !strings.Contains(out, "allow") {
		t.Fatal(out)
	}
}
func TestGrantCatalogue(t *testing.T) {
	startProject(t)
	run(t, true, "m", "ticket")
	write(t, "internal/modules/ticket/ticket.spec.json", `{"name":"ticket","fields":{"owner":"string!","name":{"type":"string","classification":"pii","readPermission":"ticket:phone","writePermission":"ticket:changePhone"}}}`)
	run(t, true, "add-iam")
	grants := read(t, "internal/modules/roles/permissions.json")
	for _, v := range []string{"user:invite", "user:delegate", "user:approveGrant", "user:reviewAccess", "user:renewGrant", "user:revokeGrant", "user:emergencyAccess", "ticket:phone", "ticket:changePhone"} {
		if !strings.Contains(grants, v) {
			t.Errorf("missing %s", v)
		}
	}
}
