package store_test

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"strings"
	"testing"
	"time"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func TestPreservation(t *testing.T) {
	preservation(t, "sqlite", ":memory:")
	postgresContract(t, preservation)
}

func preservation(t *testing.T, driver, dsn string) {
	ctx := t.Context()
	var m app.Module
	m.Key, m.ID, m.Files = "order", "orderId", true
	db, err := store.Open(ctx, driver, dsn, []app.Module{m}, store.WithScope("north", "orders"), store.WithOutbox)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	configure := func(want bool, rev int, details string) {
		t.Helper()
		raw := fmt.Sprintf(`{"tenant":"north","service":"orders","operator":"support","reason":"CASE-01","state":"active","version":%d,%s}`, rev, details)
		if err := db.ConfigureTenant(ctx, []byte(raw)); (err == nil) != want {
			t.Fatal("policy change", rev, err)
		}
	}
	for _, bad := range []string{`"minimumRetentionDays":-1`, `"minimumRetentionDays":36501`, `"branding":{"primaryColor":"url(external)","logoAsset":"safe"}`, `"branding":{"primaryColor":"#005577","logoAsset":"../escape"}`} {
		configure(false, 1, bad)
	}
	configure(true, 1, `"minimumRetentionDays":10,"branding":{"primaryColor":"#005577","logoAsset":"northLogo"}`)
	info, err := db.TenantInfo(ctx)
	raw, _ := json.Marshal(info)
	if err != nil || !strings.Contains(string(raw), "northLogo") {
		t.Fatal("branding", err)
	}
	now := time.Now().UTC()
	old := now.Add(-11 * 24 * time.Hour).Format(time.RFC3339Nano)
	current := now.Format(time.RFC3339Nano)
	run := func(want bool, fn func(app.Tx) error) {
		t.Helper()
		if err := db.Transaction(ctx, fn); (err == nil) != want {
			t.Fatalf("%s success should be %v, err %v", driver, want, err)
		}
	}
	run(true, func(tx app.Tx) error {
		for id, date := range map[string]string{"old": old, "recent": current, "held": old, "malformed": "", "attached": old} {
			if err := tx.Save("order", id, 1, app.Record{"version": 1, "createdAt": date, "lastModifiedAt": date}); err != nil {
				return err
			}
		}
		files := tx.(app.FileRepository)
		if err := files.PutFile("order", "attached", app.FileInfo{ID: "f", CreatedAt: current}, []byte("test")); err != nil {
			return err
		}
		return files.PutFile("order", "held", app.FileInfo{ID: "f", CreatedAt: old}, []byte("test"))
	})
	erase := func(id string) func(app.Tx) error { return func(tx app.Tx) error { return tx.Delete("order", id, 1) } }
	run(true, erase("old"))
	for _, id := range []string{"recent", "malformed", "attached"} {
		run(false, erase(id))
	}
	run(false, func(tx app.Tx) error { return tx.(app.FileRepository).DeleteFile("order", "attached", "f") })
	place := `"holds":[{"module":"order","id":"held","reference":"CASE-18"}]`
	configure(false, 2, strings.Replace(place, "held", "missing", 1))
	configure(false, 2, strings.Replace(place, "order", "_kp_tenant", 1))
	configure(true, 2, place)
	configure(false, 3, `"displayName":"accidental omission"`)
	configure(false, 3, `"releaseHolds":["CASE-18"]`)
	run(false, erase("held"))
	run(false, func(tx app.Tx) error { return tx.Save("order", "held", 2, app.Record{"version": 2}) })
	run(false, func(tx app.Tx) error { return tx.SaveCopies("order", "held", 1, app.Record{"version": 1}) })
	run(false, func(tx app.Tx) error { return tx.(app.FileRepository).DeleteFile("order", "held", "f") })
	run(false, func(tx app.Tx) error {
		return tx.(app.FileRepository).PutFile("order", "held", app.FileInfo{ID: "other"}, []byte("test"))
	})
	if err := db.ConfigureTenant(ctx, []byte(`{"tenant":"north","service":"orders","operator":"legal","reason":"RELEASE-18","state":"active","version":3,"releaseHolds":["CASE-18"]}`)); err != nil {
		t.Fatal("release", err)
	}
	run(true, erase("held"))
	var n int
	if err := db.QueryRowContext(ctx, "SELECT count(*) FROM kp_audit WHERE module='_kp_tenant' AND CAST(event AS TEXT) LIKE '%CASE-18%'").Scan(&n); err != nil || n != 2 {
		t.Fatal("hold audit", err, n)
	}
}

