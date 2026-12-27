package scaffold

import (
	"encoding/json"
	"os"
	"os/exec"
	"slices"
	"strings"
	"testing"
)

func TestDocumentMigrationJSON(t *testing.T) {
	for _, engine := range []string{"mysql", "mongodb", "sqlserver", "oracle"} {
		t.Run(engine, func(t *testing.T) {
			t.Chdir(t.TempDir())
			t.Setenv("DATABASE_URL", "")
			t.Setenv("DB_DRIVER", "")
			run(t, true, "new", "billing", "--db", engine)
			t.Chdir("billing")
			run(t, true, "m", "invoice", "-f", "amount:integer!")
			// Reject inappropriate output options before creating a file or
			// attempting to access the database.
			for _, args := range [][]string{
				{"create", "unreviewed", "--json"}, {"apply", "--json"},
				{"rollback", "--json"}, {"plan", "--json"}, {"diff", "--json=false"},
			} {
				t.Run(strings.Join(args, "-"), func(t *testing.T) {
					if err := refused(t, append([]string{"migrate"}, args...)...); !strings.Contains(err, "use --json only with migrate diff") {
						t.Errorf("wrong diagnostic for %v: %s", args, err)
					}
				})
			}
			if _, err := os.Stat("migrations"); !os.IsNotExist(err) {
				t.Error("a rejected command wrote a revision")
			}
			check := func(baseline string) {
				t.Helper()
				var report struct {
					Service, Driver, Baseline string
					SourceOnly                bool
					Operations                []struct{ SQL, Module string }
				}
				if err := json.Unmarshal([]byte(run(t, true, "migrate", "diff", "--json")), &report); err != nil {
					t.Fatal(err)
				}
				if report.Service != "billing" || report.Driver != engine || !report.SourceOnly || report.Baseline != baseline || report.Operations == nil {
					t.Fatalf("invalid source comparison: %+v", report)
				}
				var actual []string
				for _, op := range report.Operations {
					if op.Module != "invoice" {
						t.Errorf("missing module attribution for %q", op.SQL)
					}
					actual = append(actual, op.SQL)
				}
				plain := strings.TrimSpace(run(t, true, "migrate", "diff"))
				if baseline == "" && (!slices.Contains(actual, "add module:invoice") || !slices.Contains(actual, "add invoice.amount")) ||
					baseline != "" && len(actual) != 0 || strings.Join(actual, "\n") != plain {
					t.Fatalf("unexpected diff for %q: %v, plain %q", baseline, actual, plain)
				}
			}
			check("")
			run(t, true, "migrate", "create", "baseline")
			check("000001-baseline.json")
		})
	}
}

func TestDocumentDatabaseProjects(t *testing.T) {
	for _, engine := range []string{"sqlserver", "oracle", "mongodb", "mysql"} {
		t.Run(engine, func(t *testing.T) {
			t.Chdir(t.TempDir())
			run(t, false, "new", "unsafe", "--enterprise", "--db", engine)
			run(t, false, "init", "unsafe", "--enterprise", "--db", engine)
			run(t, true, "new", "orders", "--db", engine)
			t.Chdir("orders")
			run(t, true, "m", "items", "-f", "name:string!")
			hook := "internal/modules/items/hooks.go"
			authored := read(t, hook) + "\n// Keep my business rule.\n"
			write(t, hook, authored)
			run(t, true, "generate", "items")
			run(t, true, "upgrade", "--allow-dirty")
			run(t, true, "doctor")
			if read(t, hook) != authored {
				t.Fatal("authored hook changed")
			}
			if _, err := os.Stat("compose.yaml"); !os.IsNotExist(err) {
				t.Fatal("unexpected PostgreSQL compose")
			}
			if !strings.Contains(read(t, "README.md"), engine) {
				t.Fatal("missing setup instructions")
			}
			t.Setenv("DATABASE_URL", "")
			run(t, false, "migrate", "apply")
			run(t, false, "migrate", "backup", "--dry-run")
			if !strings.Contains(run(t, true, "migrate", "plan"), "kp_documents") {
				t.Fatal("missing schema")
			}
			run(t, true, "migrate", "apply", "--dry-run")
			run(t, true, "migrate", "verify", "--dry-run")
			cmd := exec.Command("go", "test", "-mod=readonly", "./...")
			if b, e := cmd.CombinedOutput(); e != nil {
				t.Fatalf("generated tests: %v %s", e, b)
			}
			t.Chdir(t.TempDir())
			run(t, true, "init", "orders", "--database", engine)
			run(t, true, "doctor")
		})
	}
}
