package application

import (
	"context"
	"errors"
	"reflect"
	"slices"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func TestNodeFieldCoercion(t *testing.T) {
	for _, tc := range []struct {
		kind        string
		input, want any
	}{
		{"number", "3.5", 3.5}, {"integer", " 2 ", float64(2)}, {"boolean", "true", true}, {"boolean", "false", false},
		{"ref", " ref-1 ", "ref-1"}, {"email", " me@example.org ", "me@example.org"}, {"text", " value ", "value"},
	} {
		t.Run(tc.kind, func(t *testing.T) {
			f := schema.Field{Type: tc.kind}
			if got := normalize(f, tc.input); !reflect.DeepEqual(got, tc.want) {
				t.Errorf("scalar %T %v", got, got)
			}
			f.Array = true
			if got := normalize(f, []any{tc.input}); !reflect.DeepEqual(got, []any{tc.want}) {
				t.Errorf("array %v", got)
			}
		})
	}
}
func TestNodeActionEvents(t *testing.T) {
	var events []Event
	m := Module{Authorize: func(Record, string, Record) bool { return true }, OnEvent: func(e Event) { events = append(events, e) }}
	m.Key = "sale"
	m.CustomActions = map[string]schema.Action{
		"outer": {Target: "collection", Input: map[string]schema.Field{"reason": {Type: "string"}}},
		"inner": {Target: "collection"},
	}
	m.Routes = []schema.Route{{Method: "POST", Action: "outer", Event: "OUTER"}, {Method: "POST", Action: "inner", Event: "INNER"}}
	m.Hooks = map[string]ActionHook{"outer": func(c *ActionContext) error { _, err := c.Call("sale", "inner", "", Record{}); return err }}
	_, _, err := New(&memoryUnit{}, []Module{m}, Auth{}).Execute(t.Context(), Request{Module: m, Route: m.Routes[0], Actor: Record{"userId": "x"}, Items: []Record{{"reason": " returned "}}})
	if err != nil {
		t.Fatal(err)
	}
	if len(events) != 2 || events[0].EventName != "OUTER" || events[0].Reason != "returned" || events[1].EventName != "INNER" {
		t.Errorf("wrong order or reason: %v", events)
	}
}
func TestNodeActionArray(t *testing.T) {
	m := Module{Authorize: func(Record, string, Record) bool { return true }}
	m.Key = "sales"
	m.CustomActions = map[string]schema.Action{"report": {Target: "query", Input: map[string]schema.Field{"ids": {Type: "string", Array: true}}}}
	m.Hooks = map[string]ActionHook{"report": func(c *ActionContext) error { c.Data = c.Input["ids"]; return nil }}
	result, _, err := New(&memoryUnit{}, nil, Auth{}).Execute(t.Context(), Request{Module: m, Route: schema.Route{Action: "report"}, Items: []Record{{"ids": "a"}}})
	if err != nil || !slices.Equal(result.([]any), []any{"a"}) {
		t.Errorf("single item array: %v %v", result, err)
	}
}

func TestNodePagination(t *testing.T) {
	m := Module{Authorize: func(Record, string, Record) bool { return true }}
	m.Display = []string{"name"}
	for _, tc := range []struct {
		page, limit         string
		wantPage, wantLimit int
	}{{"-2", "1000", 1, 100}, {"bogus", "0", 1, 25}, {"2", "-5", 2, 1}} {
		_, meta, err := read(&memoryUnit{}, Request{Module: m, Route: schema.Route{Action: "list"}, Query: Parameters{"page": {tc.page}, "limit": {tc.limit}}})
		if err != nil || meta["page"] != tc.wantPage || meta["limit"] != tc.wantLimit {
			t.Errorf("page %s limit %s got %v %v", tc.page, tc.limit, meta, err)
		}
	}
}

func TestNodeLifecycleDiagnostics(t *testing.T) {
	m := Module{Authorize: func(Record, string, Record) bool { return true }, Validate: func(Record) error { return nil }}
	m.ID = "invoiceId"
	m.Key = "invoice"
	m.BasePath = "invoices"
	m.Path = "/api/v1/invoices"
	m.Statuses = []string{"draft", "paid", "pending", "archived"}
	m.Actions = []string{"changeStatus", "delete", "archive"}
	m.CustomActions = map[string]schema.Action{"pay": {Target: "record", To: []string{"paid"}}}
	m.ManagedStatuses = []string{"pending", "paid"}
	m.Fields = map[string]schema.Field{"fixed": {Type: "string", Immutable: true}}
	for _, tc := range []struct {
		action, field, value, code, message string
	}{
		{"changeStatus", "status", "paid", "BUSINESS_RULE_ERROR", "paid is set by the pay action, not directly."},
		{"changeStatus", "status", "pending", "BUSINESS_RULE_ERROR", "pending is set by a business action, not directly."},
		{"changeStatus", "status", "archived", "BUSINESS_RULE_ERROR", "archived is set by PATCH /invoices/:invoiceId/archive, not directly."},
		{"changeStatus", "status", "absent", "VALIDATION_ERROR", "status must be one of: draft, paid, pending, archived."},
		{"archive", "reason", " ", "VALIDATION_ERROR", "An archive reason is required."},
		{"delete", "reason", "", "VALIDATION_ERROR", "A reason is required to permanently delete a record."},
		{"update", "fixed", "foo", "VALIDATION_ERROR", "fixed cannot be changed after creation."},
		{"update", "status", "paid", "VALIDATION_ERROR", "status cannot be changed here; use PATCH /invoices/:invoiceId/status."},
	} {
		t.Run(tc.action+"-"+tc.value, func(t *testing.T) {
			db := &memoryUnit{record: Record{"version": 1, "status": "draft"}}
			_, _, err := New(db, nil, Auth{}).Execute(t.Context(), Request{Module: m, Actor: Record{"userId": "staff"}, Route: schema.Route{Action: tc.action}, ID: "i", Items: []Record{{tc.field: tc.value}}})
			var problem Problem
			if !errors.As(err, &problem) || problem.Code != tc.code || problem.Field != tc.field || problem.Message != tc.message {
				t.Errorf("got %#v", err)
			}
		})
	}
}

func TestNodeRoleDelete(t *testing.T) {
	m := Module{Authorize: func(actor Record, _ string, _ Record) bool { return actor["userId"] == "admin" }}
	m.IAM = true
	m.Key = "roles"
	m.ID = "roleId"
	for _, tc := range []struct {
		system      bool
		actor, code string
	}{{true, "reader", "AUTHORIZATION_ERROR"}, {true, "admin", "BUSINESS_RULE_ERROR"}, {false, "admin", ""}} {
		db := &roleUnit{memoryUnit: memoryUnit{record: Record{"roleId": "r", "version": 1, "isSystem": tc.system}}}
		_, _, err := New(db, nil, Auth{}).Execute(t.Context(), Request{Module: m, Actor: Record{"userId": tc.actor}, Route: schema.Route{Action: "delete"}, ID: "r", Items: []Record{{"reason": "retired"}}})
		var p Problem
		if tc.code == "" && (err != nil || !db.deleted) || tc.code != "" && (!errors.As(err, &p) || p.Code != tc.code || db.deleted) {
			t.Errorf("system=%v actor=%s err=%v deleted=%v", tc.system, tc.actor, err, db.deleted)
		}
	}
}

type roleUnit struct {
	memoryUnit
	deleted bool
}

func (r *roleUnit) Transaction(_ context.Context, f func(Tx) error) error { return f(r) }
func (r *roleUnit) Delete(string, string, int) error                      { r.deleted = true; return nil }
