package store_test

import (
	"context"
	"database/sql"
	"errors"
	"testing"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func TestPoolLimits(t *testing.T) {
	for _, key := range []string{"KIMEPOP_DB_OPEN", "KIMEPOP_DB_IDLE", "KIMEPOP_DB_LIFETIME", "KIMEPOP_DB_LOCK_TIMEOUT", "KIMEPOP_DB_STATEMENT_TIMEOUT"} {
		t.Run(key, func(t *testing.T) {
			t.Setenv(key, "-1")
			if db, err := store.Open(t.Context(), "sqlite", ":memory:", nil); err == nil {
				db.Close()
				t.Fatal("invalid pool option accepted")
			}
		})
	}
	postgresContract(t, func(t *testing.T, driver, dsn string) {
		t.Setenv("KIMEPOP_DB_OPEN", "5")
		t.Setenv("KIMEPOP_DB_IDLE", "2")
		t.Setenv("KIMEPOP_DB_LIFETIME", "1h")
		t.Setenv("KIMEPOP_DB_LOCK_TIMEOUT", "2s")
		t.Setenv("KIMEPOP_DB_STATEMENT_TIMEOUT", "10s")
		db, err := store.Open(t.Context(), driver, dsn, nil)
		if err != nil {
			t.Fatal(err)
		}
		defer db.Close()
		err = db.Transaction(t.Context(), func(tx app.Tx) error {
			var lock, statement string
			if err := tx.(interface {
				QueryRowContext(context.Context, string, ...any) *sql.Row
			}).QueryRowContext(t.Context(), "SELECT current_setting('lock_timeout'),current_setting('statement_timeout')").Scan(&lock, &statement); err != nil {
				return err
			}
			if lock != "2s" || statement != "10s" {
				return errors.New("timeouts ignored")
			}
			return nil
		})
		if err != nil {
			t.Error(err)
		}
		if db.Stats().MaxOpenConnections != 5 {
			t.Error("pool limits ignored")
		}
	})
}
