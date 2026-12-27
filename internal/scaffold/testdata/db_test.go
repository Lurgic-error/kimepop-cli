package main

import (
	"crypto/rand"
	"database/sql"
	"os"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/stdlib"

	"kimepop.local/inventory/internal/modules"
)

func TestSQLite(t *testing.T) { exercise(t, "sqlite", ":memory:") }

func TestPostgres(t *testing.T) {
	if modules.DefaultDriver != "postgres" {
		t.Fatal("expected postgres default")
	}
	dsn := os.Getenv("KIMEPOP_TEST_POSTGRES")
	if dsn == "" {
		t.Skip("requires KIMEPOP_TEST_POSTGRES")
	}
	cfg, err := pgx.ParseConfig(dsn)
	if err != nil {
		t.Fatal("invalid test database configuration")
	}
	db, err := sql.Open("pgx", dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	schema := "kp_" + strings.ToLower(rand.Text())
	if _, err = db.Exec("CREATE SCHEMA " + schema); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if _, err := db.Exec("DROP SCHEMA " + schema + " CASCADE"); err != nil {
			t.Error(err)
		}
	}()
	cfg.RuntimeParams["search_path"] = schema
	conn := stdlib.RegisterConnConfig(cfg)
	defer stdlib.UnregisterConnConfig(conn)
	exercise(t, modules.DefaultDriver, conn)
}
