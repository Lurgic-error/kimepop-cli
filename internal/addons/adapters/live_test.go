//go:build sqlprofiles

package adapters

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"strings"
	"testing"
	"time"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	_ "github.com/go-sql-driver/mysql"
	_ "github.com/jackc/pgx/v5/stdlib"
	_ "github.com/microsoft/go-mssqldb"
	_ "github.com/sijms/go-ora/v2"
)

// Use a newly provisioned empty test database. This creates service tables.
func TestLiveProfile(t *testing.T) {
	exerciseLive(t, os.Getenv("KIMEPOP_PROFILE"), os.Getenv("KIMEPOP_EMPTY_DATABASE"))
}

// Separate top-level tests allow the full gate to prove that both ran.
func TestLiveSQLServer(t *testing.T) {
	exerciseLive(t, "sqlserver", os.Getenv("KIMEPOP_TEST_SQLSERVER"))
}
func TestLiveOracle(t *testing.T) {
	exerciseLive(t, "oracle", os.Getenv("KIMEPOP_TEST_ORACLE"))
}

func exerciseLive(t *testing.T, engine, raw string) {
	t.Helper()
	driver := map[string]string{"mysql": "mysql", "mariadb": "mysql", "cockroach": "pgx", "postgis": "pgx", "sqlserver": "sqlserver", "oracle": "oracle"}[engine]

	if driver == "" || raw == "" {
		t.Fatal("expected a disposable database")
	}
	db, err := sql.Open(driver, raw)
	if err != nil {
		t.Fatal("cannot open test database")
	}
	defer db.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	if err = db.PingContext(ctx); err != nil {
		t.Fatalf("%s connection failed (%T)", engine, err)
	}
	switch engine {
	case "sqlserver":
		var version string
		if err = db.QueryRowContext(ctx, "SELECT CONVERT(varchar(128), SERVERPROPERTY('ProductVersion'))").Scan(&version); err != nil {
			t.Fatal(err)
		}
		t.Log("Microsoft SQL Server", version)
	case "oracle":
		var version string
		if err = db.QueryRowContext(ctx, "SELECT version FROM product_component_version WHERE product LIKE 'Oracle%Database%'").Scan(&version); err != nil {
			t.Fatal(err)
		}
		t.Log("Oracle Database", version)
	}
	if engine == "oracle" || engine == "sqlserver" {
		if exists, err := documentExists(ctx, db, engine); err != nil || exists {
			t.Fatal("expected a fresh, isolated schema")
		}
		if VerifyDocument(ctx, db, engine) == nil {
			t.Fatal("empty schema verified")
		}
		if err := ApplyDocument(ctx, db, engine); err != nil {
			t.Fatalf("initial schema: %v", err)
		}
		exerciseInstalledSQL(t, db, engine)
		if err := ApplyDocument(t.Context(), db, engine); err != nil {
			t.Fatalf("repeat apply: %v", err)
		}
	} else {
		ExerciseSQL(t, db, engine)
	}
	if engine == "mysql" {
		t.Run("number series", func(t *testing.T) { seriesContract(t, SQL{DB: db, Engine: engine, Scope: "number-concurrency"}) })
	}
	if engine == "oracle" {
		t.Run("managed cross-pool lock", func(t *testing.T) { testManagedOracleLock(t, db, raw) })
	}
	t.Run("concurrent unique field", func(t *testing.T) {
		repo := SQL{DB: db, Engine: engine, Scope: "concurrency", Unique: map[string][]string{"orders": {"reference"}}}
		ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
		defer cancel()
		ready := make(chan struct{}, 2)
		write := make(chan struct{})
		results := make(chan error, 2)
		for _, id := range []string{"left", "right"} {
			go func() {
				results <- repo.Transaction(ctx, func(tx app.Tx) error {
					// Both transactions observe an empty collection before either writes.
					if _, err := tx.Get("orders", id); !errors.Is(err, app.ErrNotFound) {
						return errors.New("initial lookup failed")
					}
					ready <- struct{}{}
					select {
					case <-write:
					case <-ctx.Done():
						return ctx.Err()
					}
					return tx.Save("orders", id, 1, app.Record{"reference": "duplicate"})
				})
			}()
		}
		for range 2 {
			select {
			case <-ready:
			case err := <-results:
				t.Fatalf("early transaction exit: %v", err)
			case <-ctx.Done():
				t.Fatal(ctx.Err())
			}
		}
		close(write)
		successes := 0
		for range 2 {
			if err := <-results; err == nil {
				successes++
			} else if (engine == "mysql" || engine == "sqlserver") && !errors.Is(err, app.ErrConflict) {
				t.Errorf("expected a conflict for a concurrent duplicate, got %T", err)
			}
		}
		if successes != 1 || ctx.Err() != nil {
			t.Fatalf("expected one successful commit, got %d (%v)", successes, ctx.Err())
		}
		if err := repo.Transaction(t.Context(), func(tx app.Tx) error {
			count := 0
			if err := tx.Visit("orders", app.Query{}, func(row app.Record) bool { count++; return true }); err != nil {
				return err
			}
			if count != 1 {
				t.Errorf("found %d records for same reference", count)
			}
			return nil
		}); err != nil {
			t.Fatal(err)
		}
	})
	t.Run("large Unicode record", func(t *testing.T) {
		repo := SQL{DB: db, Engine: engine, Scope: "unicode"}
		want := strings.Repeat("Malipo • 東京 𐍈", 4096)
		if err := repo.Transaction(t.Context(), func(tx app.Tx) error { return tx.Save("files", "one", 1, app.Record{"body": want}) }); err != nil {
			t.Fatal(err)
		}
		if err := repo.Transaction(t.Context(), func(tx app.Tx) error {
			r, err := tx.Get("files", "one")
			if err != nil {
				return err
			}
			if r["body"] != want {
				t.Error("truncated or corrupted payload")
			}
			return tx.Delete("files", "one", 1)
		}); err != nil {
			t.Fatal(err)
		}
	})
}

