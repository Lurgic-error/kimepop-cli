package scaffold

import (
	"io"
	"os"
	"strings"
	"testing"
)

func TestClassifiedFieldsRequireManagedAccessChecks(t *testing.T) {
	t.Chdir(t.TempDir())
	run(t, true, "new", "records", "--db", "sqlite")
	t.Chdir("records")
	run(t, true, "m", "claim", "-f", "title:string!")
	const (
		spec      = "internal/modules/claim/claim.spec.json"
		generated = "internal/modules/claim/module_gen.go"
		hook      = "internal/modules/claim/hooks.go"
		writer    = "internal/application/write.go"
	)
	original := read(t, writer)
	guard := `if f.Classification != "" && (f.WritePermission == "" || !slices.Contains(a.grants, f.WritePermission)) {`
	stale := strings.Replace(original, guard, "if false { // "+guard, 1)
	if stale == original {
		t.Fatal("expected installed field guard")
	}
	write(t, writer, stale)
	run(t, true, "generate", "claim") // Public-only projects remain compatible.
	authored := read(t, hook) + "\n// Local claim check.\n"
	write(t, hook, authored)
	edited := `{"name":"claim","fields":{"title":"string!","account":{"type":"string","classification":"restricted","readPermission":"claim:viewPrivate","writePermission":"claim:changePrivate","mask":"last4"}}}` + "\n"
	write(t, spec, edited)
	before := read(t, generated)
	reject := func(args ...string) {
		t.Helper()
		err := Run(args, io.Discard)
		if err == nil || !strings.Contains(err.Error(), "kimepop-go upgrade") {
			t.Fatalf("%s accepted a stale runtime or omitted upgrade guidance: %v", args[0], err)
		}
		if read(t, generated) != before || read(t, spec) != edited || read(t, hook) != authored {
			t.Fatal("stale runtime changed business files")
		}
	}
	reject("generate", "claim")
	reject("plan")
	reject("m", "sibling", "-f", "label:string")
	if _, err := os.Stat("internal/modules/sibling"); !os.IsNotExist(err) {
		t.Fatal("unexpected sibling module")
	}
	write(t, writer, original)
	for _, sample := range [][2]string{
		{"internal/application/access.go", "slices.Contains(grants, f.ReadPermission)"},
		{"internal/application/fields.go", "m.Fields[k].Protected()"},
		{"internal/application/read.go", "presentation(m, r, false, req.Grants)"},
		{"internal/application/read.go", "presentation(m, row, true, w.grants)"},
		{"internal/schema/content.go", `f.Classification != ""`},
	} {
		file, marker := sample[0], sample[1]
		src := read(t, file)
		if !strings.Contains(src, marker) {
			t.Fatal("stale test case for " + file)
		}
		write(t, file, strings.Replace(src, marker, "false /* "+marker+" */", 1))
		reject("generate", "--dry-run")
		write(t, file, src)
	}
	write(t, writer, stale)
	run(t, true, "upgrade", "--allow-dirty", "--dry-run")
	if read(t, writer) != stale || read(t, generated) != before {
		t.Fatal("preview wrote source")
	}
	run(t, true, "upgrade", "--allow-dirty")
	if read(t, writer) != original || read(t, spec) != edited || read(t, hook) != authored {
		t.Fatal("upgrade replaced authored work or missed the runtime")
	}
	write(t, writer, strings.ReplaceAll(original, "\n", "\r\n"))
	run(t, true, "generate", "claim")
	if !strings.Contains(read(t, generated), "claim:viewPrivate") {
		t.Fatal("grant missing after runtime upgrade")
	}
}
