package scaffold

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func TestWorkflowSetRecovery(t *testing.T) {
	startProject(t)
	run(t, true, "m", "ticket", "--statuses", "draft,review,approved")
	file := "internal/modules/ticket/ticket.spec.json"
	original := read(t, file)
	write(t, "graph.json", `{"draft":["review"],"review":["approved"]}`)
	call := func(extra ...string) string {
		return run(t, true, append([]string{"workflow", "set", "ticket", "graph.json"}, extra...)...)
	}
	preview := call("--dry-run")
	if read(t, file) != original {
		t.Fatal("preview changed the spec")
	}
	const base = ".kimepop/.gui-backups"
	if _, err := os.Stat(base); !os.IsNotExist(err) {
		t.Fatal("preview left backup files")
	}
	result := call()
	_, p, ok := strings.Cut(result, "Backup ")
	if !ok {
		t.Fatal("successful workflow edit did not identify its original spec backup")
	}
	backup, _, _ := strings.Cut(p, "\n")
	if filepath.ToSlash(filepath.Dir(backup)) != base || read(t, filepath.Join(backup, file)) != original || read(t, filepath.Join(backup, "added.json")) != "[]" {
		t.Fatal("incomplete backup")
	}
	if read(t, base+"/.gitignore") != "*\n" {
		t.Fatal("missing ignore rule")
	}
	if !strings.Contains(preview, "draft") || !strings.Contains(preview, "approved") {
		t.Fatal("preview did not identify the graph")
	}
	saved := read(t, file)
	before, err := os.Stat(file)
	if err != nil || saved == original {
		t.Fatal("expected a changed spec")
	}
	write(t, "graph.json", `{"approved":[],"review":["approved"],"draft":["review"]}`)
	if !strings.Contains(call(), "No change") || read(t, file) != saved {
		t.Fatal("equivalent graph rewrote the spec")
	}
	after, err := os.Stat(file)
	if err != nil || !os.SameFile(before, after) {
		t.Fatal("repeat replaced the file")
	}
	entries, err := os.ReadDir(base)
	if err != nil || len(entries) != 2 {
		t.Fatal("repeat created extra backups or left a lock")
	}
	run(t, true, "g")
	if read(t, filepath.Join(backup, file)) != original {
		t.Fatal("generation changed the backup")
	}
}

func TestWorkflowSetProtectsReview(t *testing.T) {
	for _, kind := range []string{"locked", "linked", "changed", "ignore"} {
		t.Run(kind, func(t *testing.T) {
			startProject(t)
			run(t, true, "m", "ticket", "--statuses", "draft,review,approved")
			write(t, "graph.json", `{"draft":["review"]}`)
			file := "internal/modules/ticket/ticket.spec.json"
			dir := ".kimepop/.gui-backups"
			cwd, err := os.Getwd()
			if err != nil {
				t.Fatal(err)
			}
			p := project{root: cwd, pending: map[string]bool{}, specs: map[string]schema.Spec{}, modules: map[string]schema.Module{}}
			if err = p.load(); err != nil {
				t.Fatal(err)
			}
			outside := t.TempDir()
			if kind == "linked" {
				if err = os.Symlink(outside, dir); err != nil {
					t.Skip("symbolic links unavailable")
				}
			} else {
				if err = os.MkdirAll(dir, 0700); err != nil {
					t.Fatal(err)
				}
				switch kind {
				case "locked":
					write(t, dir+"/.workflow.lock", "another edit")
				case "ignore":
					write(t, dir+"/.gitignore", "!*\n")
				case "changed":
					write(t, file, strings.Replace(read(t, file), "approved", "closed", 1))
				}
			}
			original := read(t, file)
			var out bytes.Buffer
			if err = p.workflow([]string{"set", "ticket", "graph.json"}, false, &out); err == nil {
				t.Fatal("published an unreviewed or unrecoverable change")
			}
			if read(t, file) != original {
				t.Fatal("refusal must preserve the spec")
			}
			if kind == "locked" && read(t, dir+"/.workflow.lock") != "another edit" {
				t.Fatal("removed a different writer’s lock")
			}
			if kind == "ignore" && read(t, dir+"/.gitignore") != "!*\n" {
				t.Fatal("overwrote authored ignore rules")
			}
			entries, err := os.ReadDir(outside)
			if err != nil || len(entries) != 0 {
				t.Fatal("followed a directory link")
			}
		})
	}
}

func TestWorkflowSetProposal(t *testing.T) {
	startProject(t)
	run(t, true, "m", "ticket", "--statuses", "draft,review,approved")
	const file = "internal/modules/ticket/ticket.spec.json"
	const graph = `{"draft":["review"]}`
	original := read(t, file)
	write(t, "graph.json", graph)
	write(t, "large.json", graph+strings.Repeat(" ", 1<<20))
	for _, name := range []string{"large.json", "link.json"} {
		t.Run(name, func(t *testing.T) {
			if name == "link.json" {
				if err := os.Symlink("graph.json", name); err != nil {
					t.Skip("symbolic links unavailable")
				}
			}
			run(t, false, "workflow", "set", "ticket", name, "--dry-run")
			run(t, false, "workflow", "set", "ticket", name)
			if read(t, file) != original {
				t.Fatal("refused proposal changed the spec")
			}
			if _, err := os.Stat(".kimepop/.gui-backups"); !os.IsNotExist(err) {
				t.Fatal("refused proposal left backup files")
			}
		})
	}
	root, err := os.OpenRoot(".")
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	info, err := root.Stat(file)
	if err != nil {
		t.Fatal(err)
	}
	check := func(reason string) {
		t.Helper()
		_, err := saveWorkflow(root, file, info, []byte(original), []byte("unreviewed"), "graph.json", []byte(graph))
		if err == nil || !strings.Contains(err.Error(), reason) || read(t, file) != original {
			t.Fatalf("expected %q with original source intact, got %v", reason, err)
		}
	}
	write(t, "graph.json", `{"draft":[]}`)
	check("graph changed")
	write(t, "graph.json", graph)
	if err := os.Rename(file, file+".old"); err != nil {
		t.Fatal(err)
	}
	write(t, file, original)
	check("source changed")
}
