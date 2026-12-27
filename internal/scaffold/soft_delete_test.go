package scaffold

import (
	"io"
	"os"
	"strings"
	"testing"
)

func TestRecoverableRemovalUpgrade(t *testing.T) {
	t.Chdir(t.TempDir())
	run(t, true, "new", "records", "--db", "sqlite")
	t.Chdir("records")
	const (
		writer = "internal/application/write.go"
		module = "internal/modules/claim"
		rules  = `{"softDelete":true}`
	)
	current := read(t, writer)
	legacy := strings.ReplaceAll(current, "kimepopTrash", "oldMarker")
	write(t, writer, legacy)
	run(t, true, "m", "base", "-f", "title:string!")
	deny := func(args ...string) {
		t.Helper()
		if err := Run(args, io.Discard); err == nil || !strings.Contains(err.Error(), "kimepop-go upgrade") {
			t.Fatalf("expected upgrade guidance from %s, got %v", args[0], err)
		}
	}
	add := []string{"m", "claim", "-f", "title:string!", "--module-options", rules}
	deny(add...)
	if _, err := os.Stat(module); !os.IsNotExist(err) {
		t.Fatal("stale runtime added a module")
	}
	write(t, writer, current)
	run(t, true, add...)
	hook := read(t, module+"/hooks.go") + "\n// Keep this local note.\n"
	write(t, module+"/hooks.go", hook)
	spec := read(t, module+"/claim.spec.json")
	file := read(t, module+"/module_gen.go")
	if !strings.Contains(spec, `"softDelete": true`) {
		t.Fatal("missing removal opt-in")
	}
	write(t, writer, legacy+"\n// kimepopTrash\n")
	deny("generate", "claim")
	if read(t, module+"/module_gen.go") != file {
		t.Fatal("incompatible generation replaced a file")
	}
	run(t, true, "upgrade", "--dry-run", "--allow-dirty")
	if read(t, writer) != legacy+"\n// kimepopTrash\n" {
		t.Fatal("preview wrote managed source")
	}
	run(t, true, "upgrade", "--allow-dirty")
	run(t, true, "generate", "claim")
	if read(t, writer) != current || read(t, module+"/claim.spec.json") != spec || read(t, module+"/hooks.go") != hook {
		t.Fatal("upgrade lost work or missed the removal runtime")
	}
	for _, args := range [][]string{
		{"--statuses", "draft,accepted,archived", "--module-options", rules},
		{"--module-options", `{"softDelete":true,"actions":["archive","find","list"]}`},
		{"--module-options", `{"softDelete":true,"recordScope":"creator"}`},
	} {
		run(t, false, append([]string{"m", "unsupported", "-f", "title:string!"}, args...)...)
		if _, err := os.Stat("internal/modules/unsupported"); !os.IsNotExist(err) {
			t.Fatal("unsupported option wrote source")
		}
	}
}
