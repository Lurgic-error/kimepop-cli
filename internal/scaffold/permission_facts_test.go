package scaffold

import (
	"strings"
	"testing"
)

func TestRepeatedPermissionOptions(t *testing.T) {
	// A duplicate is always ambiguous, even outside an initialized project.
	// Never let flag diagnostics print the second argument.
	t.Chdir(t.TempDir())
	base := []string{"permissions", "explain", "--actor", "maker", "--module", "ticket", "--action", "find",
		"--grants", "ticket:read", "--record", "{}", "--claims", "{}"}
	for _, name := range []string{"actor", "module", "action", "grants", "record", "claims"} {
		for _, repeated := range [][]string{{"--" + name, "private-input"}, {"-" + name + "=private-input"}, {"--" + name + "=private-input"}} {
			var out strings.Builder
			err := Run(append(base, repeated...), &out)
			if err == nil || !strings.Contains(err.Error(), "only once") || strings.Contains(err.Error(), "private-input") || out.Len() != 0 {
				t.Errorf("expected a private duplicate diagnostic for %s before opening a project", name)
			}
		}
	}
}

func TestSyntheticGrantOverride(t *testing.T) {
	startProject(t)
	run(t, true, "m", "ticket")
	run(t, true, "add-iam")
	base := []string{"permissions", "explain", "--module", "ticket", "--action", "find", "--actor", "administrator"}
	if got := run(t, true, base...); !strings.HasPrefix(got, "allow ticket:read") {
		t.Fatal("the saved seed role must supply grants when the override is omitted")
	}
	if got := run(t, true, append(base, "--grants", "ticket:create")...); !strings.HasPrefix(got, "deny ticket:read") {
		t.Fatal("an explicit override must replace the role grants")
	}
	for _, invalid := range [][]string{{"--grants", ""}, {"--grants="}, {"--grants", "ticket:read,"}, {"--grants", " ,ticket:read"}} {
		var out strings.Builder
		err := Run(append(base, invalid...), &out)
		if err == nil || !strings.Contains(err.Error(), "grant") || out.Len() != 0 {
			t.Error("an empty grant must fail without a partial result or a fallback to the administrator role")
		}
	}
}

func TestSyntheticRecordPermissions(t *testing.T) {
	startProject(t)
	run(t, true, "m", "note", "-f", "name:string!", "--module-options", `{"recordScope":"creator"}`)
	run(t, true, "m", "entry", "-f", "name:string!", "--module-options", `{"recordScope":"register","actions":["create","find","list"]}`)
	run(t, true, "m", "claim", "-f", "name:string!", "--module-options", `{"contextPolicy":{"version":1,"rules":[{"name":"mine","subject":"creator","actions":["find"],"effect":"allow"}]}}`)
	run(t, true, "m", "shop", "-f", "code:string!,price:integer", "--module-options", `{"customActions":{"receipt":{"builtin":"records","target":"query","method":"GET","path":"receipt","permission":"shop:receipt","projection":{"filters":{"refCode":"code"},"columns":{"units":"price"},"limit":10}}}}`)
	inspect := func(want, module, action, actor, grants string) {
		t.Helper()
		out := run(t, true, "permissions", "explain", "--module", module, "--action", action, "--actor", actor, "--grants", grants,
			"--record", `{"createdBy":{"userId":"maker"},"details":"private-facts"}`)
		if !strings.HasPrefix(out, want+" ") || strings.Contains(out, "private-facts") {
			t.Errorf("wrong grant for %s.%s, expected %s", module, action, want)
		}
	}
	inspect("allow", "note", "find", "maker", "note:read")
	inspect("deny", "note", "find", "peer", "note:read")
	inspect("deny", "note", "list", "peer", "note:read")
	inspect("allow", "entry", "find", "peer", "entry:read")
	inspect("allow", "entry", "list", "peer", "entry:read")
	inspect("deny", "entry", "create", "peer", "entry:create")
	inspect("allow", "claim", "list", "maker", "claim:read")
	inspect("deny", "claim", "list", "peer", "claim:read")
	inspect("deny", "claim", "find", "peer", "claim:read")
	inspect("deny", "shop", "receipt", "reader", "shop:receipt")
	inspect("deny", "shop", "receipt", "reader", "shop:read")
	inspect("allow", "shop", "receipt", "reader", "shop:read,shop:receipt")
	matrix := run(t, true, "permissions", "matrix")
	if !strings.Contains(matrix, "\tshop\treceipt\tshop:receipt + shop:read\tunassigned") {
		t.Error("the projected query needs both the action and read grants")
	}
}
