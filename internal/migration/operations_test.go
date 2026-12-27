package migration

import (
	"crypto/rand"
	"database/sql"
	"encoding/json"
	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/stdlib"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestDatabaseOperations(t *testing.T) {
	t.Run("sqlite", func(t *testing.T) { operationSuite(t, "sqlite", filepath.Join(t.TempDir(), "test.db")) })
	t.Run("postgres", func(t *testing.T) {
		raw := os.Getenv("KIMEPOP_TEST_POSTGRES")
		if raw == "" {
			t.Skip("requires PostgreSQL")
		}
		config, err := pgx.ParseConfig(raw)
		if err != nil {
			t.Fatal("invalid parameters")
		}
		db := stdlib.OpenDB(*config)
		defer db.Close()
		scope := "admin_" + strings.ToLower(rand.Text())
		if _, err = db.Exec("CREATE SCHEMA " + scope); err != nil {
			t.Fatal(err)
		}
		defer db.Exec("DROP SCHEMA " + scope + " CASCADE")
		config.RuntimeParams["search_path"] = scope
		dsn := stdlib.RegisterConnConfig(config)
		defer stdlib.UnregisterConnConfig(dsn)
		operationSuite(t, "postgres", dsn)
	})
}
func operationSuite(t *testing.T, driver, dsn string) {
	var modules map[string]schema.Module
	schemaJSON := `{"item":{"key":"item","id":"itemId","storage":"relational","fields":{"name":{"type":"string","required":true},"price":{"type":"decimal","precision":10,"scale":2}}},"order":{"key":"order","id":"orderId","fields":{"item":{"type":"ref","to":"item"},"name":{"type":"string","filterable":true}}}}`
	if driver == "postgres" {
		schemaJSON = strings.Replace(schemaJSON, `"storage"`, `"partitions":4,"materializedSummary":true,"storage"`, 1)
	}
	if err := json.Unmarshal([]byte(schemaJSON), &modules); err != nil {
		t.Fatal(err)
	}
	t.Setenv("DATABASE_URL", dsn)
	p := FromModules(t.TempDir(), "billing", driver, false, modules)
	run := func(args ...string) string {
		t.Helper()
		var buf strings.Builder
		if err := p.Run(t.Context(), args, false, &buf); err != nil {
			t.Fatal(err)
		}
		return buf.String()
	}
	run("create", "initial")
	run("apply")
	db, err := store.Open(t.Context(), driver, dsn, p.Modules)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err = db.Transaction(t.Context(), func(tx app.Tx) error {
		if err := tx.Save("item", "one", 1, app.Record{"name": "private fixture", "price": "12.00", "isArchived": false}); err != nil {
			return err
		}
		return tx.Save("order", "id", 1, app.Record{"item": "one", "name": "example"})
	}); err != nil {
		t.Fatal(err)
	}
	if driver == "postgres" {
		var n int
		if err = db.QueryRow("SELECT count(*) FROM pg_inherits WHERE inhparent='kp_native_item'::regclass").Scan(&n); err != nil || n != 4 {
			t.Fatal(n, err)
		}
	}
	report := run("inspect")
	for _, part := range []string{"databaseBytes", "plan", "recommend index order.name"} {
		if !strings.Contains(report, part) {
			t.Fatal(report)
		}
	}
	if strings.Contains(report, "private fixture") {
		t.Fatal("leak")
	}
	run("maintain")
	if driver == "postgres" {
		var n int
		if err = db.QueryRow("SELECT records FROM kp_summary_item").Scan(&n); err != nil || n != 1 {
			t.Fatal(n, err)
		}
	}
	run("verify")
	if _, err = db.Exec(`UPDATE kp_records SET data='{"item":"missing"}' WHERE module='order'`); err != nil {
		t.Fatal(err)
	}
	if err = p.Run(t.Context(), []string{"verify"}, false, io.Discard); err == nil || !strings.Contains(err.Error(), "orphan") {
		t.Fatal("orphan undetected", err)
	}
}
func TestRepairProjection(t *testing.T) {
	dsn := filepath.Join(t.TempDir(), "test.db")
	t.Setenv("DATABASE_URL", dsn)
	p := FromModules(t.TempDir(), "billing", "sqlite", false, map[string]schema.Module{"sale": {Key: "sale", ID: "saleId", Spec: schema.Spec{Storage: "hybrid", Columns: []string{"name"}, Fields: map[string]schema.Field{"name": {Type: "string"}}}}})
	run := func(args ...string) {
		t.Helper()
		if err := p.Run(t.Context(), args, false, io.Discard); err != nil {
			t.Fatal(err)
		}
	}
	run("create", "init")
	run("apply")
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err = db.Exec(`INSERT INTO kp_records(module,id,version,data) VALUES('sale','a',1,'{"name":"fruit"}')`); err != nil {
		t.Fatal(err)
	}
	if err = p.Run(t.Context(), []string{"verify"}, false, io.Discard); err == nil {
		t.Fatal("undetected")
	}
	run("repair", "sale")
	run("verify")
}
