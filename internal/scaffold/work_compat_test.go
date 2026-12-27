package scaffold

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func TestWorkRuntimeCompatibility(t *testing.T) {
	s := &schema.DeadlineSchedule{First: "2026-01-01T00:00:00Z", Version: 1, Minutes: 15, Attempts: 2}
	m := schema.Module{Spec: schema.Spec{Schedule: s}, Key: "draft"}
	p := project{root: t.TempDir(), modules: map[string]schema.Module{"draft": m}}
	// Dedicated storage and the queue notification field are required even
	// for interval workers. Do not install the optional calendar extensions.
	for _, name := range []string{"internal/store/deadline_storage.go", "internal/jobs/jobs.go"} {
		if _, err := p.render("generate", "", false, false); err == nil || !strings.Contains(err.Error(), name) || !strings.Contains(err.Error(), "upgrade") {
			t.Fatalf("missing upgrade guard for %s: %v", name, err)
		}
		target := filepath.Join(p.root, name)
		if err := os.MkdirAll(filepath.Dir(target), 0700); err != nil {
			t.Fatal(err)
		}
		write(t, target, string(asset(name)))
	}
	files, err := p.render("generate", "", false, false)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(files["internal/modules/contracts_gen_test.go"].data), "m.RecordScope") {
		t.Error("unrelated tests require the assignment runtime")
	}
	if strings.Contains(string(files["cmd/deadlines/main_gen.go"].data), "spec.Zone") {
		t.Error("interval worker now requires a new framework")
	}
	s.Backoff = 1
	if _, err := p.render("generate", "", false, false); err == nil || !strings.Contains(err.Error(), "upgrade") {
		t.Error("configured retry delay on an unsupported runtime")
	}
	s.Backoff = 0
	m.Release = &schema.FileRelease{Document: &schema.DocumentPolicy{Formats: []string{"pdf"}, MaxKiB: 128, Scan: true}}
	p.modules["draft"] = m
	if _, err := p.render("generate", "", false, false); err == nil || !strings.Contains(err.Error(), "upgrade") {
		t.Error("configured document verification on an unsupported runtime")
	}
}
