package scaffold

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
)

func TestGoDocumentationOwnership(t *testing.T) {
	startProject(t)
	run(t, true, "m", "widget", "-f", "name:string!")
	outputs := []string{"docs/API.md", "internal/modules/openapi.json", "docs/_generated/KIMEPOP.md", "docs/_generated/GUI.md"}
	load := func() map[string]string {
		var state struct {
			Artifacts map[string]string `json:"documentation"`
		}
		if err := json.Unmarshal([]byte(read(t, stateFile)), &state); err != nil {
			t.Fatal(err)
		}
		return state.Artifacts
	}
	check := func() {
		h := load()
		if len(h) != len(outputs) {
			t.Fatal("expected ownership of exactly four documentation files")
		}
		for _, name := range outputs {
			if h[name] != contentHash([]byte(read(t, name))) {
				t.Fatalf("unverified documentation file %s", name)
			}
		}
	}
	check()
	initial := read(t, stateFile)
	doc, api := read(t, outputs[0]), read(t, outputs[1])
	authored := read(t, "internal/modules/widget/hooks.go") + "\n// Keep this policy\n"
	write(t, "internal/modules/widget/hooks.go", authored)
	write(t, "internal/modules/widget/widget.spec.json", `{"name":"widget","fields":{"memo":{"type":"string"}}}`)
	preview := run(t, true, "docs", "--dry-run")
	mustContain(t, preview, "would update docs/API.md", "would update internal/modules/openapi.json", "would update "+stateFile)
	if read(t, stateFile) != initial || read(t, outputs[0]) != doc {
		t.Fatal("preview changed an artifact")
	}
	for _, name := range outputs {
		saved := read(t, name)
		write(t, name, saved+"\nPreserve the local change.\n")
		run(t, false, "docs")
		run(t, false, "generate")
		run(t, false, "upgrade", "--allow-dirty")
		if !strings.Contains(read(t, name), "Preserve the local change.") || read(t, stateFile) != initial {
			t.Fatal("modified documentation or its ownership changed")
		}
		write(t, name, saved)
	}
	if read(t, outputs[1]) != api {
		t.Fatal("a rejected document update left partial output")
	}
	write(t, outputs[0], strings.ReplaceAll(doc, "\n", "\r\n"))
	run(t, true, "docs")
	check()
	mustContain(t, read(t, outputs[0]), "memo")
	mustContain(t, read(t, outputs[1]), "memo")
	if read(t, "internal/modules/widget/hooks.go") != authored {
		t.Fatal("authored source changed")
	}
	if plan := run(t, true, "docs", "--dry-run"); plan != "" {
		t.Fatal("repeated documentation update was not empty")
	}
	if err := os.Remove(outputs[2]); err != nil {
		t.Fatal(err)
	}
	run(t, true, "docs")
	check()
}

func TestGoDocumentationLegacyOwnership(t *testing.T) {
	startProject(t)
	var state map[string]any
	if err := json.Unmarshal([]byte(read(t, stateFile)), &state); err != nil {
		t.Fatal(err)
	}
	delete(state, "documentation")
	legacy := string(pretty(state))
	write(t, stateFile, legacy)
	api := read(t, "docs/API.md")
	write(t, "docs/API.md", "# Authored manual\n")
	run(t, false, "docs")
	if read(t, stateFile) != legacy || read(t, "docs/API.md") != "# Authored manual\n" {
		t.Fatal("legacy documentation was overwritten")
	}
	write(t, "docs/API.md", api)
	run(t, true, "upgrade", "--allow-dirty")
	mustContain(t, read(t, stateFile), "\"documentation\"", contentHash([]byte(api)))
}

func TestGoDocumentationConflictingOwnership(t *testing.T) {
	startProject(t)
	var state map[string]any
	if err := json.Unmarshal([]byte(read(t, stateFile)), &state); err != nil {
		t.Fatal(err)
	}
	state["authored"].(map[string]any)["docs/API.md"] = contentHash([]byte(read(t, "docs/API.md")))
	before := string(pretty(state))
	write(t, stateFile, before)
	run(t, false, "docs")
	run(t, false, "upgrade", "--allow-dirty")
	if read(t, stateFile) != before {
		t.Fatal("ownership changed despite conflicting documentation claims")
	}
}
