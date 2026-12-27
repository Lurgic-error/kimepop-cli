package adapters

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"strings"
	"testing"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"modernc.org/sqlite"
)

// The pure Go Oracle driver accepts only default BeginTx options. Model that
// boundary while continuing to execute the repository's DML on SQLite.
type oracleFixture struct{ failSetup bool }

func (c oracleFixture) Driver() driver.Driver { return &sqlite.Driver{} }
func (c oracleFixture) Connect(context.Context) (driver.Conn, error) {
	conn, err := c.Driver().Open(":memory:")
	if err != nil {
		return nil, err
	}
	return &oracleConn{Conn: conn, failSetup: c.failSetup}, nil
}

type oracleConn struct {
	driver.Conn
	failSetup bool
}

func (c *oracleConn) BeginTx(ctx context.Context, opts driver.TxOptions) (driver.Tx, error) {
	if opts.Isolation != 0 {
		return nil, errors.New("only support default value for isolation")
	}
	return c.Conn.(driver.ConnBeginTx).BeginTx(ctx, opts)
}

var errSetup = errors.New("serializable transaction unavailable")

func (c *oracleConn) ExecContext(ctx context.Context, stmt string, args []driver.NamedValue) (driver.Result, error) {
	stmt = strings.TrimSuffix(stmt, " SEGMENT CREATION IMMEDIATE")
	if stmt == "SET TRANSACTION ISOLATION LEVEL SERIALIZABLE" {
		if c.failSetup {
			return nil, errSetup
		}
		stmt = "PRAGMA read_uncommitted = 0"
	}
	return c.Conn.(driver.ExecerContext).ExecContext(ctx, stmt, args)
}
func (c *oracleConn) QueryContext(ctx context.Context, stmt string, args []driver.NamedValue) (driver.Rows, error) {
	// SQLite models the guard check. Native tests exercise locking.
	stmt = strings.TrimSuffix(stmt, " FOR UPDATE WAIT 5")
	return c.Conn.(driver.QueryerContext).QueryContext(ctx, stmt, args)
}

func TestOracleIsolation(t *testing.T) {
	db := sql.OpenDB(oracleFixture{failSetup: true})
	defer db.Close()
	repo := SQL{DB: db, Engine: "oracle", Scope: "service"}
	err := repo.Transaction(t.Context(), func(app.Tx) error { t.Fatal("ran application code without isolation"); return nil })
	if !errors.Is(err, errSetup) || db.Stats().InUse != 0 {
		t.Fatalf("expected isolation failure and rollback, got %v", err)
	}
}
