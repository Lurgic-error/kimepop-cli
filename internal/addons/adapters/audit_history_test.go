package adapters

import (
	"errors"
	"reflect"
	"testing"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func TestDocumentAuditCapabilities(t *testing.T) {
	m := schema.Module{Spec: schema.Spec{AuditTrail: true}}
	for _, engine := range []string{"mysql", "mongodb", "oracle", "sqlserver", "postgres", "unknown"} {
		if (ValidateDocument(m, engine) == nil) != (engine == "mysql" || engine == "mongodb") {
			t.Errorf("wrong audit capability for %q", engine)
		}
	}
	if ValidateDocument(m) == nil {
		t.Fatal("history enabled without a trusted engine")
	}
	m.IAM = true
	if ValidateDocument(m, "mysql") == nil {
		t.Fatal("document IAM allowed")
	}
	m.IAM = false
	m.Files = true
	if ValidateDocument(m, "mongodb") != nil || ValidateDocument(m, "oracle") == nil {
		t.Fatal("file support requires a managed document transaction")
	}
}

func TestDocumentAuditHistory(t *testing.T) {
	repo := numberFixture(t)
	context := t.Context()
	event := func(e, id, module, action, stamp string) app.Event {
		return app.Event{EventID: e, ID: id, Module: module, EventName: action, OccurredAt: "2026-12-12T00:00:" + stamp + "Z", Version: 1, Entity: app.Record{"owner": "reviewer"}}
	}
	write := func(db SQL, events ...app.Event) {
		t.Helper()
		if err := db.Transaction(context, func(tx app.Tx) error {
			for _, e := range events {
				if err := tx.Audit(e); err != nil {
					return err
				}
			}
			return nil
		}); err != nil {
			t.Fatal(err)
		}
	}
	write(repo, event("older", "a", "invoice", "CREATED", "01"), event("z", "a", "invoice", "UPDATED", "01.2"),
		event("other", "other", "invoice", "UPDATED", "04"), event("skip", "a", "person", "UPDATED", "03"),
		event("b", "a", "invoice", "UPDATED", "01.2"))
	sibling := repo
	sibling.Scope = "different"
	write(sibling, event("foreign", "a", "invoice", "CREATED", "09"))
	abort := errors.New("abort")
	if err := repo.Transaction(context, func(tx app.Tx) error {
		if err := tx.Audit(event("failed", "a", "invoice", "UPDATED", "08")); err != nil {
			return err
		}
		return abort
	}); !errors.Is(err, abort) {
		t.Fatal(err)
	}
	read := func(filter string, limit int, want []string) {
		t.Helper()
		var ids []string
		err := repo.Transaction(context, func(tx app.Tx) error {
			reader, ok := tx.(app.HistoryReader)
			if !ok {
				return errors.New("missing document history reader")
			}
			return reader.History("invoice", "a", filter, func(e app.Event) bool {
				if e.Entity["owner"] != "reviewer" {
					t.Error("ownership snapshot missing")
				}
				ids = append(ids, e.EventID)
				return len(ids) < limit
			})
		})
		if err != nil || !reflect.DeepEqual(want, ids) {
			t.Fatalf("history %q = %v, want %v, error %v", filter, ids, want, err)
		}
	}
	read("", 10, []string{"z", "b", "older"})
	read("UPDATED", 1, []string{"z"})
	read("CREATED", 2, []string{"older"})
	read("MISSING", 1, nil)
	write(repo, event("invalid", "a", "invoice", "UPDATED", "invalid"))
	if err := repo.Transaction(context, func(tx app.Tx) error {
		reader, ok := tx.(app.HistoryReader)
		if !ok {
			return errors.New("history unavailable")
		}
		return reader.History("invoice", "a", "", func(app.Event) bool { t.Fatal("published incomplete history"); return false })
	}); err == nil {
		t.Fatal("invalid timestamp accepted")
	}
}
