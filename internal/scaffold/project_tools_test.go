package scaffold

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
)

func TestInitializeDirectory(t *testing.T) {
	t.Chdir(t.TempDir())
	write(t, "LICENSE", "existing")
	write(t, "README.md", "authored")
	mustContain(t, run(t, true, "init", "service", "--dry-run"), "kimepop.json")
	if _, err := os.Stat("kimepop.json"); !os.IsNotExist(err) {
		t.Fatal("dry run modified directory")
	}
	write(t, "main.go", "authored")
	run(t, false, "init", "service")
	if read(t, "main.go") != "authored" {
		t.Fatal("overwrote entrypoint")
	}
	if _, err := os.Stat("kimepop.json"); !os.IsNotExist(err) {
		t.Fatal("partial init")
	}
	if err := os.Remove("main.go"); err != nil {
		t.Fatal(err)
	}
	run(t, true, "init", "service", "--enterprise")
	if read(t, "README.md") != "authored" || read(t, "LICENSE") != "existing" {
		t.Fatal("overwrote project files")
	}
	mustContain(t, run(t, true, "inspect"), `"database":"postgres"`, `"enterprise":true`)
	run(t, true, "m", "invoice")
	run(t, true, "doctor")
	run(t, false, "init", "other")
}

func TestProjectMetadata(t *testing.T) {
	t.Chdir(t.TempDir())
	for _, shell := range []string{"zsh", "bash", "fish"} {
		mustContain(t, run(t, true, "completion", shell), "routes", "generate", "kimepop-go")
	}
	run(t, false, "completion", "unknown")
	mustContain(t, run(t, true, "version"), version, "go", "arch")
	if strings.TrimSpace(run(t, true, "--version")) != version {
		t.Fatal("changed old version output")
	}
	var doc struct {
		Schema      string `json:"$schema"`
		Properties  map[string]any
		Definitions map[string]any `json:"$defs"`
	}
	if err := json.Unmarshal([]byte(run(t, true, "spec-schema")), &doc); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(doc.Schema, "2020-12") || doc.Properties["fields"] == nil || doc.Properties["imports"] == nil || doc.Definitions["Field"] == nil || doc.Definitions["Action"] == nil {
		t.Fatal("incomplete editor schema")
	}
	startProject(t)
	run(t, true, "m", "parcel")
	raw := run(t, true, "fixtures", "parcel", "--count", "3")
	var rows []object
	if json.Unmarshal([]byte(raw), &rows) != nil || len(rows) != 3 {
		t.Fatal("fixture command")
	}
	mustContain(t, run(t, true, "permissions"), "parcel:read")
}
