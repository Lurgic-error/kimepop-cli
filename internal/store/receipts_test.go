package store_test

import (
	"fmt"
	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
	"sync"
	"testing"
)

func TestConcurrentReceipts(t *testing.T) {
	suite := func(t *testing.T, driver, dsn string) {
		m := app.Module{Module: schema.Module{Key: "sale", ID: "saleId", Routes: []schema.Route{{Action: "find", Permission: "sale:read"}}, Spec: schema.Spec{IdempotencySeconds: 600, Fields: map[string]schema.Field{"name": {Type: "string", Required: true}}}}, Validate: func(app.Record) error { return nil }, Authorize: func(_ app.Record, _ string, r app.Record) bool { return r["name"] != "denied" }}
		mods := []app.Module{m}
		db, err := store.Open(t.Context(), driver, dsn, mods)
		if err != nil {
			t.Fatal(err)
		}
		defer db.Close()
		service := app.New(db, mods, app.Auth{})
		req := app.Request{Module: m, Route: schema.Route{Action: "create", Permission: "sale:create", Event: "SALE_CREATED"}, IdempotencyKey: "same", Grants: []string{"sale:read", "sale:create"}, Actor: app.Record{"userId": "one", "tenantId": "north"}, Items: []app.Record{{"name": "denied"}}}
		if _, _, err = service.Execute(t.Context(), req); err == nil {
			t.Fatal("denied request succeeded")
		}
		req.Items = []app.Record{{"name": "accepted"}}
		var wg sync.WaitGroup
		ids := make(chan string, 8)
		for range 8 {
			wg.Go(func() {
				data, _, err := service.Execute(t.Context(), req)
				if err != nil {
					t.Error(err)
					return
				}
				ids <- fmt.Sprint(data.(app.Record)["saleId"])
			})
		}
		wg.Wait()
		close(ids)
		first := <-ids
		for id := range ids {
			if first != id {
				t.Fatal("repeated mutation")
			}
		}
		for _, pair := range [][2]string{{"two", "north"}, {"one", "south"}} {
			req.Actor = app.Record{"userId": pair[0], "tenantId": pair[1]}
			data, _, err := service.Execute(t.Context(), req)
			if err != nil || data.(app.Record)["saleId"] == first {
				t.Fatal("cross-scope replay", err)
			}
		}
		for _, table := range []string{"kp_audit", "kp_records", "kp_receipts"} {
			var n int
			if err = db.QueryRow("select count(*) from " + table).Scan(&n); err != nil || n != 3 {
				t.Fatal(table, n, err)
			}
		}
		req.Grants = []string{"sale:create"}
		if _, _, err = service.Execute(t.Context(), req); err == nil {
			t.Fatal("replayed without read permission")
		}
	}
	t.Run("sqlite", func(t *testing.T) { suite(t, "sqlite", ":memory:") })
	t.Run("postgres", func(t *testing.T) { postgresContract(t, suite) })
}
