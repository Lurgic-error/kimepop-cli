package scaffold

import (
	"os"
	"strings"
	"testing"
)

func TestDocumentIdentityProjects(t *testing.T) {
	for _, engine := range []string{"mysql", "mongodb", "oracle", "sqlserver"} {
		t.Run(engine, func(t *testing.T) {
			t.Chdir(t.TempDir())
			run(t, true, "new", "billing", "--db", engine)
			t.Chdir("billing")
			allowed := engine == "mysql" || engine == "mongodb"
			run(t, allowed, "add-iam")
			if !allowed {
				return
			}
			run(t, true, "doctor")
			entry := read(t, "main.go")
			if strings.Contains(entry, "modules.Enterprise || seed ||") || !strings.Contains(entry, "SeedIAM(") {
				t.Fatal("seed unavailable")
			}
			old := strings.Replace(entry, "modules.Enterprise || env(", "modules.Enterprise || seed || env(", 1)
			if old == entry {
				t.Fatal("legacy fixture no longer matches")
			}
			write(t, "main.go", old)
			run(t, true, "upgrade", "--allow-dirty")
			if read(t, "main.go") != entry {
				t.Fatal("unchanged starter was not upgraded safely")
			}
			custom := old + "\n// operator-owned startup\n"
			write(t, "main.go", custom)
			run(t, true, "upgrade", "--allow-dirty")
			if read(t, "main.go") != custom {
				t.Fatal("customized startup was replaced")
			}
		})
	}
}

func TestDocumentIdentityOutdatedStartup(t *testing.T) {
	t.Chdir(t.TempDir())
	run(t, true, "new", "billing", "--db", "mysql")
	t.Chdir("billing")
	entry := read(t, "main.go")
	old := strings.Replace(entry, "modules.Enterprise || env(", "modules.Enterprise || seed || env(", 1)
	write(t, "main.go", old+"\n// custom startup\n")
	run(t, false, "add-iam")
	write(t, "main.go", entry)
	if err := os.Remove("internal/documentdb/budgets.go"); err != nil {
		t.Fatal(err)
	}
	run(t, false, "add-iam")
	run(t, true, "upgrade", "--allow-dirty")
	run(t, true, "add-iam")
}
