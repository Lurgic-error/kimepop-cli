package scaffold

import (
	"encoding/json"
	"slices"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func TestConsoleConsumerPermissions(t *testing.T) {
	startProject(t)
	run(t, true, "add-iam")
	const file = ".kimepop/consumer-permissions.json"
	write(t, file, `["invoice:create","invoice:read"]`)
	run(t, true, "generate")
	const registry = "internal/modules/roles/permissions.json"
	previous := read(t, registry)
	var names []string
	if err := json.Unmarshal([]byte(previous), &names); err != nil || !slices.Contains(names, "invoice:create") || !slices.Contains(names, "invoice:read") {
		t.Fatal("missing delegated grants", err)
	}
	run(t, true, "doctor")
	for _, bad := range []string{"invoice:*", "user:update", "constructor:read", "x:read,delete"} {
		write(t, file, `["`+bad+`"]`)
		run(t, false, "generate")
		if read(t, registry) != previous {
			t.Fatal("invalid grant changed registry", bad)
		}
	}
}

func TestConsoleNestedJSON(t *testing.T) {
	startProject(t)
	run(t, true, "m", "event", "-f", "payload:object(entries:json[])")
	var spec schema.Spec
	if err := json.Unmarshal([]byte(read(t, "internal/modules/event/event.spec.json")), &spec); err != nil {
		t.Fatal(err)
	}
	field := spec.Fields["payload"]
	obj := map[string]any{"x": 1}
	if err := field.Validate(map[string]any{"entries": []any{obj}}); err != nil {
		t.Fatal(err)
	}
	for _, invalid := range []map[string]any{{"entries": obj}, {"entries": []any{obj}, "extra": true}} {
		if field.Validate(invalid) == nil {
			t.Fatalf("expected rejection for %v", invalid)
		}
	}
}
