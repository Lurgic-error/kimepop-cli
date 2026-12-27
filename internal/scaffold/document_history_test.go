package scaffold

import (
	"os"
	"strings"
	"testing"
)

func TestDocumentRevisionCommands(t *testing.T) {
	for _, driver := range []string{"mysql", "mongodb"} {
		t.Run(driver, func(t *testing.T) {
			t.Chdir(t.TempDir())
			run(t, true, "new", "catalog", "--db", driver)
			t.Chdir("catalog")
			run(t, true, "m", "product", "-f", "name:string!")
			migrate := func(ok bool, args ...string) string {
				t.Helper()
				return run(t, ok, append([]string{"migrate"}, args...)...)
			}
			if out := migrate(true, "diff"); !strings.Contains(out, "add product.name") {
				t.Fatal(out)
			}
			migrate(true, "create", "baseline", "--dry-run")
			if _, err := os.Stat("migrations"); !os.IsNotExist(err) {
				t.Fatal("preview wrote migration files")
			}
			migrate(false, "create", "../escape")
			migrate(true, "create", "baseline")
			migrate(false, "create", "empty")
			migrate(false, "status")
			migrate(false, "verify")
			migrate(false, "apply")
			file := "internal/modules/product/product.spec.json"
			write(t, file, `{"name":"product","fields":{"name":"string!","sku":"string"}}`)
			if out := migrate(true, "diff"); strings.TrimSpace(out) != "add product.sku" {
				t.Fatal(out)
			}
			migrate(true, "create", "add-sku")
			if out := migrate(true, "plan"); !strings.Contains(out, "000002-add-sku.json") {
				t.Fatal(out)
			}
			if out := migrate(true, "rollback-plan"); !strings.Contains(out, "product.sku") {
				t.Fatal(out)
			}
			migrate(true, "rollback", "--dry-run")
			write(t, file, `{"name":"product","fields":{"name":"string!"}}`)
			migrate(false, "create", "drop-sku")
			write(t, file, `{"name":"product","fields":{"name":"string!","sku":"integer"}}`)
			migrate(false, "create", "type-change")
			write(t, file, `{"name":"product","fields":{"name":"string!","sku":"string!"}}`)
			migrate(true, "create", "require-sku")
			migrate(false, "rollback", "--dry-run")
			write(t, "migrations/000002-add-sku.json", read(t, "migrations/000002-add-sku.json")+" ")
			migrate(false, "diff")
		})
	}
}

func TestDocumentRevisionEntrypointUpgrade(t *testing.T) {
	t.Chdir(t.TempDir())
	run(t, true, "new", "service", "--db", "mysql")
	t.Chdir("service")
	current := read(t, "main.go")
	prior := strings.Replace(current, "\tif err == nil {\n\t\terr = adapters.CheckSchema(startup, db, modules.All)\n\t}\n", "", 1)
	if prior == current {
		t.Fatal("missing entry guard")
	}
	write(t, "main.go", prior)
	run(t, true, "upgrade", "--allow-dirty")
	if read(t, "main.go") != current {
		t.Fatal("stale schema guard")
	}
	custom := prior + "\n// local bootstrap\n"
	write(t, "main.go", custom)
	run(t, true, "upgrade", "--allow-dirty")
	if read(t, "main.go") != custom {
		t.Fatal("replaced an authored entry point")
	}
}

// The old standard starter rejected seeding even on engines that now support
// IAM. Its missing schema check must be restored without touching user code.
func TestDocumentUpgradeLegacyIdentityAndSchema(t *testing.T) {
	for _, engine := range []string{"mysql", "mongodb"} {
		t.Run(engine, func(t *testing.T) {
			t.Chdir(t.TempDir())
			run(t, true, "new", "stock", "--db", engine)
			t.Chdir("stock")
			current := read(t, "main.go")
			previous := strings.Replace(current, "if modules.Enterprise || env(", "if modules.Enterprise || seed || env(", 1)
			legacy := strings.Replace(previous, "\tif err == nil {\n\t\terr = adapters.CheckSchema(startup, db, modules.All)\n\t}\n", "", 1)
			if current == previous || legacy == previous {
				t.Fatal("unrecognized generated fixture")
			}
			write(t, "main.go", legacy)
			run(t, true, "upgrade", "--allow-dirty", "--dry-run")
			if read(t, "main.go") != legacy {
				t.Error("preview altered the entry point")
			}
			run(t, true, "upgrade", "--allow-dirty")
			if read(t, "main.go") != current {
				t.Fatal("legacy service is still missing the schema or seed guard")
			}
			authored := legacy + "\n// local bootstrap\n"
			write(t, "main.go", authored)
			run(t, true, "upgrade", "--allow-dirty")
			if read(t, "main.go") != authored {
				t.Fatal("replaced authored startup")
			}
		})
	}
}
