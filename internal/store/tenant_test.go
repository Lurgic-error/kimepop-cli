package store_test

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func TestTenantLifecycle(t *testing.T) {
	tenantProfile(t, "sqlite", ":memory:")
	postgresContract(t, tenantProfile)
}

func tenantProfile(t *testing.T, driver, dsn string) {
	ctx := t.Context()
	db, err := store.Open(ctx, driver, dsn, nil, store.WithScope("north", "orders"), store.WithOutbox)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	op, ok := any(db).(interface {
		ConfigureTenant(context.Context, []byte) error
		TenantInfo(context.Context) (app.Record, error)
	})
	if !ok {
		t.Fatal("scoped configuration missing")
	}
	configure := func(tenant, state string, rev int, valid bool) {
		t.Helper()
		raw := fmt.Sprintf(`{"tenant":"%s","service":"orders","operator":"ops","reason":"CHANGE-48","state":"%s","version":%d,"displayName":"North","recordLimit":1,"retentionDays":90,"roles":{"viewer":["order:read"]}}`, tenant, state, rev)
		if err := op.ConfigureTenant(ctx, []byte(raw)); (err == nil) != valid {
			t.Fatal(driver, state, err)
		}
	}
	configure("west", "active", 1, false)
	configure("north", "active", 1, true)
	configure("north", "active", 1, false)
	save := func(id string) error {
		return db.Transaction(ctx, func(tx app.Tx) error { return tx.Save("order", id, 1, app.Record{"id": id, "version": 1}) })
	}
	if err = save("1"); err != nil {
		t.Fatal(err)
	}
	if err = save("2"); err == nil {
		t.Fatal("record quota bypass")
	}
	info, err := op.TenantInfo(ctx)
	raw, _ := json.Marshal(info)
	if err != nil || info["records"] != int64(1) || !strings.Contains(string(raw), "North") || !strings.Contains(string(raw), "order:read") {
		t.Fatal("missing usage or config", err)
	}
	if err = db.Transaction(ctx, func(tx app.Tx) error {
		return tx.(app.Outbox).Enqueue(app.Message{EventID: "evt", Name: "order", SchemaVersion: 1})
	}); err != nil {
		t.Fatal(err)
	}
	configure("north", "suspended", 2, true)
	blocked := func(tx app.Tx) error { t.Fatal("inactive tenant callback"); return nil }
	if db.Transaction(ctx, blocked) == nil || db.Consume(ctx, "reader", "test", blocked) == nil {
		t.Fatal("suspension ignored")
	}
	sent := false
	publish := func(ctx context.Context, m app.Message) error {
		if m.TenantID != "north" {
			t.Fatal("missing tenant")
		}
		sent = true
		return nil
	}
	if _, err = db.Deliver(ctx, time.Now(), publish); err == nil || sent {
		t.Fatal("suspended publication")
	}
	configure("north", "active", 3, true)
	if _, err = db.Deliver(ctx, time.Now(), publish); err != nil || !sent {
		t.Fatal("resume", err)
	}
	if err = db.Transaction(ctx, func(tx app.Tx) error {
		return tx.(app.Outbox).Enqueue(app.Message{EventID: "cross", SchemaVersion: 1, TenantID: "west"})
	}); err == nil {
		t.Fatal("cross tenant")
	}
	configure("north", "deactivated", 4, true)
	configure("north", "active", 5, false)
	if db.Transaction(ctx, blocked) == nil {
		t.Fatal("deactivation ignored")
	}
	var count int
	if err = db.QueryRowContext(ctx, "SELECT count(*) FROM kp_audit WHERE module='_kp_tenant'").Scan(&count); err != nil || count != 4 {
		t.Fatal("config audit", err, count)
	}
}
