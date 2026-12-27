package adapters

import (
	"errors"
	"strings"
	"sync"
	"testing"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func TestDocumentReplayCapability(t *testing.T) {
	for _, spec := range []schema.Spec{
		{IdempotencySeconds: 300},
		{CustomActions: map[string]schema.Action{"rename": {Target: "record", ReplaySeconds: 60}}},
	} {
		for _, driver := range []string{"mysql", "mongodb", "postgres", "sqlserver", "oracle", ""} {
			err := ValidateDocument(schema.Module{Spec: spec, Key: "sale"}, driver)
			if (err == nil) != (driver == "mysql" || driver == "mongodb") {
				t.Fatalf("wrong replay support on %q: %v", driver, err)
			}
		}
		if ValidateDocument(schema.Module{Spec: spec, Key: "users", IAM: true}, "mysql") == nil {
			t.Fatal("accepted replay of an IAM operation")
		}
	}
}

func TestDocumentReceiptLifecycle(t *testing.T) {
	db := numberFixture(t)
	var readOnly app.Reader
	if err := db.Preview(t.Context(), func(r app.Reader) error { readOnly = r; return nil }); err != nil {
		t.Fatal(err)
	}
	if _, ok := readOnly.(app.Receipts); ok {
		t.Fatal("the inspector has a mutation port")
	}
	token := app.Tag("a private key")
	first := app.Receipt{Fingerprint: app.Tag("first"), ID: "entry", Tag: app.Tag("row")}
	second := app.Receipt{Fingerprint: app.Tag("second"), ID: "another", Tag: app.Tag("next")}
	abort := errors.New("rollback")
	with := func(repo SQL, operation func(app.Receipts) error) error {
		return repo.Transaction(t.Context(), func(tx app.Tx) error {
			receipts, ok := tx.(app.Receipts)
			if !ok {
				return errors.New("no transaction receipt port")
			}
			return operation(receipts)
		})
	}
	claim := func(now int64, expected app.Receipt, fresh bool, outcome error) func(app.Receipts) error {
		return func(r app.Receipts) error {
			saved, created, err := r.Claim(token, expected.Fingerprint, now, now+60)
			if err != nil {
				return err
			}
			if created != fresh || !fresh && saved != expected {
				t.Fatal("unexpected receipt state")
			}
			if created {
				mismatch := expected
				mismatch.Fingerprint = app.Tag("conflict")
				if r.Complete(token, mismatch) == nil {
					t.Fatal("completed a different request")
				}
				if err := r.Complete(token, expected); err != nil {
					return err
				}
				if r.Complete(token, expected) == nil {
					t.Fatal("overwrote completed receipt")
				}
			}
			return outcome
		}
	}
	if err := with(db, claim(10, first, true, abort)); !errors.Is(err, abort) {
		t.Fatal(err)
	}
	for _, op := range []func(app.Receipts) error{
		claim(10, first, true, nil), claim(69, first, false, nil),
		claim(70, second, true, nil), claim(71, second, false, nil),
	} {
		if err := with(db, op); err != nil {
			t.Fatal(err)
		}
	}
	other := db
	other.Scope = "another"
	if err := with(other, claim(10, first, true, nil)); err != nil {
		t.Fatal(err)
	}
}

func TestDocumentReplayAtomicity(t *testing.T) {
	db := numberFixture(t)
	m := app.Module{
		Module: schema.Module{Key: "sale", ID: "saleId", Routes: []schema.Route{{Action: "find", Permission: "sale:read"}},
			Spec: schema.Spec{IdempotencySeconds: 600, Fields: map[string]schema.Field{"name": {Type: "string", Required: true}}}},
		Validate:  func(app.Record) error { return nil },
		Authorize: func(_ app.Record, _ string, row app.Record) bool { return row["name"] != "denied" },
	}
	svc := app.New(db, []app.Module{m}, app.Auth{})
	req := app.Request{
		Module: m, Route: schema.Route{Action: "create", Permission: "sale:create", Event: "SALE_CREATED"},
		IdempotencyKey: "private-key-example", Grants: []string{"sale:create", "sale:read"},
		Actor: app.Record{"userId": "test", "tenantId": "one"}, Items: []app.Record{{"name": "denied"}},
	}
	if _, _, err := svc.Execute(t.Context(), req); err == nil {
		t.Fatal("denied create returned a result")
	}
	req.Items = []app.Record{{"name": "public example"}}
	var wg sync.WaitGroup
	ids := make(chan string, 6)
	for range 6 {
		wg.Go(func() {
			result, _, err := svc.Execute(t.Context(), req)
			if err != nil {
				t.Error(err)
				return
			}
			ids <- result.(app.Record)["saleId"].(string)
		})
	}
	wg.Wait()
	close(ids)
	first := <-ids
	if first == "" {
		t.Fatal("no committed result")
	}
	for id := range ids {
		if first != id {
			t.Fatal("duplicate create")
		}
	}
	conflict := req
	conflict.Items = []app.Record{{"name": "different"}}
	if _, _, err := svc.Execute(t.Context(), conflict); !errors.Is(err, app.ErrConflict) {
		t.Fatalf("changed request returned %v", err)
	}
	for _, permission := range []string{"sale:create", "sale:read"} {
		limited := req
		limited.Grants = []string{permission}
		if _, _, err := svc.Execute(t.Context(), limited); err == nil {
			t.Fatal("replay without both grants")
		}
	}
	for _, pair := range [][2]string{{"other", "one"}, {"test", "two"}} {
		isolated := req
		isolated.Actor = app.Record{"userId": pair[0], "tenantId": pair[1]}
		out, _, err := svc.Execute(t.Context(), isolated)
		if err != nil || out.(app.Record)["saleId"] == first {
			t.Fatal("crossed request scope", err)
		}
	}
	rows, err := db.DB.Query("SELECT bucket, payload FROM kp_documents")
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var records, events, receipts int
	for rows.Next() {
		var bucket, raw string
		if err := rows.Scan(&bucket, &raw); err != nil {
			t.Fatal(err)
		}
		if strings.Contains(raw, "private-key-example") {
			t.Fatal("raw key in storage")
		}
		switch bucket {
		case key("record", db.Scope, "sale"):
			records++
		case key("audit", db.Scope):
			events++
		default:
			if strings.Contains(raw, "public example") || strings.Contains(raw, "denied") {
				t.Fatal("request or response persisted in receipt")
			}
			receipts++
		}
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	if records != 3 || events != 3 || receipts != 3 {
		t.Fatalf("%d records, %d events, %d receipts", records, events, receipts)
	}
}
