package scaffold

import (
	"os"
	"strings"
	"testing"
)

func TestWorkspaceRegistry(t *testing.T) {
	t.Chdir(t.TempDir())
	const manifest = `{"services":[{"name":"rates","contractVersion":"v1.2.0","openapi":"rates.json"},{"name":"billing","requires":{"rates":"v1.2.0"},"modules":{"order":{"name":"order","fields":{"amount":"number!"}}}}]}`
	write(t, "rates.json", apiFixture)
	write(t, "services.json", manifest)
	run(t, true, "workspace", "services.json", "tree")
	mustContain(t, read(t, "tree/dependencies.dot"), `"billing" -> "rates"`, `label="v1.2.0"`)
	mustContain(t, read(t, "tree/registry.json"), "rates", "v1.2.0", contentHash([]byte(apiFixture)), "openapi.json")
	mustContain(t, read(t, "tree/permissions.json"), "rates:read", "order", "billing", "price")
	mustContain(t, read(t, "tree/release.json"), "go.work", "services/rates/service.json", "services/billing/main.go", version)
	for _, bad := range []string{
		strings.Replace(manifest, "v1.2.0", "v1.3.0", 1),
		strings.Replace(manifest, "v1.2.0", "latest", 1),
		strings.Replace(manifest, `"contractVersion"`, `"requires":{"billing":"v1.0.0"},"contractVersion"`, 1),
		strings.Replace(strings.Replace(manifest, `"billing"`, `"billing","contractVersion":"v1.0.0"`, 1), `"contractVersion"`, `"requires":{"billing":"v1.0.0"},"contractVersion"`, 1),
		strings.Replace(manifest, `"rates":"`, `"unknown":"`, 1),
	} {
		write(t, "services.json", bad)
		run(t, false, "workspace", "services.json", "bad", "--dry-run")
	}
}

func TestGraphDOT(t *testing.T) {
	startProject(t)
	run(t, true, "m", "team")
	run(t, true, "m", "player", "--fields", "team:ref(team)!")
	mustContain(t, run(t, true, "graph", "--dot"), "digraph", `"player" -> "team"`, `label="team"`)
	mustContain(t, run(t, true, "graph"), `"from":"player"`)
}

func TestWorkspaceSync(t *testing.T) {
	t.Chdir(t.TempDir())
	const original = `{"services":[{"name":"rates","contractVersion":"v1.0.0","openapi":"rates.json"},{"name":"old","runtime":"external"}]}`
	write(t, "services.json", original)
	write(t, "rates.json", apiFixture)
	run(t, true, "workspace", "services.json", "tree")
	const handler = "tree/services/rates/contract_handlers.go"
	authored := read(t, handler) + "\n// local implementation\n"
	write(t, handler, authored)
	write(t, "tree/design.txt", "notes")
	before := read(t, "tree/release.json")
	next := strings.Replace(original, `"old"`, `"newsvc"},{"name":"old"`, 1)
	write(t, "services.json", next)
	mustContain(t, run(t, true, "workspace", "sync", "services.json", "tree", "--dry-run"), "add service newsvc")
	if before != read(t, "tree/release.json") {
		t.Fatal("preview changed project")
	}
	run(t, true, "workspace", "sync", "services.json", "tree")
	mustContain(t, read(t, "tree/go.work"), "newsvc")
	if read(t, handler) != authored || read(t, "tree/design.txt") != "notes" {
		t.Fatal("lost local work")
	}
	run(t, true, "workspace", "build", "tree")
	run(t, true, "workspace", "verify", "tree")
	changed := strings.Replace(apiFixture, "rates:read", "rates:inspect", 1)
	write(t, "rates.json", changed)
	run(t, false, "workspace", "sync", "services.json", "tree")
	write(t, "services.json", strings.Replace(original, "v1.0.0", "v2.0.0", 1))
	run(t, false, "workspace", "sync", "services.json", "tree")
	preview := run(t, true, "workspace", "sync", "services.json", "tree", "--dry-run")
	mustContain(t, preview, "remove service newsvc", "contract change rates", "--approve ")
	_, digest, _ := strings.Cut(preview, "--approve ")
	digest = strings.Fields(digest)[0]
	write(t, "tree/design.txt", "revision")
	run(t, false, "workspace", "sync", "services.json", "tree", "--approve", digest)
	write(t, "tree/design.txt", "notes")
	run(t, true, "workspace", "sync", "services.json", "tree", "--approve", digest)
	if read(t, handler) != authored || strings.Contains(read(t, "tree/go.work"), "newsvc") {
		t.Fatal("bad merge")
	}
	mustContain(t, read(t, "tree/permissions.json"), "rates:inspect")
	write(t, "tree/services/rates/contract_gen.go", "// unexpected generated edit")
	previous := read(t, "tree/release.json")
	run(t, false, "workspace", "sync", "services.json", "tree")
	if previous != read(t, "tree/release.json") || read(t, handler) != authored {
		t.Fatal("failed sync was published")
	}
}

