package migration

import (
	"database/sql"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"path/filepath"
	"strings"
	"testing"
)

func TestReceiptRecovery(t *testing.T) {
	dsn := filepath.Join(t.TempDir(), "db")
	t.Setenv("DATABASE_URL", dsn)
	p := FromModules(t.TempDir(), "sales", "sqlite", false, map[string]schema.Module{"sale": {Key: "sale", Spec: schema.Spec{IdempotencySeconds: 600}}})
	run := func(args ...string) string {
		t.Helper()
		var out strings.Builder
		if err := p.Run(t.Context(), args, false, &out); err != nil {
			t.Fatal(err)
		}
		return out.String()
	}
	run("create", "init")
	run("apply")
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err = db.Exec(`INSERT INTO kp_receipts VALUES('old','secret',1,'a','tag'),('active','private',9999999999,'b','tag')`); err != nil {
		t.Fatal(err)
	}
	if s := run("receipts"); !strings.Contains(s, "active 1 expired 1") || strings.Contains(s, "secret") {
		t.Fatal(s)
	}
	run("prune-receipts")
	if s := run("receipts"); !strings.Contains(s, "active 1 expired 0") {
		t.Fatal(s)
	}
}
