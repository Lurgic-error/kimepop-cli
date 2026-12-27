package application

import (
	"errors"
	"reflect"
	"testing"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

// Node e2e, generated references and custom actions. Protected bookkeeping
// cannot be supplied via hook changes, including nested mutable snapshots.
func TestNodeRecordAction(t *testing.T) {
	type fields = map[string]schema.Field
	m := Module{Validate: func(Record) error { return nil }, Apply: func(string, Record, Record, Record) error { return nil }, Authorize: func(Record, string, Record) bool { return true }}
	m.Key = "invoice"
	m.ID = "invoiceId"
	m.Fields = fields{"date": {Type: "date"}, "note": {Type: "string"}, "amount": {Type: "number"}, "agent": {Type: "actor"}, "locked": {Type: "string", Immutable: true}, "password": {Type: "string", InputOnly: true}, "owner": {Type: "ref", To: "person", Copy: map[string]string{"label": "name"}}, "label": {Type: "string", Internal: true}}
	m.Transitions = map[string][]string{"draft": {"approved", "declined"}}
	m.CustomActions = map[string]schema.Action{"review": {Target: "record", From: []string{"draft"}, To: []string{"approved", "declined"}, Set: Record{"date": "now", "agent": "actor", "amount": "input.amount", "note": Record{"literal": "ok"}}, Input: fields{"amount": {Type: "number", Required: true}, "reason": {Type: "string"}}}}
	for _, tc := range []struct {
		name, status, key string
		input             Record
		ok                bool
	}{
		{"approve", "approved", "", Record{"amount": "23", "reason": " reviewed "}, true},
		{"decline", "declined", "", Record{"amount": "23"}, true},
		{"missing status", "", "", Record{"amount": 23.0}, false},
		{"invalid status", "other", "", Record{"amount": 23.0}, false},
		{"missing input", "approved", "", Record{}, false},
		{"unknown field", "approved", "", Record{"amount": 23.0, "extra": 1}, false},
		{"protected status", "approved", "status", Record{"amount": 23.0}, false},
		{"archive", "approved", "isArchived", Record{"amount": 23.0}, false},
		{"immutable", "approved", "locked", Record{"amount": 23.0}, false},
		{"input only", "approved", "password", Record{"amount": 23.0}, false},
		{"derived", "approved", "label", Record{"amount": 23.0}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			db := &memoryUnit{record: Record{"invoiceId": "i1", "version": 1, "status": "draft", "createdBy": Record{"userId": "maker"}}}
			m.Hooks = map[string]ActionHook{"review": func(c *ActionContext) error {
				c.Status = tc.status
				c.Record["createdBy"].(Record)["userId"] = "spoof"
				if tc.key != "" {
					c.Changes[tc.key] = "bad"
				}
				return nil
			}}
			data, _, err := New(db, []Module{m}, Auth{}).Execute(t.Context(), Request{Module: m, Route: schema.Route{Action: "review", Event: "INVOICE_REVIEWED"}, Actor: Record{"userId": "reviewer"}, ID: "i1", Items: []Record{tc.input}})
			if (err == nil) != tc.ok {
				t.Fatalf("got %v", err)
			}
			if db.record["createdBy"].(Record)["userId"] != "maker" {
				t.Error("hook modified stored actor")
			}
			if !tc.ok {
				if db.saved != 0 {
					t.Fatal("saved after rejection")
				}
				return
			}
			r := data.(Record)
			if r["note"] != "ok" || r["amount"] != 23.0 || r["status"] != tc.status || r["agent"].(Record)["userId"] != "reviewer" || db.audit.EventName != "INVOICE_REVIEWED" {
				t.Error("lost action change")
			}
			if _, err := time.Parse(time.RFC3339Nano, text(r, "date")); err != nil {
				t.Fatal(err)
			}
			if tc.name == "approve" && db.audit.Reason != "reviewed" {
				t.Error("missing reason")
			}
			if tc.input["amount"] != "23" {
				t.Error("mutated caller input")
			}
		})
	}
}

func TestNodeActionDependencies(t *testing.T) {
	db := &memoryUnit{record: Record{"version": 1, "name": "record", "hidden": "secret", "isArchived": false}}
	m := Module{Authorize: func(actor Record, _ string, r Record) bool { return actor["userId"] == "reader" }}
	m.Key = "client"
	m.Fields = map[string]schema.Field{"name": {Type: "string"}, "hidden": {Type: "string", InputOnly: true}}
	m.Routes = []schema.Route{{Action: "find", Method: "GET"}, {Action: "create", Method: "POST"}}
	q := Module{Authorize: func(Record, string, Record) bool { return true }}
	q.Key = "sale"
	q.CustomActions = map[string]schema.Action{"report": {Target: "query", Uses: []string{"client"}}}
	q.Hooks = map[string]ActionHook{"report": func(c *ActionContext) error {
		if _, err := c.Find("other", "id"); !errors.Is(err, forbidden) {
			t.Error("undeclared dependency")
		}
		if _, err := c.Call("client", "create", "", nil); !errors.Is(err, forbidden) {
			t.Error("query wrote")
		}
		if _, err := c.Call("client", "absent", "", nil); !errors.Is(err, forbidden) {
			t.Error("unknown action")
		}
		if _, err := c.List("client", map[string]string{"hidden": "a"}); err == nil {
			t.Error("protected filter")
		}
		r, err := c.Call("client", "find", "id", nil)
		if err != nil {
			return err
		}
		list, err := c.List("client", map[string]string{"name": "record"})
		if err != nil || len(list) != 1 || !reflect.DeepEqual(r, list[0]) || list[0]["hidden"] != nil {
			t.Error("bad list projection")
		}
		c.Data = r
		c.Meta = Record{"total": 1}
		return nil
	}}
	run := func(id string) error {
		data, meta, err := New(db, []Module{m, q}, Auth{}).Execute(t.Context(), Request{Actor: Record{"userId": id}, Module: q, Route: schema.Route{Action: "report"}, Items: []Record{{}}})
		if err == nil && (data.(Record)["name"] != "record" || meta["total"] != 1 || db.saved != 0) {
			t.Error("query result")
		}
		return err
	}
	if err := run("reader"); err != nil {
		t.Fatal(err)
	}
	if err := run("other"); !errors.Is(err, forbidden) {
		t.Error("read ignored policy")
	}
	q.Hooks["report"] = func(c *ActionContext) error {
		c.Actor["userId"] = "reader"
		_, err := c.Find("client", "id")
		if err == nil {
			return errors.New("impersonation")
		}
		return err
	}
	if err := run("other"); !errors.Is(err, forbidden) {
		t.Error("hook could replace actor")
	}
	db.record["isArchived"] = true
	if err := run("reader"); !errors.Is(err, ErrNotFound) {
		t.Error("read archived")
	}
}
