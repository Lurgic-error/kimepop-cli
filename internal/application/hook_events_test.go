package application

import (
	"errors"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"slices"
	"testing"
)

func TestNodeHookEvents(t *testing.T) {
	for _, target := range []string{"record", "collection"} {
		for _, scenario := range []string{"success", "unnamed", "failed hook", "failed commit"} {
			t.Run(target+"/"+scenario, func(t *testing.T) {
				db := &memoryUnit{record: Record{"version": 2, "status": "draft", "invoiceId": "i1"}}
				var events []Event
				m := Module{OnEvent: func(e Event) { events = append(events, e) }, Authorize: func(Record, string, Record) bool { return true }, Apply: func(string, Record, Record, Record) error { return nil }, Validate: func(Record) error { return nil }}
				m.Key = "invoice"
				m.ID = "invoiceId"
				m.Routes = []schema.Route{{Action: "close", Event: "INVOICE_CLOSED", Method: "PATCH"}, {Action: "issue", Event: "INVOICE_ISSUED", Method: "POST"}}
				m.CustomActions = map[string]schema.Action{"close": {Target: target}, "issue": {Target: "collection"}}
				m.Hooks = map[string]ActionHook{"close": func(c *ActionContext) error {
					c.Data = Record{"closed": true}
					c.Meta = Record{"count": 1}
					c.Events = []HookEvent{{Name: "INVOICE_NOTIFIED", Metadata: Record{"n": 1}}, {Name: "INVOICE_RELEASED", Entity: Record{"invoiceId": "i2"}}}
					switch scenario {
					case "unnamed":
						c.Events[1].Name = ""
						return nil
					case "failed hook":
						return errors.New("rejected")
					case "failed commit":
						db.commitErr = errors.New("rollback")
					}
					_, err := c.Call("invoice", "issue", "", Record{})
					if len(events) > 0 {
						t.Fatal("published before commit")
					}
					return err
				}}
				data, meta, err := New(db, []Module{m}, Auth{}).Execute(WithCorrelationID(t.Context(), "trace"), Request{Module: m, Route: m.Routes[0], Actor: Record{"userId": "reviewer"}, ID: "i1", Items: []Record{{}}})
				if scenario != "success" {
					if err == nil || len(events) != 0 || scenario == "unnamed" && (db.saved != 0 || db.audit.EventName != "") {
						t.Fatal("committed or published a failed command")
					}
					return
				}
				if err != nil || meta["count"] != 1 || target == "collection" && data.(Record)["closed"] != true {
					t.Fatal("result or metadata lost", err)
				}
				var got []string
				for _, e := range events {
					got = append(got, e.EventName)
					if e.CorrelationID != "trace" || e.Actor["userId"] != "reviewer" {
						t.Error("lost event context")
					}
				}
				if !slices.Equal(got, []string{"INVOICE_CLOSED", "INVOICE_NOTIFIED", "INVOICE_RELEASED", "INVOICE_ISSUED"}) {
					t.Fatal(got)
				}
				if db.audit.EventName != "INVOICE_CLOSED" || events[0].Metadata["count"] != 1.0 || events[1].Metadata["n"] != 1.0 || events[2].Entity["invoiceId"] != "i2" {
					t.Error("audit or event payload")
				}
				if target == "record" && (events[1].Entity["invoiceId"] != "i1" || events[1].Entity["version"] != 3.0) || target == "collection" && events[1].Entity != nil {
					t.Error("incorrect default entity")
				}
			})
		}
	}
}

func TestNodeDeclaredHookAudit(t *testing.T) {
	db := &memoryUnit{}
	m := Module{Authorize: func(Record, string, Record) bool { return true }}
	m.Key = "invoice"
	m.CustomActions = map[string]schema.Action{"close": {Target: "collection"}}
	m.Routes = []schema.Route{{Action: "close", Method: "POST", Event: "INVOICE_CLOSED"}}
	m.Hooks = map[string]ActionHook{"close": func(c *ActionContext) error {
		c.Events = []HookEvent{{Name: "SALE_RELEASED", Entity: Record{"saleId": "s", "version": 2, "transient": "omit"}}}
		return nil
	}}
	var target Module
	target.Key = "sale"
	target.ID = "saleId"
	target.Fields = map[string]schema.Field{"transient": {InputOnly: true}}
	target.Routes = []schema.Route{{Event: "SALE_RELEASED"}}
	count := 0
	if err := target.Subscribe("SALE_RELEASED", func(e Event) {
		count++
		if e.ID != "s" || e.Entity["transient"] != nil {
			t.Error("unsafe payload")
		}
	}); err != nil {
		t.Fatal(err)
	}
	_, _, err := New(db, []Module{m, target}, Auth{}).Execute(t.Context(), Request{Module: m, Route: m.Routes[0], Actor: Record{"userId": "u"}, Items: []Record{{}}})
	if err != nil || count != 1 || db.audit.EventName != "SALE_RELEASED" || db.audit.Module != "sale" || db.audit.Version != 2 || db.audit.Entity["transient"] != nil {
		t.Fatal("missing declared audit or projection", err)
	}
}
