package scaffold

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

// Measure the real CLI with Go's counters. No test hooks or counters ship
// in the generated service or in the normal executable.
func TestBoundedCompilation(t *testing.T) {
	dir := t.TempDir()
	binary := filepath.Join(dir, "generator")
	build := exec.Command("go", "build", "-cover", "-covermode=atomic", "-coverpkg="+source+"/internal/scaffold,"+source+"/cmd/kimepop-go", "-o", binary, "../../cmd/kimepop-go")
	if out, err := build.CombinedOutput(); err != nil {
		t.Fatalf("build: %v %s", err, out)
	}
	spec := read(t, "spec.go")
	before, _, ok := strings.Cut(spec, "func compile(")
	if !ok {
		t.Fatal("compiler entry missing")
	}
	marker := fmt.Sprintf("/internal/scaffold/spec.go:%d.", strings.Count(before, "\n")+1)
	startProject(t)
	const count = 15
	for i := range count {
		name := fmt.Sprintf("item%d", i)
		path := filepath.Join("internal", "modules", name)
		if err := os.MkdirAll(path, 0755); err != nil {
			t.Fatal(err)
		}
		write(t, filepath.Join(path, name+".spec.json"), fmt.Sprintf(`{"name":%q,"fields":{"title":{"type":"string"}}}`, name))
	}
	for _, cmd := range []string{"generate", "doctor"} {
		coverage := t.TempDir()
		runCLI := exec.Command(binary, cmd)
		runCLI.Env = append(os.Environ(), "GOCOVERDIR="+coverage)
		if out, err := runCLI.CombinedOutput(); err != nil {
			t.Fatalf("%s: %v %s", cmd, err, out)
		}
		profile := filepath.Join(dir, cmd+".txt")
		if out, err := exec.Command("go", "tool", "covdata", "textfmt", "-i="+coverage, "-o="+profile).CombinedOutput(); err != nil {
			t.Fatalf("coverage: %v %s", err, out)
		}
		found := false
		for line := range strings.SplitSeq(read(t, profile), "\n") {
			if strings.Contains(line, marker) {
				fields := strings.Fields(line)
				calls, err := strconv.Atoi(fields[len(fields)-1])
				if err != nil || calls != count {
					t.Fatalf("%s compiled %d specs, want %d", cmd, calls, count)
				}
				found = true
				break
			}
		}
		if !found {
			t.Fatal("missing compiler counter", marker)
		}
	}
}

func TestUpgradePreviewPlan(t *testing.T) {
	old := strings.ReplaceAll(read(t, "testdata/legacy_v4.txt"), source, "kimepop.local/inventory")
	startProject(t)
	run(t, true, "m", "invoice")
	write(t, "main.go", old)
	const path = "internal/modules/invoice/module_gen.go"
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	snapshot := read(t, stateFile)
	plan := run(t, true, "upgrade", "--dry-run")
	mustContain(t, plan, "would update main.go", "would create "+path)
	if _, err := os.Stat(path); !os.IsNotExist(err) || read(t, "main.go") != old || read(t, stateFile) != snapshot {
		t.Fatal("preview wrote files")
	}
	if plan != run(t, true, "upgrade", "--dry-run") {
		t.Fatal("unstable preview")
	}
	run(t, true, "upgrade", "--allow-dirty")
	run(t, true, "doctor")
	if run(t, true, "upgrade", "--dry-run") != "" {
		t.Fatal("upgrade did not converge")
	}
}

func TestUpgradeRoleReview(t *testing.T) {
	startProject(t)
	run(t, true, "add-iam")
	for _, mod := range []string{"project", "milestone"} {
		run(t, true, "m", mod, "--statuses", "draft,active")
	}
	seed := `[{"name":"administrator","permissions":["*"]},{"name":"editor","permissions":["project:update","milestone:update","milestone:changeStatus"]},{"name":"manager","permissions":["project:*"]}]`
	write(t, seedPath, seed)
	for _, mode := range []string{"--dry-run", "--allow-dirty"} {
		out := run(t, true, "upgrade", mode)
		mustContain(t, out, `roles/seed/roles.json: role "editor" grants project:update but not project:changeStatus`)
		if strings.Count(out, " grants ") != 1 || read(t, seedPath) != seed {
			t.Error("unexpected role warning or privilege change")
		}
	}
}
