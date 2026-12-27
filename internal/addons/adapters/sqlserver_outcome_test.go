package adapters

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"fmt"
	"testing"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	mssql "github.com/microsoft/go-mssqldb"
	"modernc.org/sqlite"
)

// Use real local transactions and the Microsoft driver's error type. Inject
// only the commit or rollback reply. This is not a native SQL Server test.
type sqlServerBoundary struct{ commit, rollback error }

func (b sqlServerBoundary) Driver() driver.Driver { return &sqlite.Driver{} }
func (b sqlServerBoundary) Connect(context.Context) (driver.Conn, error) {
	conn, err := b.Driver().Open(":memory:")
	if err != nil {
		return nil, err
	}
	return &boundaryConn{conn, b}, nil
}

type boundaryConn struct {
	driver.Conn
	sqlServerBoundary
}

func (c *boundaryConn) BeginTx(ctx context.Context, opts driver.TxOptions) (driver.Tx, error) {
	tx, err := c.Conn.(driver.ConnBeginTx).BeginTx(ctx, opts)
	if err != nil {
		return nil, err
	}
	return boundaryTx{tx, c.sqlServerBoundary}, nil
}

type boundaryTx struct {
	driver.Tx
	sqlServerBoundary
}

func (t boundaryTx) Commit() error {
	if err := t.Tx.Commit(); err != nil {
		return err
	}
	return t.commit
}

func (t boundaryTx) Rollback() error {
	if err := t.Tx.Rollback(); err != nil {
		return err
	}
	return t.rollback
}

func TestSQLServerDeadlockOutcome(t *testing.T) {
	victim := fmt.Errorf("save: %w", mssql.Error{Number: 1205, Class: 13})
	lockTimeout := fmt.Errorf("save: %w", mssql.Error{Number: 1222})
	text := errors.New("mssql: deadlock victim (1205)")
	lost := errors.New("reply lost")
	for _, tc := range []struct {
		name, engine                      string
		write, commit, rollback, expected error
		rows                              int
	}{
		{"victim", "sqlserver", victim, nil, nil, app.ErrConflict, 0},
		{"timeout", "sqlserver", lockTimeout, nil, nil, lockTimeout, 0},
		{"text only", "sqlserver", text, nil, nil, text, 0},
		{"different driver", "mysql", victim, nil, nil, victim, 0},
		{"unconfirmed rollback", "sqlserver", victim, nil, lost, lost, 0},
		{"unconfirmed commit", "sqlserver", nil, lost, nil, lost, 2},
		{"commit error with victim code", "sqlserver", nil, victim, nil, victim, 2},
	} {
		t.Run(tc.name, func(t *testing.T) {
			db := sql.OpenDB(sqlServerBoundary{tc.commit, tc.rollback})
			defer db.Close()
			db.SetMaxOpenConns(1)
			if err := Install(t.Context(), db, "sqlite"); err != nil {
				t.Fatal(err)
			}
			repo := SQL{DB: db, Engine: tc.engine, Scope: "contention"}
			calls := 0
			err := repo.Transaction(t.Context(), func(tx app.Tx) error {
				calls++
				if err := tx.Save("items", "one", 1, app.Record{"version": 1}); err != nil {
					return err
				}
				if err := tx.Audit(app.Event{Module: "items", ID: "one"}); err != nil {
					return err
				}
				return tc.write
			})
			if calls != 1 || !errors.Is(err, tc.expected) || errors.Is(err, app.ErrConflict) != (tc.expected == app.ErrConflict) {
				t.Errorf("expected %v on one attempt, got %v after %d", tc.expected, err, calls)
			}
			var rows int
			if err := db.QueryRow("SELECT COUNT(*) FROM kp_documents").Scan(&rows); err != nil || rows != tc.rows {
				t.Errorf("expected %d durable rows, got %d (%v)", tc.rows, rows, err)
			}
		})
	}
}
