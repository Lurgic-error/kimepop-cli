package store_test

import (
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"testing"
	"time"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/identity"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func TestTimedArchive(t *testing.T) {
	timedArchive(t, "sqlite", ":memory:")
	postgresContract(t, timedArchive)
}

func timedArchive(t *testing.T, driver, dsn string) {
	ctx := t.Context()
	var m app.Module
	m.Key, m.ID, m.Enterprise = "order", "orderId", true
	m.Authorize = func(actor app.Record, action string, row app.Record) bool { return row["branch"] == actor["branch"] }
	m.Validate = func(app.Record) error { return nil }
	m.Routes = []schema.Route{{Action: "find", Permission: "order:read"}, {Action: "archive", Permission: "order:archive", Event: "ORDER_ARCHIVED"}}
	db, err := store.Open(ctx, driver, dsn, []app.Module{m}, store.WithScope("north", "orders"), store.WithOutbox)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	now := time.Now().UTC()
	if err := db.Transaction(ctx, func(tx app.Tx) error {
		for _, id := range []string{"ready", "held", "private", "recent", "unverified"} {
			stamp := now.AddDate(0, 0, -31).Format(time.RFC3339Nano)
			row := app.Record{"orderId": id, "isArchived": false, "branch": "local", "version": 1, "createdAt": stamp, "lastModifiedAt": stamp}
			switch id {
			case "private":
				row["branch"] = "remote"
			case "recent":
				row["lastModifiedAt"] = now.Format(time.RFC3339Nano)
			case "unverified":
				row["createdAt"] = "unknown"
			}
			if err := tx.Save("order", id, 1, row); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err := db.ConfigureTenant(ctx, []byte(`{"tenant":"north","service":"orders","operator":"reviewer","reason":"CASE-01","state":"active","version":1,"holds":[{"module":"order","id":"held","reference":"CASE-18"}]}`)); err != nil {
		t.Fatal(err)
	}
	pub, _, _ := ed25519.GenerateKey(nil)
	keys, _ := json.Marshal(map[string]string{"key": base64.RawURLEncoding.EncodeToString(pub)})
	authority, err := identity.NewAuthority("issuer", "orders", "north", "retention", "worker", keys)
	if err != nil {
		t.Fatal(err)
	}
	svc := app.New(db, []app.Module{m}, app.Auth{Authority: authority})
	actor := app.Record{"userId": "worker", "principalType": "service", "tenantId": "north", "purpose": "retention", "branch": "local"}
	policy := app.ArchivePolicy{Service: "worker", Module: "order", Days: 30}
	grants := []string{"order:read", "order:archive", "retention:archive"}
	check := func(want int) {
		t.Helper()
		n, err := svc.ArchiveExpired(ctx, actor, grants, policy)
		if (err == nil) != (want >= 0) || err == nil && want != n {
			t.Fatal(n, err, want)
		}
	}
	actor["tenantId"] = "south"
	check(-1)
	actor["tenantId"] = "north"
	policy.Days = 0
	check(-1)
	policy.Days = 30
	grants = grants[:2]
	check(-1)
	grants = grants[:3]
	actor["userId"] = "other"
	check(-1)
	actor["userId"] = "worker"
	check(1)
	check(0)
	if err := db.Transaction(ctx, func(tx app.Tx) error {
		for _, id := range []string{"ready", "held", "private", "recent", "unverified"} {
			r, err := tx.Get("order", id)
			if err != nil {
				return err
			}
			if r["isArchived"] != (id == "ready") {
				t.Fatal("incorrect expiry", id)
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	var n int
	if err := db.QueryRow("SELECT count(*) FROM kp_audit WHERE module='order'").Scan(&n); err != nil || n != 1 {
		t.Fatal(n, err)
	}
	if err := db.QueryRow("SELECT count(*) FROM kp_outbox").Scan(&n); err != nil || n != 1 {
		t.Fatal(n, err)
	}
}
