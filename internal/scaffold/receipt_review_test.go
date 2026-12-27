package scaffold

import (
	"database/sql"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
)

func TestReceiptReviewCLI(t *testing.T) {
	root := t.TempDir()
	t.Chdir(root)
	dsn := filepath.Join(root, "reviews.db")
	t.Setenv("DATABASE_URL", dsn)
	t.Setenv("DB_DRIVER", "")
	run(t, true, "new", "register", "--db", "sqlite")
	t.Chdir("register")
	run(t, true, "m", "claim", "-f", "name:string!", "--module-options", `{"idempotencySeconds":300}`)
	run(t, true, "migrate", "create", "initial")
	run(t, true, "migrate", "apply")
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	write := func(text string, args ...any) {
		t.Helper()
		if _, err := db.Exec(text, args...); err != nil {
			t.Fatal(err)
		}
	}
	write("INSERT INTO kp_receipts VALUES(?,?,1,?,?),(?,?,9999999999,?,?)",
		app.Tag("old"), app.Tag("private"), "synthetic-expired", app.Tag("result"),
		app.Tag("recent"), app.Tag("private"), "synthetic-active", app.Tag("result"))
	preview := func() string {
		t.Helper()
		out := run(t, true, "migrate", "prune-receipts", "--preview")
		match := regexp.MustCompile("(?m)^review ([a-f0-9]{64})$").FindStringSubmatch(out)
		if !strings.Contains(out, "active 1 expired 1") || len(match) != 2 ||
			!strings.Contains(out, "prune-receipts --approve "+match[1]) || strings.Contains(out, "synthetic-") ||
			strings.Contains(out, app.Tag("private")) || strings.Contains(out, app.Tag("old")) {
			t.Fatal("review lacked counts, command, or safe scope")
		}
		return match[1]
	}
	first := preview()
	run(t, false, "migrate", "prune-receipts", "--approve", "")
	run(t, false, "migrate", "prune-receipts", "--approve", "bad")
	run(t, false, "migrate", "prune-receipts", "--approve", first, "--preview")
	run(t, false, "migrate", "prune-receipts", "--approve", first, "--dry-run")
	run(t, false, "migrate", "prune-receipts", "--preview=false")
	run(t, false, "migrate", "receipts", "--approve", first)
	run(t, false, "migrate", "apply", "--preview")
	run(t, true, "migrate", "prune-receipts", "--dry-run")
	if first != preview() {
		t.Fatal("preview changed rows")
	}
	write("VACUUM INTO ?", dsn+".copy")
	t.Setenv("DATABASE_URL", dsn+".copy")
	run(t, false, "migrate", "prune-receipts", "--approve", first)
	if first == preview() {
		t.Fatal("different database accepted old preview")
	}
	t.Setenv("DATABASE_URL", dsn)
	write("UPDATE kp_receipts SET fingerprint=? WHERE expires=1", app.Tag("changed"))
	run(t, false, "migrate", "prune-receipts", "--approve", first)
	reviewed := preview()
	if first == reviewed {
		t.Fatal("same counts concealed changed receipt")
	}
	if out := run(t, true, "migrate", "prune-receipts", "--approve", reviewed); !strings.Contains(out, "pruned 1") {
		t.Fatal("missing confirmed count")
	}
	run(t, false, "migrate", "prune-receipts", "--approve", reviewed)
	if out := run(t, true, "migrate", "prune-receipts", "--preview"); !strings.Contains(out, "active 1 expired 0") || !strings.Contains(out, "Nothing to prune") || strings.Contains(out, "--approve") {
		t.Fatal("unexpected empty preview")
	}
	if out := run(t, true, "migrate", "prune-receipts"); !strings.Contains(out, "pruned 0") {
		t.Fatal("legacy prune must remain compatible")
	}
}
