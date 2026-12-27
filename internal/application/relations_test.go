package application_test

import (
	"context"
	"errors"
	"testing"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

type measuredRepository struct {
	app.Repository
	gets, visits int
}
type measuredTx struct {
	app.Tx
	counts *measuredRepository
}

func (r *measuredRepository) Transaction(ctx context.Context, fn func(app.Tx) error) error {
	return r.Repository.Transaction(ctx, func(tx app.Tx) error { return fn(measuredTx{tx, r}) })
}
func (tx measuredTx) Get(key, id string) (record, error) { tx.counts.gets++; return tx.Tx.Get(key, id) }
func (tx measuredTx) Visit(key string, q app.Query, yield func(record) bool) error {
	tx.counts.visits++
	return tx.Tx.Visit(key, q, yield)
}

func TestNodeRelations(t *testing.T) {
	ctx := t.Context()
	db, err := store.Open(ctx, "sqlite", ":memory:", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	repo := &measuredRepository{Repository: db}
	var events []app.Event
	module := func(key string, fields map[string]schema.Field) app.Module {
		m := app.Module{Authorize: func(record, string, record) bool { return true }, Validate: func(record) error { return nil }, OnEvent: func(e app.Event) { events = append(events, e) }}
		m.Key = key
		m.ID = key + "Id"
		m.Fields = fields
		m.Display = []string{"name"}
		return m
	}
	client := module("client", map[string]schema.Field{"name": {Type: "string", Required: true}, "region": {Type: "string"}})
	client.Statuses = []string{"active", "disabled", "archived"}
	client.InitialStatus = "active"
	reference := func(copy string) schema.Field {
		return schema.Field{Type: "ref", To: "client", Copy: map[string]string{copy: "name"}, Mode: "sync", OnArchive: "restrict", Status: []string{"active"}}
	}
	invoice := module("invoice", map[string]schema.Field{"name": {Type: "string"}, "client": reference("clientName"), "reviewer": reference("reviewerName"), "clientName": {Type: "string", Internal: true}, "reviewerName": {Type: "string", Internal: true}, "region": {Type: "string"}, "contacts": {Type: "ref", To: "client", Within: "region", Array: true}})
	service := app.New(repo, []app.Module{client, invoice}, app.Auth{})
	execute := func(m app.Module, action, id string, wantErr bool, items ...record) any {
		t.Helper()
		data, _, err := service.Execute(ctx, app.Request{Actor: record{"userId": "u"}, Module: m, Route: schema.Route{Action: action, Event: action, Bulk: len(items) > 1}, Items: items, ID: id})
		if wantErr != (err != nil) {
			t.Fatalf("%s.%s error %v want failure %v", m.Key, action, err, wantErr)
		}
		if err != nil {
			var p app.Problem
			if !errors.As(err, &p) {
				t.Fatalf("unexpected %v", err)
			}
		}
		return data
	}
	makeClient := func(name string) string {
		return execute(client, "create", "", false, record{"name": name, "region": "north"}).(record)["clientId"].(string)
	}
	a, b := makeClient("first"), makeClient("second")
	repo.gets, repo.visits = 0, 0
	rows := execute(invoice, "create", "", false, record{"client": a, "reviewer": b, "region": "north", "contacts": []any{a, b}}, record{"client": a, "reviewer": a}).([]record)
	if repo.gets != 0 || repo.visits != 1 {
		t.Errorf("batch: got %d Get and %d Visit, want one Visit per target", repo.gets, repo.visits)
	}
	id := rows[0]["invoiceId"].(string)
	if rows[0]["clientName"] != "first" || rows[0]["reviewerName"] != "second" {
		t.Fatal("missing copies")
	}
	execute(invoice, "create", "", true, record{"client": a}, record{"client": "absent"})
	execute(invoice, "create", "", true, record{"client": 7})
	execute(invoice, "create", "", true, record{"clientName": "fake"})
	execute(invoice, "update", id, true, record{"region": "south"})
	execute(client, "archive", a, true, record{"reason": "old"})
	before := len(events)
	execute(client, "update", a, false, record{"name": "revised"})
	if len(events) != before+3 {
		t.Fatalf("duplicate sync for same referrer: %d", len(events)-before)
	}
	saved := execute(invoice, "update", id, false, record{"version": 1, "name": "unrelated"}).(record)
	if saved["clientName"] != "revised" || saved["reviewerName"] != "second" || saved["version"] != 2 {
		t.Error("sync lost or advanced revision")
	}
	execute(invoice, "update", id, false, record{"client": nil})
	execute(client, "update", b, false, record{"name": "revised"})
	execute(invoice, "update", id, false, record{"client": b})
	execute(client, "update", a, false, record{"name": "old source"})
	execute(client, "update", b, false, record{"name": "current"})
	saved = execute(invoice, "find", id, false).(record)
	if saved["clientName"] != "current" || saved["reviewerName"] != "current" || saved["_copyVersions"] != nil {
		t.Error("wrong sources after reassignment")
	}
	execute(client, "changeStatus", b, false, record{"status": "disabled"})
	execute(invoice, "create", "", true, record{"client": b})
	execute(invoice, "update", id, false, record{"contacts": []any{a}})
	for _, row := range rows {
		execute(invoice, "archive", row["invoiceId"].(string), false, record{"reason": "old"})
	}
	execute(client, "archive", a, false, record{"reason": "old"})
	execute(invoice, "create", "", true, record{"client": a})
	execute(client, "delete", a, true, record{"reason": "old"})
	for _, row := range rows {
		execute(invoice, "delete", row["invoiceId"].(string), false, record{"reason": "old"})
	}
	execute(client, "delete", a, false, record{"reason": "old"})
}

func TestNodeReferenceActions(t *testing.T) {
	db, err := store.Open(t.Context(), "sqlite", ":memory:", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	m := app.Module{Authorize: func(record, string, record) bool { return true }, Validate: func(record) error { return nil }, Apply: func(string, record, record, record) error { return nil }}
	m.Key, m.ID, m.Prefix = "team", "teamId", "TEAM"
	m.Fields = map[string]schema.Field{"name": {Type: "string"}, "parent_team": {Type: "ref", To: "team", Mode: "sync", Copy: map[string]string{"parent_name": "name"}}, "parent_name": {Type: "string", Internal: true}}
	m.CustomActions = map[string]schema.Action{"assign": {Target: "record", Input: map[string]schema.Field{"target": {Type: "string", Required: true}}}}
	m.Hooks = map[string]app.ActionHook{"assign": func(c *app.ActionContext) error { c.Changes["parent_team"] = c.Input["target"]; return nil }}
	var events []string
	m.OnEvent = func(e app.Event) { events = append(events, e.EventName) }
	svc := app.New(db, []app.Module{m}, app.Auth{})
	call := func(op, id string, input record, wantFail bool) record {
		t.Helper()
		data, _, err := svc.Execute(t.Context(), app.Request{Actor: record{"userId": "test"}, Module: m, Route: schema.Route{Action: op, Event: op}, Items: []record{input}, ID: id})
		if (err != nil) != wantFail {
			t.Fatalf("%s: %v", op, err)
		}
		if wantFail {
			return nil
		}
		return data.(record)
	}
	primary := call("create", "", record{"name": "first"}, false)["teamId"].(string)
	child := call("create", "", record{"name": "second"}, false)["teamId"].(string)
	call("assign", child, record{"target": "bad"}, true)
	if r := call("find", child, nil, false); r["parent_team"] != nil || len(events) != 2 {
		t.Fatal("invalid hook change committed")
	}
	r := call("assign", child, record{"target": primary}, false)
	if r["parent_name"] != "first" {
		t.Error("hook assignment omitted copy")
	}
	call("assign", primary, record{"target": child}, false)
	events = nil
	call("update", primary, record{"name": "revised"}, false)
	if r := call("find", child, nil, false); r["parent_name"] != "revised" || len(events) != 2 || events[0] != "TEAM_COPIES_SYNCED" || events[1] != "update" {
		t.Fatal("self-reference sync loop or stale copy", events)
	}
	events = nil
	call("update", primary, record{"name": "revised"}, false)
	if len(events) != 1 {
		t.Error("unchanged copy republished")
	}
}
