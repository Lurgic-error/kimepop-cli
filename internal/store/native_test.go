package store_test

import (
	"encoding/json"
	"errors"
	"fmt"
	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
	"strings"
	"testing"
)

func TestNativeRecords(t *testing.T) {
	t.Run("sqlite", func(t *testing.T) { nativeRecords(t, "sqlite", ":memory:") })
	t.Run("postgres", func(t *testing.T) { postgresContract(t, nativeRecords) })
}
func nativeRecords(t *testing.T, driver, dsn string) {
	var m app.Module
	if err := json.Unmarshal([]byte(`{"key":"sale","id":"saleId","storage":"relational","fields":{"price":{"type":"decimal","precision":20,"scale":2,"required":true},"code":{"type":"string","required":true},"active":{"type":"boolean"},"region":{"type":"enum","values":["A","B"]},"sold":{"type":"timestamp"},"customer":{"type":"ref","to":"customer"}},"indexes":[{"fields":{"code":1,"region":1},"options":{"unique":true}}]}`), &m); err != nil {
		t.Fatal(err)
	}
	db, err := store.Open(t.Context(), driver, dsn, []app.Module{m})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	row := app.Record{"saleId": "s1", "price": "9007199254740993.01", "code": "ABC", "region": "A", "active": false, "customer": "c1", "sold": "2026-03-01T12:00:00Z", "isArchived": false}
	save := func(id string, version int) error {
		return db.Transaction(t.Context(), func(tx app.Tx) error { return tx.Save("sale", id, version, row) })
	}
	if err := save("s1", 1); err == nil {
		t.Fatal("accepted missing foreign key")
	}
	if err := db.Transaction(t.Context(), func(tx app.Tx) error { return tx.Save("customer", "c1", 1, app.Record{"name": "customer"}) }); err != nil {
		t.Fatal(err)
	}
	if err := save("s1", 1); err != nil {
		t.Fatal(err)
	}
	if !errors.Is(save("s2", 1), app.ErrConflict) {
		t.Fatal("composite uniqueness")
	}
	var price, meta string
	if err := db.QueryRow("SELECT CAST(price AS TEXT) FROM kp_native_sale WHERE id='s1'").Scan(&price); err != nil || price != row["price"] {
		t.Fatal(err, price)
	}
	if err := db.QueryRow("SELECT data FROM kp_records WHERE id='s1'").Scan(&meta); err != nil || strings.Contains(meta, "ABC") || strings.Contains(meta, "900719") {
		t.Fatal("duplicate authoritative data", err)
	}
	if _, err := db.Exec("UPDATE kp_native_sale SET region='X'"); err == nil {
		t.Fatal("enum constraint")
	}
	if _, err := db.Exec("UPDATE kp_native_sale SET price='18.00'"); err != nil {
		t.Fatal(err)
	}
	err = db.Transaction(t.Context(), func(tx app.Tx) error {
		got, err := tx.Get("sale", "s1")
		if err != nil || got["price"] != "18.00" || got["active"] != false || got["sold"] == nil {
			return fmt.Errorf("incorrect loaded value %v %v", got, err)
		}
		seen := 0
		err = tx.Visit("sale", app.Query{Equal: map[string]string{"code": "ABC"}}, func(r app.Record) bool { seen++; return true })
		if err != nil || seen != 1 {
			return fmt.Errorf("native query %d %v", seen, err)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	row["region"] = "B"
	if err := save("s1", 2); err != nil {
		t.Fatal(err)
	}
	if !errors.Is(save("s1", 2), app.ErrConflict) {
		t.Fatal("stale")
	}
	if err := db.Transaction(t.Context(), func(tx app.Tx) error { return tx.Delete("sale", "s1", 2) }); err != nil {
		t.Fatal(err)
	}
}

func TestNativeJunction(t *testing.T) {
	suite := func(t *testing.T, driver, dsn string) {
		var m app.Module
		if err := json.Unmarshal([]byte(`{"key":"membership","id":"membershipId","storage":"relational","fields":{"person":{"type":"ref","to":"person","required":true},"team":{"type":"ref","to":"team","required":true}},"indexes":[{"fields":{"person":1,"team":1},"options":{"unique":true}}]}`), &m); err != nil {
			t.Fatal(err)
		}
		db, err := store.Open(t.Context(), driver, dsn, []app.Module{m})
		if err != nil {
			t.Fatal(err)
		}
		defer db.Close()
		edge := app.Record{"person": "p", "team": "t"}
		err = db.Transaction(t.Context(), func(tx app.Tx) error {
			for kind, id := range map[string]string{"person": "p", "team": "t"} {
				if err := tx.Save(kind, id, 1, app.Record{"name": "example"}); err != nil {
					return err
				}
			}
			return tx.Save("membership", "first", 1, edge)
		})
		if err != nil {
			t.Fatal(err)
		}
		err = db.Transaction(t.Context(), func(tx app.Tx) error { return tx.Save("membership", "second", 1, edge) })
		if !errors.Is(err, app.ErrConflict) {
			t.Fatal("duplicate edge", err)
		}
		var count int
		if err = db.QueryRow("SELECT count(*) FROM kp_native_membership WHERE kp_created IS NOT NULL AND kp_target_0='person' AND kp_target_1='team'").Scan(&count); err != nil || count != 1 {
			t.Fatal("generated fields", err, count)
		}
	}
	t.Run("sqlite", func(t *testing.T) { suite(t, "sqlite", ":memory:") })
	t.Run("postgres", func(t *testing.T) { postgresContract(t, suite) })
}
