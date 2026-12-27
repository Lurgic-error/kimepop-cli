package scaffold

import (
	"bytes"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestAutomationCLI(t *testing.T) {
	dir := t.TempDir()
	cli := filepath.Join(dir, "kimepop-go")
	if out, err := exec.Command("go", "build", "-o", cli, "../../cmd/kimepop-go").CombinedOutput(); err != nil {
		t.Fatal(err, string(out))
	}
	t.Chdir(dir)
	runCLI := func(code int, input string, args ...string) string {
		t.Helper()
		c := exec.Command(cli, args...)
		c.Stdin = strings.NewReader(input)
		var stdout, stderr bytes.Buffer
		c.Stdout = &stdout
		c.Stderr = &stderr
		err := c.Run()
		if c.ProcessState.ExitCode() != code {
			t.Fatalf("%v: %v %s", args, err, stderr.String())
		}
		return stdout.String()
	}
	runCLI(1, "", "unknown")
	runCLI(1, "partial\n", "new", "--interactive")
	if _, err := os.Stat("partial"); !os.IsNotExist(err) {
		t.Fatal("incomplete responses wrote a project")
	}
	runCLI(0, "orders\nsqlite\ny\n", "new", "--interactive")
	t.Chdir("orders")
	mustContain(t, read(t, "kimepop.json"), "sqlite", `"enterprise": true`)
	runCLI(0, "ticket\ntitle:string!\ndraft,active\n", "m", "--interactive")
	mustContain(t, read(t, "internal/modules/ticket/ticket.spec.json"), "title", "draft", "active")
	t.Setenv("GOPROXY", "http://127.0.0.1:1")
	runCLI(0, "", "--offline", "g")
	runCLI(0, "", "--offline", "build")
	runCLI(1, "", "--offline", "migrate", "apply")
	runCLI(1, "", "--offline", "serve")
	runCLI(1, "", "--offline", "--offline", "g")
	runCLI(1, "", "m", "bad", "--interactive")
}

func TestWorkflowCLI(t *testing.T) {
	startProject(t)
	run(t, true, "m", "ticket", "--statuses", "draft,review,approved")
	file := "internal/modules/ticket/ticket.spec.json"
	original := read(t, file)
	write(t, "edges.json", `{"draft":["review"],"review":["approved"]}`)
	run(t, true, "workflow", "set", "ticket", "edges.json", "--dry-run")
	if read(t, file) != original {
		t.Fatal("preview wrote spec")
	}
	run(t, true, "workflow", "set", "ticket", "edges.json")
	run(t, true, "g")
	mustContain(t, run(t, true, "workflow", "show", "ticket"), `"draft":["review"]`, `"approved":[]`)
	run(t, true, "workflow", "check", "ticket", "draft", "review")
	run(t, false, "workflow", "check", "ticket", "draft", "approved")
	run(t, false, "workflow", "check", "ticket", "invalid", "invalid")
	before := read(t, file)
	for _, invalid := range []string{`{"draft":["unknown"]}`, `{}`, `{"draft":null}`, `{"draft":[],"draft":["review"]}`, `{"draft":["review","review"]}`} {
		write(t, "edges.json", invalid)
		run(t, false, "workflow", "set", "ticket", "edges.json")
		if read(t, file) != before {
			t.Fatal("invalid edit published")
		}
	}
	run(t, false, "workflow", "show", "missing")
}

func TestConventionsAndUpgradeReport(t *testing.T) {
	startProject(t)
	write(t, "kimepop.json", `{"name":"inventory","database":"sqlite","conventions":{"domain":"sales","statuses":["draft","ready"],"files":true}}`)
	run(t, true, "m", "item")
	mustContain(t, read(t, "internal/modules/item/item.spec.json"), "sales", "ready", `"files": true`)
	run(t, true, "m", "shipment", "--domain", "logistics", "--statuses", "open,closed", "--files=false")
	s := read(t, "internal/modules/shipment/shipment.spec.json")
	mustContain(t, s, "logistics", "closed")
	if strings.Contains(s, "ready") || strings.Contains(s, `"files": true`) {
		t.Fatal("ignored explicit overrides")
	}
	write(t, "main.go", read(t, "main.go")+"\n// locally wired\n")
	before := read(t, stateFile)
	report := run(t, true, "upgrade", "--report")
	if !json.Valid([]byte(report)) {
		t.Fatal(report)
	}
	mustContain(t, report, "main.go", "authored", "target", version, "changes")
	if before != read(t, stateFile) {
		t.Fatal("report wrote state")
	}
	run(t, false, "upgrade", "--report", "--allow-dirty")
}

func TestIAMResetScope(t *testing.T) {
	startProject(t)
	run(t, true, "add-iam")
	run(t, true, "m", "item")
	file := "internal/modules/users/user.spec.json"
	other := "internal/modules/item/item.spec.json"
	before, original := read(t, file), read(t, other)
	write(t, file, `{"name":"bad","name":"user"}`)
	run(t, false, "g")
	mustContain(t, refused(t, "add-iam"), "--force")
	write(t, other, "{")
	run(t, false, "add-iam", "--force")
	if read(t, file) == before {
		t.Fatal("partial reset")
	}
	write(t, other, original)
	run(t, true, "add-iam", "--force")
	if read(t, file) != before {
		t.Fatal("preset was not restored")
	}
	if err := os.Rename(file, strings.TrimSuffix(file, ".json")+".yaml"); err != nil {
		t.Fatal(err)
	}
	run(t, false, "add-iam", "--force")
	if _, err := os.Stat(file); !os.IsNotExist(err) {
		t.Fatal("created conflicting sources")
	}
}
