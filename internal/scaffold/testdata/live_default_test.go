package main

import (
	"database/sql"
	"kimepop.local/inventory/internal/addons/adapters"
	"kimepop.local/inventory/internal/modules"
	"kimepop.local/inventory/internal/store"
	"testing"
)

func exercise(t *testing.T, driver, dsn string) {
	db, err := store.Open(t.Context(), driver, dsn, modules.All)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	exerciseHTTP(t, driver, db)
}

// Exercise the bounded document implementation in the ordinary gate, even
// without the two vendor databases. The native gate also checks their drivers.
func TestDocumentSQLite(t *testing.T) {
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	if err := adapters.Install(t.Context(), db, "sqlite"); err != nil {
		t.Fatal(err)
	}
	exerciseHTTP(t, "document-sqlite", adapters.SQL{DB: db, Engine: "sqlite", Scope: "inventory"})
}
