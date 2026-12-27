package store_test

import (
	"path/filepath"
	"testing"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func TestFencedLease(t *testing.T) {
	t.Run("sqlite", func(t *testing.T) { leaseContract(t, "sqlite", filepath.Join(t.TempDir(), "leases.db")) })
	t.Run("postgres", func(t *testing.T) { postgresContract(t, leaseContract) })
}
func leaseContract(t *testing.T, driver, dsn string) {
	ctx := t.Context()
	connect := func() *store.DB {
		db, err := store.Open(ctx, driver, dsn, nil)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { db.Close() })
		return db
	}
	a, b := connect(), connect()
	if err := store.InstallLeases(ctx, a.DB); err != nil {
		t.Fatal(err)
	}
	first, err := a.Acquire(ctx, "east", "payments", "alpha", time.Minute)
	if err != nil || first.Fence != 1 {
		t.Fatal(first, err)
	}
	if _, err = b.Acquire(ctx, "east", "payments", "beta", time.Second); err == nil {
		t.Fatal("overlap")
	}
	if _, err = b.Acquire(ctx, "west", "payments", "beta", time.Second); err != nil {
		t.Fatal("tenant")
	}
	wrong := first
	wrong.Owner = "beta"
	if b.Release(ctx, wrong) == nil {
		t.Fatal("released other worker")
	}
	if err = a.Release(ctx, first); err != nil {
		t.Fatal(err)
	}
	next, err := b.Acquire(ctx, "east", "payments", "beta", time.Minute)
	if err != nil || next.Fence <= first.Fence || a.Release(ctx, first) == nil {
		t.Fatal(next, err)
	}
	if _, err = a.ExecContext(ctx, "UPDATE kp_leases SET until_ms=0 WHERE tenant='east'"); err != nil {
		t.Fatal(err)
	}
	last, err := a.Acquire(ctx, "east", "payments", "alpha", time.Minute)
	if err != nil || last.Fence <= next.Fence || b.Release(ctx, next) == nil {
		t.Fatal(last, err)
	}
}
