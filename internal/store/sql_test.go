package store_test

import (
	"crypto/rand"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"slices"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/stdlib"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func TestRepositorySQLite(t *testing.T) {
	contract(t, "sqlite", ":memory:")
	deliveryContract(t, "sqlite", ":memory:")
}
func TestRepositoryPostgres(t *testing.T) {
	for name, suite := range map[string]func(*testing.T, string, string){"records": contract, "delivery": deliveryContract} {
		t.Run(name, func(t *testing.T) { postgresContract(t, suite) })
	}
}
func postgresContract(t *testing.T, suite func(*testing.T, string, string)) {
	dsn := os.Getenv("KIMEPOP_TEST_POSTGRES")
	if dsn == "" {
		t.Skip("requires KIMEPOP_TEST_POSTGRES")
	}
	cfg, err := pgx.ParseConfig(dsn)
	if err != nil {
		t.Fatal("invalid PostgreSQL configuration")
	}
	db, err := sql.Open("pgx", dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	name := "contract_" + strings.ToLower(rand.Text())
	if _, err = db.Exec("CREATE SCHEMA " + name); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if _, err := db.Exec("DROP SCHEMA " + name + " CASCADE"); err != nil {
			t.Error(err)
		}
	}()
	cfg.RuntimeParams["search_path"] = name
	conn := stdlib.RegisterConnConfig(cfg)
	defer stdlib.UnregisterConnConfig(conn)
	suite(t, "postgres", conn)
}

// A replacement adapter must preserve these public repository guarantees.
// Each assertion observes committed state or an application-level error.
func contract(t *testing.T, driver, dsn string) {
	var m app.Module
	m.Key = "client"
	m.ID = "clientId"
	m.Display = []string{"name"}
	m.Fields = map[string]schema.Field{"name": {Type: "string", Unique: true}}
	m.Authorize = func(_ app.Record, _ string, r app.Record) bool { return !strings.HasPrefix(r["name"].(string), "P00") }
	db, err := store.Open(t.Context(), driver, dsn, []app.Module{m})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	repo := func(fn func(app.Tx) error, want error) {
		t.Helper()
		if err := db.Transaction(t.Context(), fn); !errors.Is(err, want) {
			t.Fatalf("got %v want %v", err, want)
		}
	}
	item := func(id, name string) app.Record {
		return app.Record{"clientId": id, "name": name, "version": 1, "isArchived": false}
	}
	rollback := errors.New("cancel operation")
	repo(func(tx app.Tx) error {
		if err := tx.Save(m.Key, "c", 1, item("c", "original")); err != nil {
			return err
		}
		if err := tx.Audit(app.Event{Module: m.Key, ID: "c", EventName: "TEST"}); err != nil {
			return err
		}
		if _, err := tx.Get(m.Key, "c"); err != nil {
			return err
		}
		return rollback
	}, rollback)
	var count int
	if err := db.QueryRow("SELECT count(*) FROM kp_audit").Scan(&count); err != nil || count != 0 {
		t.Fatal("audit survived rollback")
	}
	repo(func(tx app.Tx) error { _, err := tx.Get(m.Key, "c"); return err }, app.ErrNotFound)
	repo(func(tx app.Tx) error {
		// A list can be the very first operation. Finish the cursor before saving.
		if err := tx.Visit(m.Key, app.Query{}, func(app.Record) bool { t.Fatal("record survived rollback"); return false }); err != nil {
			return err
		}
		for i := 35; i >= 0; i-- {
			id := fmt.Sprintf("id%02d", 35-i)
			if err := tx.Save(m.Key, id, 1, item(id, fmt.Sprintf("P%03d", i))); err != nil {
				return err
			}
		}
		return tx.Save(m.Key, "percent", 1, item("percent", "P%_!"))
	}, nil)
	repo(func(tx app.Tx) error { return tx.Save(m.Key, "dup", 1, item("dup", "P010")) }, app.ErrConflict)
	repo(func(tx app.Tx) error { return tx.Delete(m.Key, "id01", 9) }, app.ErrConflict)
	repo(func(tx app.Tx) error { return tx.Save(m.Key, "id01", 3, item("id01", "overwrite")) }, app.ErrConflict)
	service := app.New(db, []app.Module{m}, app.Auth{})
	lookup := func(q app.Parameters) []app.Record {
		data, _, err := service.Execute(t.Context(), app.Request{Module: m, Route: schema.Route{Action: "lookup"}, Actor: app.Record{"userId": "reader"}, Query: q})
		if err != nil {
			t.Fatal(err)
		}
		return data.([]app.Record)
	}
	rows := lookup(app.Parameters{"q": {"p0"}})
	if len(rows) != 20 || rows[0]["label"] != "P010" || rows[19]["label"] != "P029" {
		t.Error("limit applied before policy or ordering")
	}
	if rows := lookup(app.Parameters{"q": {"P%_!"}}); len(rows) != 1 || rows[0]["id"] != "percent" {
		t.Fatal("lookup prefix treated as a pattern")
	}
	rows = lookup(app.Parameters{"ids": {"id22,id35,id01,id22,missing"}})
	var ids []string
	for _, row := range rows {
		ids = append(ids, row["id"].(string))
		if _, ok := row["status"]; ok {
			t.Fatal("unexpected status")
		}
	}
	if !slices.Equal(ids, []string{"id22", "id01"}) {
		t.Errorf("order, policy or deduplication %v", ids)
	}
}