func testManagedOracleLock(t *testing.T, db *sql.DB, dsn string) {
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	other, err := OpenDocument(ctx, "oracle", dsn, "guard-test", nil)
	if err != nil {
		t.Fatal("second pool unavailable")
	}
	defer other.DB.Close()
	// Hold the service lock from a different connection pool.
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if err := guardVersion(tx.QueryRowContext(ctx, oracleGuardRead+" FOR UPDATE WAIT 5")); err != nil {
		t.Fatal(err)
	}
	entered := make(chan struct{})
	result := make(chan error, 1)
	go func() {
		result <- other.Transaction(ctx, func(unit app.Tx) error {
			close(entered)
			return unit.Save("purchases", "one", 1, app.Record{"version": 1})
		})
	}()
	select {
	case <-entered:
		t.Fatal("another instance bypassed the guard")
	case err := <-result:
		t.Fatalf("early transaction exit: %v", err)
	case <-time.After(200 * time.Millisecond):
	}
	if err := tx.Rollback(); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-result:
		if err != nil {
			t.Fatal(err)
		}
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
}

// TestLiveOracleRuntime uses a second principal with CRUD grants only.
// Point its CURRENT_SCHEMA at the service schema installed by TestLiveOracle.
func TestLiveOracleRuntime(t *testing.T) {
	repo, err := OpenDocument(t.Context(), "oracle", os.Getenv("KIMEPOP_TEST_ORACLE_RUNTIME"), "runtime-check", nil)
	if err != nil {
		t.Fatal("runtime principal cannot open the service schema")
	}
	defer repo.DB.Close()
	var same int
	if err := repo.DB.QueryRowContext(t.Context(), "SELECT CASE WHEN SYS_CONTEXT('USERENV','CURRENT_SCHEMA')=USER THEN 1 ELSE 0 END FROM dual").Scan(&same); err != nil || same != 0 {
		t.Fatal("expected a separate runtime principal")
	}
	stop := errors.New("rollback")
	err = repo.Transaction(t.Context(), func(tx app.Tx) error {
		if err := tx.Save("items", "one", 1, app.Record{"version": 1}); err != nil {
			return err
		}
		if _, err := tx.Get("items", "one"); err != nil {
			return err
		}
		if err := tx.Delete("items", "one", 1); err != nil {
			return err
		}
		return stop
	})
	if !errors.Is(err, stop) {
		t.Fatal("scoped write or rollback failed")
	}
}
