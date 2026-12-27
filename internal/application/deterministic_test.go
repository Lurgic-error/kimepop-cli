package application

import (
	"testing"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func TestRecordSources(t *testing.T) {
	db := &memoryUnit{}
	m := Module{Authorize: func(Record, string, Record) bool { return true }, Validate: func(Record) error { return nil }}
	m.Key = "invoice"
	m.ID = "invoiceId"
	actor := Record{"userId": "author"}
	original := New(db, []Module{m}, Auth{})
	stamp := time.Date(2020, 3, 4, 5, 6, 7, 0, time.UTC)
	service := original.WithRecordSources(func() time.Time { return stamp }, func() string { return "sample123" })
	route := schema.Route{Action: "create", Event: "INVOICE_CREATED"}
	var meta Record
	row, err := service.write(db, m, route, actor, "", Record{}, &meta)
	if err != nil {
		t.Fatal(err)
	}
	if row[m.ID] != "sample123" || db.audit.ID != "sample123" || db.audit.OccurredAt != stamp.Format(time.RFC3339Nano) || row["createdAt"] != db.audit.OccurredAt {
		t.Fatal("record and audit sources diverged")
	}
	row, err = original.write(db, m, route, actor, "", Record{}, &meta)
	if err != nil || row[m.ID] == "sample123" || row["createdAt"] == stamp.Format(time.RFC3339Nano) {
		t.Fatal("source leaked to parent")
	}
	service = original.WithRecordSources(nil, func() string { return "" })
	if _, err = service.write(db, m, route, actor, "", Record{}, &meta); err == nil {
		t.Fatal("accepted blank identifier")
	}
}
