package store_test

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

// This contract runs against both SQL engines, including two concurrent relays.
func deliveryContract(t *testing.T, driver, dsn string) {
	ctx := t.Context()
	db, err := store.Open(ctx, driver, dsn, nil, store.WithOutbox)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	m := app.Module{Authorize: func(app.Record, string, app.Record) bool { return true }, Validate: func(app.Record) error { return nil }}
	m.ID = "invoiceId"
	m.Key = "invoice"
	m.Fields = map[string]schema.Field{"note": {Type: "string", Required: true}}
	svc := app.New(db, []app.Module{m}, app.Auth{})
	create := func(items ...app.Record) error {
		_, _, err := svc.Execute(ctx, app.Request{Module: m, Route: schema.Route{Action: "create", Event: "INVOICE_CREATED", Bulk: len(items) > 1}, Actor: app.Record{"userId": "u", "email": "private@example.org"}, Items: items})
		return err
	}
	count := func(table string, want int) {
		t.Helper()
		var n int
		if err := db.QueryRow("SELECT count(*) FROM " + table).Scan(&n); err != nil || n != want {
			t.Fatalf("%s: got %d want %d err %v", table, n, want, err)
		}
	}
	item := app.Record{"note": "private memo"}
	if create(item, app.Record{}) == nil {
		t.Fatal("invalid bulk accepted")
	}
	count("kp_outbox", 0)
	if err := create(item); err != nil {
		t.Fatal(err)
	}
	count("kp_outbox", 1)
	now := time.Now().UTC()
	var first app.Message
	offline := errors.New("offline")
	fail := func(_ context.Context, msg app.Message) error { first = msg; return offline }
	if sent, err := db.Deliver(ctx, now, fail); sent || !errors.Is(err, offline) {
		t.Fatal(sent, err)
	}
	body, _ := json.Marshal(first)
	if first.EventID == "" || first.Name != "INVOICE_CREATED" || first.SchemaVersion != 1 || first.ID == "" || strings.Contains(string(body), "private") {
		t.Fatal("unsafe or incomplete integration message")
	}
	if sent, err := db.Deliver(ctx, now, fail); sent || err != nil {
		t.Fatal("ignored retry delay")
	}
	var effects atomic.Int32
	publish := func(ctx context.Context, msg app.Message) error {
		if msg.EventID != first.EventID {
			t.Error("retry changed identity")
		}
		return db.Consume(ctx, "ledger", msg.EventID, func(tx app.Tx) error {
			effects.Add(1)
			return tx.Save("receipt", msg.EventID, 1, app.Record{"version": 1})
		})
	}
	if err := db.Consume(ctx, "ledger", first.EventID, func(tx app.Tx) error { return offline }); !errors.Is(err, offline) {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	var delivered atomic.Int32
	for range 2 {
		wg.Go(func() {
			sent, err := db.Deliver(ctx, now.Add(time.Minute), publish)
			if err != nil {
				t.Error(err)
			}
			if sent {
				delivered.Add(1)
			}
		})
	}
	wg.Wait()
	if err := publish(ctx, first); err != nil || effects.Load() != 1 || delivered.Load() != 1 {
		t.Fatal("duplicate consumption", effects.Load(), delivered.Load(), err)
	}
	count("kp_outbox", 0)
	if err := create(item); err != nil {
		t.Fatal(err)
	}
	for i := range store.MaxAttempts {
		if _, err := db.Deliver(ctx, now.Add(time.Duration(i+1)*time.Hour), fail); !errors.Is(err, offline) {
			t.Fatal("lost retry", i, err)
		}
	}
	if sent, err := db.Deliver(ctx, now.Add(24*time.Hour), fail); sent || err != nil {
		t.Fatal("retry after quarantine")
	}
	if err := db.Requeue(ctx, first.EventID); err != nil {
		t.Fatal(err)
	}
	if sent, err := db.Deliver(ctx, now.Add(24*time.Hour), publish); !sent || err != nil {
		t.Fatal("replay", err)
	}
	count("kp_outbox", 0)
	// The database must roll back both business and audit rows if staging fails.
	count("kp_audit", 2)
	if _, err := db.Exec("DROP TABLE kp_outbox"); err != nil {
		t.Fatal(err)
	}
	if create(item) == nil {
		t.Fatal("committed without outbox")
	}
	count("kp_audit", 2)
	count("kp_records", 4)
}
