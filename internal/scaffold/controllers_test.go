package scaffold

import (
	"encoding/json"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/core"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

// Exercise the generated routes and the SQL adapter together. Contract values
// come from generators/controllers.js, actionRegistry.js and useCases.js.
func TestNodeControllers(t *testing.T) {
	type obj = core.Record
	spec := schema.Spec{Name: "person", BasePath: "staff", Fields: map[string]schema.Field{"name": {Type: "string", Required: true}}, Statuses: []string{"draft", "active", "archived"}, CustomActions: map[string]schema.Action{"report": {Target: "query"}}}
	mod, err := compile("person", spec, nil)
	if err != nil {
		t.Fatal(err)
	}
	var events []core.Event
	m := core.Module{Module: mod, Authorize: func(obj, string, obj) bool { return true }, Validate: func(obj) error { return nil }, OnEvent: func(e core.Event) { events = append(events, e) }}
	modules := []core.Module{m}
	db, err := store.Open(t.Context(), "sqlite", ":memory:", modules)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	h := core.Handler(db, modules, core.Auth{Dev: true}, nil)
	call := func(verb, path string, body any, status int, message string, meta obj) any {
		t.Helper()
		b, _ := json.Marshal(body)
		if body == nil {
			b = nil
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest(verb, mod.Path+path, strings.NewReader(string(b))))
		var res obj
		if w.Code != status || json.Unmarshal(w.Body.Bytes(), &res) != nil {
			t.Errorf("%s %s: got %d want %d", verb, path, w.Code, status)
			return nil
		}
		if res["success"] != (status < 400) || message != "" && res["message"] != message {
			t.Errorf("%s %s: got %v want %s", verb, path, res["message"], message)
		}
		if meta != nil && !reflect.DeepEqual(res["meta"], meta) || meta == nil && res["meta"] != nil {
			t.Errorf("meta: got %v want %v", res["meta"], meta)
		}
		if status >= 400 {
			return res["error"]
		}
		return res["data"]
	}
	call("GET", "", nil, 200, "People retrieved successfully.", obj{"total": 0.0, "limit": 25.0, "page": 1.0, "pages": 1.0, "hasNext": false, "hasPrev": false})
	call("GET", "/report", nil, 200, "Person report completed.", nil)
	one := call("POST", "", obj{"name": "A"}, 201, "Person created successfully.", nil).(obj)
	id := "/" + one["personId"].(string)
	call("GET", id, nil, 200, "Person retrieved successfully.", nil)
	call("GET", "/lookup?q=A", nil, 200, "People lookup completed.", nil)
	call("PATCH", id, obj{}, 400, "No updatable fields supplied.", nil)
	call("PATCH", id, obj{"name": "B"}, 200, "Person updated successfully.", nil)
	call("PATCH", id+"/status", obj{"status": "active"}, 200, "Person status changed successfully.", nil)
	call("PATCH", id+"/archive", obj{"reason": "old"}, 200, "Person archived successfully.", nil)
	call("GET", id, nil, 404, "", nil)
	problem := call("PATCH", id+"/archive", obj{"reason": "again"}, 404, "Person not found", nil).(obj)
	if problem["code"] != "NOT_FOUND" {
		t.Error(problem)
	}
	call("PATCH", id+"/restore", obj{}, 200, "Person restored successfully.", nil)
	call("PATCH", id+"/archive", obj{"reason": "old"}, 200, "Person archived successfully.", nil)
	if result := call("DELETE", id, obj{"reason": "old"}, 200, "Person permanently deleted.", nil); !reflect.DeepEqual(result, obj{"deleted": true, "deletedCount": 1.0}) {
		t.Error("delete leaked the previous record")
	}
	events = nil
	count := obj{"count": 2.0}
	rows := call("POST", "/bulk", obj{"items": []obj{{"name": "A"}, {"name": "B"}}}, 201, "People created successfully.", count).([]any)
	if len(events) != 1 || events[0].EventName != "PERSON_BULK_CREATED" || events[0].Entity != nil || !reflect.DeepEqual(events[0].Metadata, count) {
		t.Error("bulk create must publish a single count event")
	}
	var ids []any
	var edits []obj
	for _, v := range rows {
		id := v.(obj)["personId"]
		ids = append(ids, id)
		edits = append(edits, obj{"personId": id, "name": "new"})
	}
	call("GET", "?limit=1&page=2", nil, 200, "People retrieved successfully.", obj{"total": 2.0, "page": 2.0, "limit": 1.0, "pages": 2.0, "hasNext": false, "hasPrev": true})
	events = nil
	call("PATCH", "/bulk", obj{"items": edits}, 200, "People updated successfully.", count)
	body := obj{"ids": ids, "reason": "expired"}
	call("PATCH", "/bulk/archive", body, 200, "People archived successfully.", count)
	call("PATCH", "/bulk/restore", obj{"ids": ids}, 200, "People restored successfully.", count)
	call("PATCH", "/bulk/archive", body, 200, "People archived successfully.", count)
	if result := call("DELETE", "/bulk", body, 200, "People permanently deleted.", nil); !reflect.DeepEqual(result, obj{"deleted": true, "deletedCount": 2.0}) {
		t.Error("bulk delete summary")
	}
	if len(events) != 10 {
		t.Fatal("missing events", len(events))
	}
	for i, suffix := range []string{"UPDATED", "ARCHIVED", "RESTORED", "ARCHIVED", "DELETED"} {
		for j, id := range ids {
			e := events[2*i+j]
			if e.EventName != "PERSON_"+suffix || e.ID != id {
				t.Errorf("wrong event at %d: %s", 2*i+j, e.EventName)
			}
		}
	}
}

func TestNodeBulkEventDeclarations(t *testing.T) {
	m, err := compile("person", schema.Spec{Name: "person", Fields: map[string]schema.Field{"name": {Type: "string"}}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]string{"create": "PERSON_BULK_CREATED", "update": "PERSON_UPDATED", "archive": "PERSON_ARCHIVED", "restore": "PERSON_RESTORED", "delete": "PERSON_DELETED"}
	for _, r := range m.Routes {
		if !r.Bulk {
			continue
		}
		if r.Event != want[r.Action] {
			t.Errorf("documented %s, expected %s", r.Event, want[r.Action])
		}
		delete(want, r.Action)
	}
	if len(want) > 0 {
		t.Error("missing routes", want)
	}
}

func TestNodeRouteBoundaries(t *testing.T) {
	startProject(t)
	run(t, true, "m", "news", "--plural", "newsItems", "-f", "title:string!")
	run(t, true, "m", "vehicle", "--singular", "car", "--plural", "cars", "-f", "plate:string!")
	for _, tc := range []struct{ key, one, many, route string }{{"news", "news", "newsItems", "news-items"}, {"vehicle", "car", "cars", "cars"}} {
		run(t, true, "g", tc.key)
		dir := "internal/modules/" + tc.key + "/"
		mustContain(t, read(t, dir+tc.one+".spec.json"), tc.many)
		mustContain(t, read(t, dir+"module_gen.go"), tc.one+"Id", "/api/v1/"+tc.route)
		mustContain(t, read(t, openAPIPath), "list"+strings.ToUpper(tc.many[:1])+tc.many[1:])
	}
	run(t, true, "m", "task")
	mustContain(t, refused(t, "add-sub-module", "news", "task"), "duplicate entity")
	const file = "internal/modules/task/task.spec.json"
	before := read(t, "internal/modules/task/module_gen.go")
	for _, bad := range []string{
		`{"name":"task","fields":{"news":{"type":"ref","to":"news","parent":true}}}`,
		`{"name":"task","fields":{},"customActions":{"report":{"target":"query","uses":["missing"]}}}`,
		`{"name":"task","fields":{},"customActions":{"inspect":{"target":"query","path":"lookup"}}}`,
	} {
		write(t, file, bad)
		run(t, false, "g", "task")
		if read(t, "internal/modules/task/module_gen.go") != before {
			t.Error("failed plan wrote output")
		}
	}
	write(t, file, `{"name":"task","actions":["create"],"fields":{},"customActions":{"findOverdue":{"target":"query","uses":["news"]}}}`)
	run(t, true, "g")
	paths := property(t, document(t), "paths")
	property(t, paths, "/api/v1/tasks/find-overdue", "get")
	if property(t, paths, "/api/v1/tasks")["get"] != nil || paths["/api/v1/tasks/{taskId}"] != nil {
		t.Error("inferred CRUD operation from a prefix")
	}
	const hook = "internal/modules/task/action_findOverdue.go"
	edited := read(t, hook) + "\n// local report\n"
	write(t, hook, edited)
	run(t, true, "g")
	if read(t, hook) != edited {
		t.Error("regenerated custom hook")
	}
}

func TestNodeUnregisteredRoutes(t *testing.T) {
	var m core.Module
	m.Path = "/api/v1/invoices"
	m.Key = "invoice"
	m.CustomActions = map[string]schema.Action{"report": {Target: "query"}}
	m.Routes = []schema.Route{{Method: "GET", Action: "report", Path: m.Path + "/report"}, {Method: "DELETE", Action: "delete", Path: m.Path + "/{invoiceId}", Permission: " "}, {Method: "GET", Action: "find", Path: m.Path + "/{invoiceId}"}}
	h := core.Handler(nil, []core.Module{m}, core.Auth{Dev: true}, nil)
	for _, tc := range []struct{ method, path string }{{"GET", "/report"}, {"DELETE", "/x"}, {"GET", "/x"}, {"GET", ""}, {"POST", "/bulk"}} {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest(tc.method, m.Path+tc.path, nil))
		if w.Code != 404 {
			t.Errorf("mounted %s %s: %d", tc.method, tc.path, w.Code)
		}
	}
}
