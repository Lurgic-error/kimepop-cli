package adapters

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"fmt"
	"testing"
	"time"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/sijms/go-ora/v2/network"
)

// Inject only the initial Oracle snapshot read and rollback result. The
// service lock, revisions and transaction boundaries are real SQLite rows.
type oracleSnapshotFixture struct {
	oracleFixture
	guard, rollback                      error
	failures, queries, setups, rollbacks int
	afterRollback                        func()
}

func (f *oracleSnapshotFixture) Connect(ctx context.Context) (driver.Conn, error) {
	c, err := f.oracleFixture.Connect(ctx)
	if err != nil {
		return nil, err
	}
	return &oracleSnapshotConn{c.(*oracleConn), f}, nil
}

type oracleSnapshotConn struct {
	*oracleConn
	f *oracleSnapshotFixture
}

func (c *oracleSnapshotConn) BeginTx(ctx context.Context, opts driver.TxOptions) (driver.Tx, error) {
	tx, err := c.oracleConn.BeginTx(ctx, opts)
	if err != nil {
		return nil, err
	}
	return oracleSnapshotTx{tx, c.f}, nil
}
func (c *oracleSnapshotConn) ExecContext(ctx context.Context, s string, args []driver.NamedValue) (driver.Result, error) {
	if s == "SET TRANSACTION READ ONLY" {
		c.f.setups++
		s = "PRAGMA read_uncommitted = 0"
	}
	return c.oracleConn.ExecContext(ctx, s, args)
}
func (c *oracleSnapshotConn) QueryContext(ctx context.Context, s string, args []driver.NamedValue) (driver.Rows, error) {
	if s == oracleGuardRead {
		c.f.queries++
		if c.f.queries <= c.f.failures {
			return nil, c.f.guard
		}
	}
	return c.oracleConn.QueryContext(ctx, s, args)
}

type oracleSnapshotTx struct {
	driver.Tx
	f *oracleSnapshotFixture
}

func (tx oracleSnapshotTx) Rollback() error {
	if err := tx.Tx.Rollback(); err != nil {
		return err
	}
	tx.f.rollbacks++
	if tx.f.afterRollback != nil {
		tx.f.afterRollback()
	}
	return tx.f.rollback
}

func TestOraclePreviewSnapshot(t *testing.T) {
	stale := fmt.Errorf("first read: %w", network.NewOracleError(1466))
	other := network.NewOracleError(942)
	text := errors.New("ORA-01466")
	lost := errors.New("rollback reply lost")
	for _, tc := range []struct {
		name                            string
		guard, rollback, callback, want error
		failures, attempts, calls       int
		cancel                          bool
	}{
		{"already current", nil, nil, nil, nil, 0, 1, 1, false},
		{"fresh snapshot after DDL", stale, nil, nil, nil, 1, 2, 1, false},
		{"bounded attempts", stale, nil, nil, stale, 20, 5, 0, false},
		{"unconfirmed rollback", stale, lost, nil, lost, 1, 1, 0, false},
		{"cancelled", stale, nil, nil, context.Canceled, 1, 1, 0, true},
		{"same error text", text, nil, nil, text, 1, 1, 0, false},
		{"different code", other, nil, nil, other, 1, 1, 0, false},
		{"callback must never repeat", nil, nil, stale, stale, 0, 1, 1, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			f := &oracleSnapshotFixture{guard: tc.guard, rollback: tc.rollback, failures: tc.failures}
			if tc.cancel {
				f.afterRollback = cancel
			}
			db := sql.OpenDB(f)
			defer db.Close()
			db.SetMaxOpenConns(1)
			if err := Install(ctx, db, "oracle"); err != nil {
				t.Fatal(err)
			}
			if _, err := db.ExecContext(ctx, oracleGuardInsert); err != nil {
				t.Fatal(err)
			}
			repo := ManagedSQL{SQL{DB: db, Engine: "oracle", Scope: "preview"}}
			calls := 0
			start := time.Now()
			err := repo.Preview(ctx, func(reader app.Reader) error {
				calls++
				if _, ok := reader.(app.Tx); ok {
					t.Fatal("preview received a writer")
				}
				if _, err := ReadSchema(reader); err != nil {
					return err
				}
				return tc.callback
			})
			if !errors.Is(err, tc.want) || tc.rollback != nil && !errors.Is(err, stale) {
				t.Errorf("expected %v, got %v", tc.want, err)
			}
			if f.queries != tc.attempts || f.setups != tc.attempts || f.rollbacks != tc.attempts || calls != tc.calls || db.Stats().InUse != 0 {
				t.Errorf("got %d guard reads, %d read-only attempts, %d rollbacks, %d callbacks", f.queries, f.setups, f.rollbacks, calls)
			}
			if time.Since(start) > 4*time.Second {
				t.Error("snapshot retry exceeded its budget")
			}
		})
	}
}
