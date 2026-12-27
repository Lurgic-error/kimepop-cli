package scaffold

import (
	"os"
	"os/exec"
	"strings"
	"testing"
)

func TestNodeDoctorDrift(t *testing.T) {
	startProject(t)
	run(t, true, "m", "client", "-f", "name:string!")
	run(t, true, "add-sub-module", "client", "sale", "-f", "amount:number!")
	run(t, true, "add-iam")
	run(t, true, "doctor")
	for _, path := range []string{
		"internal/modules/client/sale/fixtures_gen_test.go",
		"internal/modules/client/sale/module_gen.go", "internal/modules/client/sale/module_gen_test.go", "internal/domain/client/entity_gen.go", "internal/application/client/ports_gen.go", "internal/modules/registry_gen.go", "internal/modules/roles/permissions.json", "internal/modules/openapi.json", "internal/core/auth_http.go", "internal/application/events.go", "internal/application/references.go", "internal/application/write.go", "internal/store/sql.go", "docs/API.md", "docs/_generated/KIMEPOP.md",
	} {
		t.Run(path, func(t *testing.T) {
			original := read(t, path)
			write(t, path, original+"\n// local edit\n")
			defer write(t, path, original)
			out := run(t, true, "doctor", "--no-exit-code")
			if !strings.Contains(out, "FAIL") || !strings.Contains(out, path) {
				t.Errorf("missed drift %s", path)
			}
			if read(t, path) == original {
				t.Error("doctor made changes")
			}
		})
	}
	for _, invalid := range []string{`{}`, `null`, `[null]`, `[{"name":"role","permissions":"*"}]`, `[{"name":"role","permissions":["missing:grant"]}]`} {
		t.Run(invalid, func(t *testing.T) {
			original := read(t, seedPath)
			defer write(t, seedPath, original)
			write(t, seedPath, invalid)
			if out := run(t, true, "doctor", "--no-exit-code"); !strings.Contains(out, "FAIL") || !strings.Contains(out, "roles.json") {
				t.Errorf("bad seed diagnostics: %s", out)
			}
		})
	}
	for _, valid := range []string{`[{"name":"role","permissions":["*"]}]`, `[{"name":"role","permissions":["client:read","sale:create"]}]`} {
		write(t, seedPath, valid)
		run(t, true, "doctor")
	}
	if out := run(t, true, "doctor", "--no-exit-code", "--strict"); !strings.Contains(out, "--strict") {
		t.Error("strict failure needs a reason")
	}
	if out := run(t, true, "doctor"); strings.Contains(out, "--strict") {
		t.Error("unexpected strict warning")
	}
}

func TestNodeOperationCollision(t *testing.T) {
	startProject(t)
	for _, key := range []string{"invoice", "client"} {
		run(t, true, "m", key)
		write(t, "internal/modules/"+key+"/"+key+".spec.json", `{"name":"`+key+`","fields":{},"customActions":{"fetch":{"target":"query","name":"getSummary"}}}`)
	}
	if err := Run([]string{"generate"}, &strings.Builder{}); err == nil || !strings.Contains(err.Error(), "getSummary") {
		t.Errorf("ambiguous operation ID: %v", err)
	}
}
func TestNodeUpgradeNestedGit(t *testing.T) {
	t.Chdir(t.TempDir())
	git := func(args ...string) {
		t.Helper()
		cmd := exec.Command("git", args...)
		cmd.Env = append(os.Environ(), "GIT_CONFIG_GLOBAL=/dev/null", "GIT_CONFIG_SYSTEM=/dev/null")
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("%v %s", err, out)
		}
	}
	git("init", "-q")
	run(t, true, "new", "inventory")
	write(t, ".gitignore", "/inventory/\n")
	t.Chdir("inventory")
	mustContain(t, refused(t, "upgrade"), "Git", "--allow-dirty")
	run(t, true, "upgrade", "--dry-run")
	t.Chdir("..")
	write(t, ".gitignore", "")
	git("add", "inventory")
	git("-c", "user.name=Test", "-c", "user.email=test@example.org", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "commit", "-qm", "synthetic fixture")
	write(t, "other.txt", "unrelated")
	t.Chdir("inventory")
	if err := Run([]string{"upgrade"}, &strings.Builder{}); err != nil {
		t.Error("unrelated sibling blocked upgrade", err)
	}
	git("config", "status.showUntrackedFiles", "no")
	write(t, "local.go", "package main")
	run(t, false, "upgrade")
	run(t, true, "upgrade", "--dry-run")
	run(t, true, "upgrade", "--allow-dirty")
	if out := run(t, true, "upgrade", "--allow-dirty"); strings.Contains(out, "update ") {
		t.Errorf("second upgrade changed files: %s", out)
	}
}
func TestNodeRefreshProject(t *testing.T) {
	startProject(t)
	run(t, true, "m", "client")
	original := read(t, "kimepop.json")
	custom := strings.Replace(original, "{", `{"actor":{"region":"string"},`, 1)
	write(t, "kimepop.json", custom)
	write(t, "internal/core/http.go", "package core")
	t.Chdir("..")
	if err := Run([]string{"new", "inventory", "--force"}, &strings.Builder{}); err != nil {
		t.Fatal(err)
	}
	t.Chdir("inventory")
	if read(t, "kimepop.json") != custom || !strings.Contains(read(t, "internal/modules/registry_gen.go"), "region") {
		t.Fatal("project refresh lost actor config")
	}
	run(t, true, "doctor")
}

func TestDoctorProjectDiagnostics(t *testing.T) {
	startProject(t)
	run(t, true, "m", "asset")
	run(t, true, "add-sub-module", "asset", "disposal")
	run(t, true, "add-iam")
	mustContain(t, run(t, true, "doctor"), "Module: asset\n", "Module: asset/disposal\n", "permissions defined", "PASS project")
	failure := func(want string) {
		t.Helper()
		out := run(t, true, "doctor", "--no-exit-code")
		mustContain(t, out, "FAIL", want, "Module: asset\n", "Module: asset/disposal\n")
		if strings.Contains(out, "PASS project") {
			t.Error("reported success after failed check")
		}
	}
	seed := read(t, seedPath)
	for value, msg := range map[string]string{
		`{}`:     "roles.json must be a JSON array",
		`[null]`: "contains a role entry that is not an object",
		`[{"name":"operator","permissions":"asset:read"}]`: `non-array "permissions" field`,
		`[{"name":"operator","permissions":null}]`:         `non-array "permissions" field`,
	} {
		write(t, seedPath, value)
		failure(msg)
	}
	write(t, seedPath, seed)
	for _, contents := range []string{"# .env\n", ".env.example\n", ".env\n!.env\n"} {
		write(t, ".gitignore", contents)
		failure(".gitignore does not exclude .env")
	}
	write(t, ".gitignore", "/.env\n")
	run(t, true, "doctor")
	if err := os.Remove(".gitignore"); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(".gitignore", 0755); err != nil {
		t.Fatal(err)
	}
	failure(".env is not committed")
}
