package scaffold

import (
	"encoding/json"
	"maps"
	"os"
	"slices"
	"strings"
	"testing"
)

// A builder approval covers the exact files the developer saw. Check the
// two independent sides of that contract, the JSON delivered to the GUI and
// the changes on disk after the real CLI commits the reviewed proposal.
func TestWorkspaceReviewMatchesPublishedFiles(t *testing.T) {
	t.Chdir(t.TempDir())
	const source = `{"services":[
		{"name":"warehouse","database":"sqlite","modules":{
			"asset":{"name":"asset","fields":{"name":"string!"}},
			"bin":{"name":"bin","fields":{"label":"string!"}}}},
		{"name":"carrier","runtime":"external","database":"private-driver","metadata":{"team":"internal-team"}}
	]}`
	type summary struct {
		Name, Runtime, Database string
		Modules                 int
	}
	stock := summary{"warehouse", "go", "sqlite", 2}
	review := func(args []string, operation string, services []summary, added, removed []string) (string, map[string]string) {
		t.Helper()
		raw := run(t, true, append(args, "--dry-run", "--json")...)
		if strings.Contains(raw, "private-driver") || strings.Contains(raw, "internal-team") {
			t.Fatal("external metadata entered the public review")
		}
		var proposal struct {
			Operation, Approval string
			Risky               bool
			Added, Removed      []string
			Services            []summary
			Files               []struct{ Name, Change string }
		}
		if err := json.Unmarshal([]byte(raw), &proposal); err != nil {
			t.Fatal(err)
		}
		if proposal.Operation != operation || len(proposal.Approval) != 64 || proposal.Risky != (len(removed) > 0) ||
			!slices.Equal(proposal.Services, services) || !slices.Equal(proposal.Added, added) || !slices.Equal(proposal.Removed, removed) {
			t.Fatalf("incorrect %s service preview: %+v, added %v, removed %v", operation, proposal.Services, proposal.Added, proposal.Removed)
		}
		files := map[string]string{}
		for _, f := range proposal.Files {
			if _, duplicate := files[f.Name]; duplicate {
				t.Errorf("duplicate change for %s", f.Name)
			}
			files[f.Name] = f.Change
		}
		return proposal.Approval, files
	}
	before := map[string]string{}
	compare := func(files map[string]string) {
		t.Helper()
		after, err := workspaceHashes("tree")
		if err != nil {
			t.Fatal(err)
		}
		after["release.json"] = read(t, "tree/release.json")
		expected := map[string]string{}
		for file, value := range after {
			if _, ok := before[file]; !ok {
				expected[file] = "add"
			} else if value != before[file] {
				expected[file] = "update"
			}
		}
		for file := range before {
			if _, exists := after[file]; !exists {
				expected[file] = "remove"
			}
		}
		if !maps.Equal(expected, files) {
			t.Fatalf("reviewed %d and published %d files, changes differ", len(files), len(expected))
		}
		before = after
	}

	write(t, "services.json", source)
	create := []string{"workspace", "services.json", "tree"}
	original := []summary{{"carrier", "external", "", 0}, stock}
	code, files := review(create, "create", original, []string{"carrier", "warehouse"}, nil)
	for _, flags := range [][]string{
		{"--json"}, {"--json", "--dry-run", "--dry-run=false"}, {"--json", "--dry-run", "--approve", code},
		{"--approve", "invalid"}, {"--approve", code, "--approve", code},
	} {
		run(t, false, append(create, flags...)...)
	}
	if _, err := os.Stat("tree"); !os.IsNotExist(err) {
		t.Fatal("preview or invalid flags created output")
	}
	run(t, true, append(create, "--approve", code)...)
	compare(files)

	syncArgs := []string{"workspace", "sync", "services.json", "tree"}
	_, noChanges := review(syncArgs, "sync", original, nil, nil)
	compare(noChanges)
	write(t, "services.json", strings.Replace(source, "carrier", "supplier", 1))
	replacement := []summary{{"supplier", "external", "", 0}, stock}
	code, pending := review(syncArgs, "sync", replacement, []string{"supplier"}, []string{"carrier"})
	write(t, "tree/notes.md", "local notes")
	before["notes.md"] = contentHash([]byte("local notes"))
	run(t, false, append(syncArgs, "--approve", code)...)
	compare(nil)
	approval, fresh := review(syncArgs, "sync", replacement, []string{"supplier"}, []string{"carrier"})
	if approval == code || !maps.Equal(pending, fresh) {
		t.Fatal("an unrelated authored note must invalidate approval without changing the proposed file list")
	}
	run(t, true, append(syncArgs, "--approve", approval)...)
	compare(fresh)
}
