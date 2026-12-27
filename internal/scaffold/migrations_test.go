package scaffold

import (
	"database/sql"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestVersionedMigrationCommands(t *testing.T) {
	t.Chdir(t.TempDir())
	run(t, true, "new", "demo", "--db", "sqlite")
	t.Chdir("demo")
	run(t, true, "m", "product", "-f", "name:string!")
	t.Setenv("DATABASE_URL", filepath.Join(t.TempDir(), "app.db"))
	migrate := func(ok bool, cmd ...string) string {
		t.Helper()
		return run(t, ok, append([]string{"migrate"}, cmd...)...)
	}
	migrate(false, "create", "../bad")
	if out := migrate(true, "diff"); !strings.Contains(out, "product.name") {
		t.Fatal(out)
	}
	migrate(true, "create", "initial", "--dry-run")
	if _, err := os.Stat("migrations"); !os.IsNotExist(err) {
		t.Fatal("preview wrote files")
	}
	migrate(true, "create", "initial")
	migrate(false, "create", "empty")
	if out := migrate(true, "plan"); !strings.Contains(out, "CREATE TABLE IF NOT EXISTS kp_records") {
		t.Fatal(out)
	}
	migrate(true, "apply", "--dry-run")
	if _, err := os.Stat(os.Getenv("DATABASE_URL")); !os.IsNotExist(err) {
		t.Fatal("preview created database")
	}
	migrate(true, "apply")
	migrate(true, "apply")
	migrate(true, "verify")
	migrate(false, "rollback")
	db, err := sql.Open("sqlite", os.Getenv("DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var n int
	count := func(want int) {
		t.Helper()
		if err := db.QueryRow("SELECT count(*) FROM kp_migrations").Scan(&n); err != nil || n != want {
			t.Fatal(n, err)
		}
	}
	count(1)
	const spec = "internal/modules/product/product.spec.json"
	write(t, spec, `{"name":"product","fields":{"name":"string!","code":{"type":"string","index":true}}}`)
	migrate(false, "verify")
	migrate(true, "create", "add-code")
	migrate(false, "verify")
	if out := migrate(true, "status"); !strings.Contains(out, "pending") || !strings.Contains(out, "applied") {
		t.Fatal(out)
	}
	migrate(true, "apply")
	count(2)
	migrate(true, "verify")
	migrate(true, "rollback")
	count(1)
	migrate(true, "apply")
	count(2)
	current := read(t, spec)
	write(t, spec, `{"name":"product","fields":{"name":"string!"}}`)
	migrate(false, "create", "remove-code")
	write(t, spec, current)
	path := "migrations/000002-add-code.json"
	original := read(t, path)
	write(t, path, original+" ")
	migrate(false, "verify")
	migrate(false, "apply")
	write(t, path, original)
	migrate(true, "verify")
	var idx string
	if err := db.QueryRow("SELECT name FROM sqlite_master WHERE type='index' AND sql LIKE '%''code''%'").Scan(&idx); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("DROP INDEX " + idx); err != nil {
		t.Fatal(err)
	}
	migrate(false, "verify")
	migrate(false, "apply")
}