func TestWorkspaceSafeSync(t *testing.T) {
	t.Chdir(t.TempDir())
	write(t, "services.json", `{"services":[{"name":"foo","runtime":"external"}]}`)
	run(t, true, "workspace", "services.json", "tree")
	write(t, "tree/secret.txt", "synthetic")
	if err := os.Chmod("tree/secret.txt", 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir("tree/empty", 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("../services.json", "tree/link"); err != nil {
		t.Fatal(err)
	}
	run(t, false, "workspace", "sync", "services.json", "tree")
	if err := os.Remove("tree/link"); err != nil {
		t.Fatal(err)
	}
	run(t, true, "workspace", "sync", "services.json", "tree")
	if info, err := os.Stat("tree/secret.txt"); err != nil || info.Mode().Perm() != 0600 {
		t.Error("file permissions changed")
	}
	if info, err := os.Stat("tree/empty"); err != nil || !info.IsDir() {
		t.Error("empty directory lost")
	}
	if err := os.Mkdir("build", 0700); err != nil {
		t.Fatal(err)
	}
	run(t, false, "workspace", "build", "tree", "--dry-run")
}

func TestWorkspaceRelocation(t *testing.T) {
	t.Chdir(t.TempDir())
	const module = `"modules":{"asset":{"name":"asset","fields":{"label":"string!"}}}`
	write(t, "manifest.json", `{"services":[{"name":"alpha","databaseName":"assetstore",`+module+`},{"name":"beta"}]}`)
	run(t, true, "workspace", "manifest.json", "tree")
	hooks := "tree/services/alpha/internal/modules/asset/hooks.go"
	handler := "tree/services/alpha/contract_handlers.go"
	write(t, handler, read(t, handler)+"\n// keep handler\n")
	write(t, hooks, read(t, hooks)+"\n// keep rule\n")
	apply := func(flag, value, description string) {
		args := []string{"workspace", "sync", "manifest.json", "tree", flag, value}
		preview := run(t, true, append(args, "--dry-run")...)
		mustContain(t, preview, description)
		_, digest, _ := strings.Cut(preview, "--approve ")
		run(t, false, args...)
		run(t, true, append(args, "--approve", strings.Fields(digest)[0])...)
	}
	write(t, "manifest.json", `{"services":[{"name":"catalog","databaseName":"assetstore",`+module+`},{"name":"beta"}]}`)
	run(t, false, "workspace", "sync", "manifest.json", "tree", "--rename", "alpha=beta", "--dry-run")
	apply("--rename", "alpha=catalog", "rename service alpha to catalog")
	mustContain(t, read(t, "tree/services/catalog/contract_handlers.go"), "keep handler", "kimepop.local/catalog")
	write(t, "manifest.json", `{"services":[{"name":"catalog","databaseName":"assetstore"},{"name":"beta",`+module+`}]}`)
	run(t, false, "workspace", "sync", "manifest.json", "tree", "--move", "catalog/asset=../out", "--dry-run")
	apply("--move", "catalog/asset=beta", "move module catalog/asset to beta")
	mustContain(t, read(t, "tree/services/beta/internal/modules/asset/hooks.go"), "keep rule")
	run(t, true, "workspace", "build", "tree")
}
