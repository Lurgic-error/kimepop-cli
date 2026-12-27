package store_test

import (
	"encoding/json"
	"errors"
	"testing"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func TestHybridRepository(t *testing.T) {
	t.Run("sqlite", func(t *testing.T) { projected(t, "sqlite", ":memory:") })
	t.Run("postgres", func(t *testing.T) { postgresContract(t, projected) })
}

func projected(t *testing.T, driver, dsn string) {
	var m app.Module
	if err := json.Unmarshal([]byte(`{"key":"sale","id":"saleId","storage":"hybrid","columns":["price","count","active","day","uid"],"fields":{"price":{"type":"decimal","precision":20,"scale":2,"required":true},"count":{"type":"integer"},"active":{"type":"boolean"},"day":{"type":"dateOnly"},"uid":{"type":"uuid"}}}`), &m); err != nil {
		t.Fatal(err)
	}
	db, err := store.Open(t.Context(), driver, dsn, []app.Module{m})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	row := app.Record{"saleId": "one", "active": true, "price": "9007199254740993.01", "count": 3, "day": "2026-12-16", "uid": "46d063fc-fbfb-4fd4-831e-147fab2f7734"}
	save := func(v int, stop error) error {
		return db.Transaction(t.Context(), func(tx app.Tx) error {
			if err := tx.Save("sale", "one", v, row); err != nil {
				return err
			}
			return stop
		})
	}
	if err := save(1, nil); err != nil {
		t.Fatal(err)
	}
	check := func(want string) {
		t.Helper()
		for _, table := range []string{"kp_entity_sale", "kp_view_sale"} {
			var amount, uid string
			var count int
			var active bool
			if err := db.QueryRow(`SELECT CAST(price AS TEXT),CAST(uid AS TEXT),"count",active FROM `+table+` WHERE id='one'`).Scan(&amount, &uid, &count, &active); err != nil || amount != want || uid != row["uid"] || count != 3 || !active {
				t.Fatal(table, amount, uid, count, active, err)
			}
		}
	}
	check("9007199254740993.01")
	row["price"] = "2.00"
	cancel := errors.New("cancel")
	if err := save(2, cancel); !errors.Is(err, cancel) {
		t.Fatal(err)
	}
	check("9007199254740993.01")
	if err := save(2, nil); err != nil {
		t.Fatal(err)
	}
	check("2.00")
	if err := db.Transaction(t.Context(), func(tx app.Tx) error { return tx.Delete("sale", "one", 2) }); err != nil {
		t.Fatal(err)
	}
	var n int
	if err := db.QueryRow("SELECT count(*) FROM kp_entity_sale").Scan(&n); err != nil || n != 0 {
		t.Fatal(n, err)
	}
}
