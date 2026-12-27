package scaffold

import (
	"io"
	"os"
	"strings"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func TestConditionalFieldsRequireManagedChecks(t *testing.T) {
	t.Chdir(t.TempDir())
	run(t, true, "new", "records", "--db", "sqlite")
	t.Chdir("records")
	run(t, true, "m", "base", "-f", "title:string!")
	const (
		reader = "internal/application/fields.go"
		module = "internal/modules/claim"
		guard  = " || !f.Visible(r)"
		rules  = `{"note":{"visibleWhen":{"paid":true}},"comment":{"mutableWhen":{"paid":false}},"invoice":{"requiredWhen":{"paid":true}}}`
	)
	fields := read(t, reader)
	legacy := strings.Replace(fields, guard, " /*"+guard+" */", 1)
	if fields == legacy {
		t.Fatal("expected a visibility check")
	}
	write(t, reader, legacy)
	run(t, true, "generate", "base") // No condition, no new requirement.
	deny := func(args ...string) {
		t.Helper()
		if err := Run(args, io.Discard); err == nil || !strings.Contains(err.Error(), "kimepop-go upgrade") {
			t.Fatalf("expected upgrade guidance from %s, got %v", args[0], err)
		}
	}
	add := []string{"m", "claim", "-f", "paid:boolean!,note:string,comment:string,invoice:string", "--field-options", rules}
	deny(add...)
	if _, err := os.Stat(module); !os.IsNotExist(err) {
		t.Fatal("stale add-module wrote a spec")
	}
	write(t, reader, fields)
	run(t, true, add...)
	hook := read(t, module+"/hooks.go") + "\n// Preserve the application review.\n"
	write(t, module+"/hooks.go", hook)
	spec := read(t, module+"/claim.spec.json")
	code := read(t, module+"/module_gen.go")
	for _, stale := range [][2]string{
		{"internal/application/write.go", "f.RequiredFor(r)"},
		{reader, "!f.Mutable(previous)"},
		{reader, "!f.Mutable(current)"},
		{"internal/schema/advanced.go", "matches(f.VisibleWhen, r)"},
	} {
		path, part := stale[0], stale[1]
		prior := read(t, path)
		if !strings.Contains(prior, part) {
			t.Fatal("unexpected managed source in " + path)
		}
		write(t, path, strings.Replace(prior, part, "false /* "+part+" */", 1))
		deny("generate", "claim")
		if read(t, module+"/module_gen.go") != code {
			t.Fatal("generated over an incompatible runtime")
		}
		write(t, path, prior)
	}
	write(t, reader, legacy)
	deny("plan")
	run(t, true, "upgrade", "--allow-dirty", "--dry-run")
	if read(t, reader) != legacy {
		t.Fatal("preview changed a file")
	}
	run(t, true, "upgrade", "--allow-dirty")
	if read(t, reader) != fields || read(t, module+"/claim.spec.json") != spec || read(t, module+"/hooks.go") != hook {
		t.Fatal("upgrade missed protection or lost authored changes")
	}
	write(t, reader, strings.ReplaceAll(fields, "\n", "\r\n"))
	run(t, true, "generate", "claim")
}

func TestConditionalFieldCLIOptions(t *testing.T) {
	makeFields := func() map[string]schema.Field {
		return map[string]schema.Field{
			"paid": {Type: "boolean"}, "channel": {Type: "enum", Values: []string{"east", "west"}},
			"invoice": {Type: "string"}, "note": {Type: "string"}, "comment": {Type: "string"},
		}
	}
	fields := makeFields()
	if err := applyFieldOptions(fields, `{"invoice":{"requiredWhen":{"paid":true}},"note":{"visibleWhen":{"paid":true,"channel":"east"}},"comment":{"mutableWhen":{"paid":false}}}`); err != nil {
		t.Fatal(err)
	}
	off := map[string]any{"paid": false, "channel": "east"}
	on := map[string]any{"paid": true, "channel": "east"}
	if fields["invoice"].RequiredFor(off) || !fields["invoice"].RequiredFor(on) || fields["note"].Visible(off) || !fields["note"].Visible(on) || !fields["comment"].Mutable(off) || fields["comment"].Mutable(on) {
		t.Fatal("unexpected condition projection")
	}
	for _, raw := range []string{
		`{"note":{"visibleWhen":{}}}`, `{"note":{"visibleWhen":{"paid":"true"}}}`, `{"note":{"visibleWhen":{"channel":"bad"}}}`,
		`{"note":{"visibleWhen":{"unknown":true}}}`, `{"paid":{"requiredWhen":{"paid":false}}}`,
		`{"paid":{"visibleWhen":{"channel":"east"}},"note":{"mutableWhen":{"paid":false}}}`,
		`{"note":{"visibleWhen":{"paid":true},"index":true}}`,
	} {
		if applyFieldOptions(makeFields(), raw) == nil {
			t.Fatalf("unsupported condition accepted %s", raw)
		}
	}
}
