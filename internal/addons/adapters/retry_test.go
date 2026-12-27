package adapters

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"testing"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/go-sql-driver/mysql"
	"github.com/sijms/go-ora/v2/network"
)

func TestOracleSerializationRetry(t *testing.T) {
	db := sql.OpenDB(oracleFixture{})
	defer db.Close()
	db.SetMaxOpenConns(1)
	if err := Install(t.Context(), db, "oracle"); err != nil {
		t.Fatal(err)
	}
	repo := SQL{DB: db, Engine: "oracle", Scope: "service"}
	conflict := fmt.Errorf("save: %w", network.NewOracleError(8177))
	tries := 0
	err := repo.Transaction(t.Context(), func(tx app.Tx) error {
		tries++
		if err := tx.Save("items", "one", 1, app.Record{"version": 1}); err != nil {
			return err
		}
		if err := tx.Audit(app.Event{Module: "items", ID: "one"}); err != nil {
			return err
		}
		if tries == 1 {
			return conflict
		}
		return nil
	})
	if err != nil || tries != 2 {
		t.Errorf("attempts %d error %v", tries, err)
	}
	var n int
	if err := db.QueryRow("select count(*) from kp_documents").Scan(&n); err != nil || n != 2 {
		t.Errorf("wanted one write and one audit: %d %v", n, err)
	}
	for _, failure := range []error{errors.New("ORA-08177"), network.NewOracleError(942), conflict} {
		tries = 0
		err = repo.Transaction(t.Context(), func(app.Tx) error { tries++; return failure })
		if failure == conflict {
			if tries != 4 || !errors.Is(err, app.ErrConflict) {
				t.Errorf("unbounded or incorrect exhaustion %d %v", tries, err)
			}
		} else if tries != 1 || err != failure {
			t.Errorf("unexpected replay %d %v", tries, err)
		}
	}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	tries = 0
	err = repo.Transaction(ctx, func(app.Tx) error { tries++; cancel(); return conflict })
	if tries != 1 || !errors.Is(err, context.Canceled) {
		t.Fatalf("cancellation: %d %v", tries, err)
	}
}

func TestMySQLDeadlockRetry(t *testing.T) {
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	if err := Install(t.Context(), db, "mysql"); err != nil {
		t.Fatal(err)
	}
	repo := SQL{DB: db, Engine: "mysql", Scope: "fixture"}
	deadlock := fmt.Errorf("insert: %w", &mysql.MySQLError{Number: 1213})
	tries := 0
	err = repo.Transaction(t.Context(), func(tx app.Tx) error {
		tries++
		if err := tx.Save("items", "one", 1, app.Record{"version": 1}); err != nil {
			return err
		}
		if err := tx.Audit(app.Event{Module: "items", ID: "one"}); err != nil {
			return err
		}
		if tries == 1 {
			return deadlock
		}
		return nil
	})
	if err != nil || tries != 2 {
		t.Fatalf("attempts %d error %v", tries, err)
	}
	var n int
	if err := db.QueryRow("select count(*) from kp_documents").Scan(&n); err != nil || n != 2 {
		t.Fatalf("record plus audit: %d %v", n, err)
	}
	for _, failure := range []error{errors.New("1213 Deadlock"), &mysql.MySQLError{Number: 1205}, deadlock} {
		tries = 0
		err = repo.Transaction(t.Context(), func(app.Tx) error { tries++; return failure })
		if failure == deadlock {
			if tries != 4 || !errors.Is(err, app.ErrConflict) {
				t.Errorf("exhausted: %d %v", tries, err)
			}
		} else if tries != 1 || err != failure {
			t.Errorf("unexpected retry: %d %v", tries, err)
		}
	}
}
