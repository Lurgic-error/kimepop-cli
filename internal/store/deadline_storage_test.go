package store_test

import (
	"database/sql"
	"path/filepath"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

// Exercise the operator's read-only preflight against a real SQLite catalog.
func TestDeadlineStorageBindsTheReviewedQueueAndNoticeLedger(t *testing.T) {
	ctx := t.Context()
	db, err := sql.Open("sqlite", filepath.Join(t.TempDir(), "jobs.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := db.ExecContext(ctx, q, args...); err != nil {
			t.Fatal(err)
		}
	}
	check := func(activate, notices, wantManaged, wantError bool) {
		t.Helper()
		managed, err := store.DeadlineStorage(ctx, db, false, activate, notices)
		if managed != wantManaged || (err != nil) != wantError {
			t.Fatalf("managed %t, preflight error %v", managed, err)
		}
	}
	catalog := func(queue, ledger bool) string {
		t.Helper()
		tx, err := db.BeginTx(ctx, nil)
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback()
		stamp, err := store.CatalogBeforeDeadlineInstall(ctx, tx, false, queue, ledger)
		if err != nil {
			t.Fatal(err)
		}
		return stamp
	}
	check(true, true, false, false)
	exec("CREATE TABLE kp_migrations (version INTEGER PRIMARY KEY,fingerprint TEXT,tenant TEXT,service TEXT)")
	check(true, false, false, true)
	exec("CREATE TABLE kp_scope (tenant TEXT)")
	check(false, false, true, false)
	check(true, false, false, true)
	before := catalog(false, false)
	exec("INSERT INTO kp_migrations VALUES (1,?,'','')", before)
	check(true, false, false, true)
	if err := store.InstallJobs(ctx, db); err != nil {
		t.Fatal(err)
	}
	check(true, false, false, true)
	exec("UPDATE kp_migrations SET fingerprint=?", catalog(false, false))
	check(true, false, true, false)
	check(true, true, false, true)
	exec("CREATE TABLE kp_deadline_receipts (id TEXT PRIMARY KEY, body TEXT NOT NULL)")
	if catalog(true, true) != before {
		t.Fatal("projection must exclude precisely the worker tables")
	}
	exec("UPDATE kp_migrations SET fingerprint=?", catalog(false, false))
	check(true, true, true, false)
	exec("UPDATE kp_migrations SET service='bound'")
	check(true, true, false, true)
	exec("UPDATE kp_migrations SET service=''")
	exec("INSERT INTO kp_scope VALUES ('other')")
	check(false, false, false, true)
	check(true, true, false, true)
	exec("DELETE FROM kp_scope")
	exec("CREATE TABLE kp_unreviewed (id TEXT PRIMARY KEY)")
	check(true, true, false, true)
	if catalog(true, true) == before {
		t.Fatal("projection ignored unrelated schema drift")
	}
}
