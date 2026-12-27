package scaffold

import (
	"database/sql"
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"
)

func TestReviewedDatabaseCare(t *testing.T) {
	root := t.TempDir()
	t.Chdir(root)
	file := filepath.Join(root, "care.db")
	t.Setenv("DATABASE_URL", file)
	t.Setenv("DB_DRIVER", "")
	run(t, true, "new", "review", "--db", "sqlite")
	t.Chdir("review")
	run(t, true, "m", "claim", "-f", "name:string")
	run(t, true, "migrate", "create", "initial")
	run(t, true, "migrate", "apply")
	db, err := sql.Open("sqlite", file)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err = db.Exec(`INSERT INTO kp_records(module,id,version,data) VALUES('claim','private-id',1,'{"name":"private-content"}')`); err != nil {
		t.Fatal(err)
	}
	preview := func(operation string) map[string]any {
		t.Helper()
		var result map[string]any
		out := run(t, true, "migrate", operation, "--preview")
		if json.Unmarshal([]byte(out), &result) != nil || result["operation"] != operation || strings.Contains(out, "private-") || strings.Contains(out, file) {
			t.Fatal("unexpected maintenance output")
		}
		return result
	}
	read := preview("inspect")
	if n, ok := read["databaseBytes"].(float64); !ok || n < 1 || read["approval"] != nil || read["plans"] == nil {
		t.Fatal("incomplete inspection")
	}
	plan := preview("maintain")
	code, _ := plan["approval"].(string)
	if len(code) != 64 || plan["count"] != float64(1) {
		t.Fatal("no review code")
	}
	count := func() int {
		t.Helper()
		var n int
		if err := db.QueryRow("SELECT count(*) FROM sqlite_master WHERE name='sqlite_stat1'").Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	if count() != 0 {
		t.Fatal("preview wrote planner statistics")
	}
	for _, args := range [][]string{
		{"maintain", "--approve", strings.Repeat("0", 64)}, {"maintain", "--approve", code, "--preview"}, {"maintain", "--preview=false"},
		{"maintain", "--dry-run", "--approve", code}, {"maintain", "--preview", "--json"}, {"inspect", "--approve", code},
		{"repair", "--preview"}, {"repair", "claim", "--approve", code}, {"backfill", "claim.name", "--approve", code},
	} {
		run(t, false, append([]string{"migrate"}, args...)...)
	}
	if count() != 0 {
		t.Fatal("a failed request changed statistics")
	}
	out := run(t, true, "migrate", "maintain", "--approve", code)
	if !strings.Contains(out, `"committed":true`) || strings.Contains(out, code) || count() != 1 {
		t.Fatal("missing completion")
	}
	run(t, true, "migrate", "verify")
	run(t, true, "migrate", "inspect")
}
