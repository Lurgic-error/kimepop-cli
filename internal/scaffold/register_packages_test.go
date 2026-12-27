package scaffold

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
)

func TestRegisterPackages(t *testing.T) {
	registerFixture(t)
	run(t, true, "workspace", "import", ".", "spec")
	run(t, true, "workspace", "spec/workspace.json", "out")
	mustContain(t, read(t, "out/services/helpdesk/.dockerignore"), "!internal/adapters/commands/schema.sql")
	mustContain(t, read(t, "out/web/choices.css"), ".kp-choices")
	mustContain(t, read(t, "out/web/clients/staff.ts"), "T1_list", "max", "number")
	mustContain(t, read(t, "out/web/clients/staff.json"), "/tickets", "T1_list")
	if strings.Contains(read(t, "out/web/clients/staff.json"), "score") {
		t.Fatal("leaked private operation")
	}
	mustContain(t, read(t, "out/deploy/gateway/staff.json"), "helpdesk", "T1_list")
	mustContain(t, read(t, "out/deploy/services/helpdesk/api.json"), "helpdesk-settings", "readOnlyRootFilesystem")
	if _, err := os.Stat("out/deploy/services/score/api.json"); !os.IsNotExist(err) {
		t.Fatal("invented external deployment")
	}
	for _, stage := range []string{"development", "testing", "production", "recovery"} {
		mustContain(t, read(t, "out/deploy/environments/"+stage+"/helpdesk/kustomization.yaml"), "helpdesk")
	}
	// Simulate an existing manifest without client or deployment output.
	raw := read(t, "spec/workspace.json")
	var doc map[string]any
	if err := json.Unmarshal([]byte(raw), &doc); err != nil {
		t.Fatal(err)
	}
	delete(doc, "registerPackages")
	write(t, "spec/workspace.json", string(pretty(doc)))
	run(t, true, "workspace", "spec/workspace.json", "previous")
	if _, err := os.Stat("previous/web"); !os.IsNotExist(err) {
		t.Fatal("legacy opt-in")
	}
	write(t, "previous/custom.ts", "export const local = true\n")
	write(t, "spec/workspace.json", raw)
	preview := run(t, true, "workspace", "sync", "spec/workspace.json", "previous", "--dry-run")
	_, digest, ok := strings.Cut(preview, "--approve ")
	if !ok {
		t.Fatal("missing sync digest")
	}
	run(t, true, "workspace", "sync", "spec/workspace.json", "previous", "--approve", strings.Fields(digest)[0])
	mustContain(t, read(t, "previous/custom.ts"), "local = true")
	if read(t, "previous/web/clients/staff.json") != read(t, "out/web/clients/staff.json") {
		t.Fatal("upgrade drift")
	}
	write(t, "spec/workspace.json", strings.Replace(raw, `"Authentication": "staff"`, `"Authentication": "anonymous"`, 1))
	run(t, false, "workspace", "spec/workspace.json", "tampered", "--dry-run")
}

func TestRegisterBuildInputs(t *testing.T) {
	mustContain(t, string(asset(projectAssets+"delivery/ignore")), "!internal/adapters/commands/schema.sql", "!internal/core/portal/index.html")
}