func TestMinimumWithoutFiles(t *testing.T) {
	ctx := t.Context()
	db, err := store.Open(ctx, "sqlite", ":memory:", nil, store.WithScope("north", "orders"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := db.ConfigureTenant(ctx, []byte(`{"tenant":"north","service":"orders","operator":"support","reason":"CASE-01","state":"active","version":1,"minimumRetentionDays":10}`)); err != nil {
		t.Fatal(err)
	}
	if err := db.Transaction(ctx, func(tx app.Tx) error {
		if err := tx.Save("order", "past", 1, app.Record{"createdAt": "2024-01-01T00:00:00Z", "version": 1}); err != nil {
			return err
		}
		return tx.Delete("order", "past", 1)
	}); err != nil {
		t.Fatal(err)
	}
}

// A tenant preservation decision takes effect even after a download started.
// A new check reads the committed tenant profile in the same unit as the row.
func TestHoldStopsGrantedDocument(t *testing.T) {
	ctx := t.Context()
	var m app.Module
	m.Key, m.ID, m.Files = "order", "orderId", true
	m.Release = &schema.FileRelease{Field: "proof", Version: 1, Granted: "issued", Minutes: 60}
	m.WorkflowPolicy = &schema.WorkflowPolicy{Version: 1}
	m.Routes = []schema.Route{{Action: "find", Permission: "order:read"}, {Action: "downloadFile", Permission: "order:download"}}
	m.Authorize = func(app.Record, string, app.Record) bool { return true }
	db, err := store.Open(ctx, "sqlite", ":memory:", []app.Module{m}, store.WithScope("north", "orders"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	digest := func(v any) string {
		raw, err := json.Marshal(v)
		if err != nil {
			t.Fatal(err)
		}
		return fmt.Sprintf("%x", sha256.Sum256(raw))
	}
	proof := app.Record{"fileId": "doc", "sha256": "original"}
	owner := app.Record{"userId": "author"}
	workflow := app.Record{"enteredAt": time.Now().UTC(), "fingerprint": digest(m.WorkflowPolicy), "release": digest([]any{m.Release, proof, "case1"})}
	row := app.Record{"orderId": "case1", "version": 1, "createdBy": owner, "proof": proof, "status": "issued", "metadata": app.Record{"workflow": workflow}}
	if err = db.Transaction(ctx, func(tx app.Tx) error { return tx.Save(m.Key, "case1", 1, row) }); err != nil {
		t.Fatal(err)
	}
	service := app.New(db, []app.Module{m}, app.Auth{})
	req := app.Request{Module: m, Route: m.Routes[1], Actor: owner, Grants: []string{"order:read", "order:download"}, ID: "case1", Attachment: app.Attachment{Info: app.FileInfo{ID: "doc"}}}
	version, err := service.CheckRelease(ctx, req, 0)
	if err != nil || version != 1 {
		t.Fatal("initial release", err)
	}
	configure := func(raw string) {
		t.Helper()
		if err := db.ConfigureTenant(ctx, []byte(raw)); err != nil {
			t.Fatal(err)
		}
	}
	configure(`{"tenant":"north","service":"orders","operator":"custodian","reason":"CASE-18","state":"active","version":1,"holds":[{"module":"order","id":"case1","reference":"CASE-18"}]}`)
	for _, v := range []int{version, 0} {
		if _, err := service.CheckRelease(ctx, req, v); err == nil {
			t.Error("held release allowed", v)
		}
	}
	configure(`{"tenant":"north","service":"orders","operator":"reviewer","reason":"CASE-19","state":"active","version":2,"releaseHolds":["CASE-18"]}`)
	if _, err := service.CheckRelease(ctx, req, 0); err != nil {
		t.Fatal("independent release", err)
	}
}
