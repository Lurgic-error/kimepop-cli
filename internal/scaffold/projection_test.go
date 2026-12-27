package scaffold

import (
	"strings"
	"testing"
)

func TestColumnPolicy(t *testing.T) {
	startProject(t)
	run(t, true, "m", "sale")
	const path = "internal/modules/sale/sale.spec.json"
	const spec = `{"name":"sale","storage":"hybrid","columns":["price","units"],"fields":{"name":"string!","price":"decimal(20,2)!","units":"integer","memo":"encrypted","private":{"type":"string","internal":true}}}`
	for _, bad := range []string{"memo", "private", "missing", "units", "id", "price\";"} {
		write(t, path, strings.Replace(spec, `"price"`, `"`+bad+`"`, 1))
		run(t, false, "g")
	}
	write(t, path, spec)
	run(t, true, "g")
	run(t, true, "doctor")
}

func TestIAMProjectionDenied(t *testing.T) {
	startProject(t)
	run(t, true, "add-iam")
	const file = "internal/modules/users/user.spec.json"
	original := read(t, file)
	if !strings.Contains(original, `"email"`) {
		t.Fatal("missing email")
	}
	write(t, file, strings.Replace(original, "{", `{"storage":"hybrid","columns":["email"],`, 1))
	run(t, false, "g")
}
