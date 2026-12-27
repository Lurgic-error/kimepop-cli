package store_test

import (
	"encoding/json"
	"errors"
	"testing"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func TestFileTransactions(t *testing.T) {
	t.Run("sqlite", func(t *testing.T) { fileTransactions(t, "sqlite", ":memory:") })
	t.Run("postgres", func(t *testing.T) { postgresContract(t, fileTransactions) })
}
func fileTransactions(t *testing.T, driver, dsn string) {
	var m app.Module
	if err := json.Unmarshal([]byte(`{"files":true,"Key":"asset","ID":"assetId"}`), &m); err != nil {
		t.Fatal(err)
	}
	db, err := store.Open(t.Context(), driver, dsn, []app.Module{m})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	tx := func(fn func(app.Tx) error) error { return db.Transaction(t.Context(), fn) }
	if err = tx(func(u app.Tx) error { return u.Save("asset", "a", 1, app.Record{"assetId": "a", "version": 1}) }); err != nil {
		t.Fatal(err)
	}
	count := func(want int) {
		var n int
		if err := db.QueryRow("SELECT count(*) FROM kp_files").Scan(&n); err != nil || n != want {
			t.Fatalf("file rows %d want %d, %v", n, want, err)
		}
	}
	count(0)
	insert := func(u app.Tx) error {
		files, ok := u.(app.FileRepository)
		if !ok {
			t.Fatal("missing file repository")
		}
		return files.PutFile("asset", "a", app.FileInfo{ID: "test", Name: "test.txt", Size: 3, Type: "text/plain"}, []byte("abc"))
	}
	abort := errors.New("audit unavailable")
	if err := tx(func(u app.Tx) error {
		if err := insert(u); err != nil {
			return err
		}
		return abort
	}); !errors.Is(err, abort) {
		t.Fatal(err)
	}
	count(0)
	if err := tx(insert); err != nil {
		t.Fatal(err)
	}
	count(1)
	if err := tx(func(u app.Tx) error {
		f := u.(app.FileRepository)
		rows, err := f.ListFiles("asset", "a")
		if err != nil || len(rows) != 1 || rows[0].ID != "test" {
			t.Fatal(rows, err)
		}
		_, _, err = f.GetFile("other", "a", "test")
		if !errors.Is(err, app.ErrNotFound) {
			t.Fatal("cross-module read", err)
		}
		info, b, err := f.GetFile("asset", "a", "test")
		if err != nil || info.Name != "test.txt" || string(b) != "abc" {
			t.Fatal(info, err)
		}
		return u.Delete("asset", "a", 1)
	}); err != nil {
		t.Fatal(err)
	}
	count(0)
}

func TestDecimalOrdering(t *testing.T) {
	t.Run("sqlite", func(t *testing.T) { decimalOrder(t, "sqlite", ":memory:") })
	t.Run("postgres", func(t *testing.T) { postgresContract(t, decimalOrder) })
}
func decimalOrder(t *testing.T, driver, dsn string) {
	var m app.Module
	m.Key = "charge"
	m.ID = "chargeId"
	m.Display = []string{"chargeId"}
	m.Fields = map[string]schema.Field{"amount": {Type: "decimal"}}
	m.Authorize = func(app.Record, string, app.Record) bool { return true }
	db, err := store.Open(t.Context(), driver, dsn, []app.Module{m})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	amounts := []string{"-20.01", "-10.10", "-9.99", "0.00", "2.10", "11.00", "9007199254740993.01", "9007199254740993.02"}
	err = db.Transaction(t.Context(), func(tx app.Tx) error {
		for i, v := range amounts {
			id := string(rune('z' - i))
			if err := tx.Save(m.Key, id, 1, app.Record{m.ID: id, "isArchived": false, "amount": v}); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, sort := range []string{"amount", "-amount"} {
		data, _, err := app.New(db, []app.Module{m}, app.Auth{}).Execute(t.Context(), app.Request{Module: m, Route: schema.Route{Action: "list"}, Query: app.Parameters{"sort": {sort}}})
		if err != nil {
			t.Fatal(err)
		}
		rows := data.([]app.Record)
		if len(rows) != len(amounts) {
			t.Fatal(len(rows))
		}
		for i, row := range rows {
			j := i
			if sort[0] == '-' {
				j = len(rows) - i - 1
			}
			if row["amount"] != amounts[j] {
				t.Fatalf("%s row %d got %s want %s", sort, i, row["amount"], amounts[j])
			}
		}
	}
}
