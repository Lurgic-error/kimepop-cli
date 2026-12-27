package application

import (
	"fmt"
	"reflect"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

type lookupStream struct {
	Tx
	queries         []Query
	visited, closed int
}

func (s *lookupStream) Visit(key string, q Query, yield func(Record) bool) error {
	defer func() { s.closed++ }()
	s.queries = append(s.queries, q)
	for i := range 70 {
		s.visited++
		if !yield(Record{"clientId": fmt.Sprint(i), "name": "A", "visible": i >= 30, "isArchived": false, "secret": "private"}) {
			break
		}
	}
	return nil
}

func TestLookupStream(t *testing.T) {
	s := &lookupStream{}
	m := Module{Module: schema.Module{Key: "client", ID: "clientId", Spec: schema.Spec{Display: []string{"name"}}}, Authorize: func(_ Record, op string, row Record) bool { return op == "find" && row["visible"] == true }}
	result, _, err := read(s, Request{Module: m, Route: schema.Route{Action: "lookup"}, Query: Parameters{"q": {"A"}}})
	if err != nil || len(result.([]Record)) != 20 || s.visited != 50 || s.closed != 1 {
		t.Fatalf("visits=%d closes=%d err=%v", s.visited, s.closed, err)
	}
	want := Query{Equal: map[string]string{"isArchived": "false"}, PrefixField: "name", Prefix: "A", Sort: []Order{{Field: "name"}}}
	if !reflect.DeepEqual(s.queries, []Query{want}) {
		t.Errorf("prefix query %#v", s.queries)
	}
	if !reflect.DeepEqual(result.([]Record)[0], Record{"id": "30", "label": "A", "isArchived": false}) {
		t.Error("unexpected projection")
	}
	m.Authorize = func(Record, string, Record) bool { panic("policy failed") }
	defer func() {
		if recover() != "policy failed" || s.closed != 2 {
			t.Error("policy failure did not unwind stream")
		}
	}()
	read(s, Request{Module: m, Route: schema.Route{Action: "lookup"}, Query: Parameters{"q": {"A"}}})
}

func TestLookupBatch(t *testing.T) {
	s := &lookupStream{}
	m := Module{Module: schema.Module{Key: "client", ID: "clientId", Spec: schema.Spec{Display: []string{"name"}}}, Authorize: func(_ Record, _ string, row Record) bool { return row["visible"] == true }}
	for _, ids := range [][]string{nil, {""}, {" , "}} {
		if _, _, err := read(s, Request{Module: m, Route: schema.Route{Action: "lookup"}, Query: Parameters{"ids": ids}}); err == nil || len(s.queries) > 0 {
			t.Error("queried empty ids")
		}
	}
	result, _, err := read(s, Request{Module: m, Route: schema.Route{Action: "lookup"}, Query: Parameters{"ids": {"34, 34,1,missing", "31"}}})
	if err != nil || len(s.queries) != 1 || !reflect.DeepEqual(s.queries[0].IDs, []string{"34", "1", "missing", "31"}) || len(s.queries[0].Equal) != 0 {
		t.Fatal("deduplication or archive filter")
	}
	rows := result.([]Record)
	if len(rows) != 2 || rows[0]["id"] != "34" || rows[1]["id"] != "31" {
		t.Error("order or policy filtering")
	}
}

func TestEmptyReferenceBatch(t *testing.T) {
	target := Module{Module: schema.Module{Key: "client", ID: "clientId"}}
	m := Module{}
	m.Fields = map[string]schema.Field{"client": {Type: "ref", To: "client"}}
	a := Service{modules: []Module{target}}
	s := &lookupStream{}
	if _, err := a.prefetch(s, m, []Record{{"client": ""}, {"client": nil}, {"client": "  "}}); err != nil || len(s.queries) != 0 {
		t.Error("empty references caused a read")
	}
	s = &lookupStream{}
	if _, err := a.prefetch(s, m, []Record{{"client": "a"}, {"client": "a"}, {"client": " b "}, {"client": ""}}); err != nil || len(s.queries) != 1 || !reflect.DeepEqual(s.queries[0].IDs, []string{"a", "b"}) {
		t.Error("expected a single deduplicated batch")
	}
}

type rejectingReader struct {
	Tx
	calls int
}

func (s *rejectingReader) Get(string, string) (Record, error) { s.calls++; return nil, ErrNotFound }
func TestMalformedReferenceBeforeRead(t *testing.T) {
	db := &rejectingReader{}
	m := Module{}
	m.Fields = map[string]schema.Field{"project": {Type: "ref", To: "project", Copy: map[string]string{"projectTitle": "title"}}, "watchers": {Type: "ref", To: "user", Array: true}}
	for field, cases := range map[string][]any{"project": {123, Record{"id": "p1"}, []any{"p1"}, true}, "watchers": {"u1", []any{7}, []any{Record{}}, []any{"valid", false}}} {
		for _, value := range cases {
			err := (Service{}).resolveReferences(db, m.Fields, nil, Record{field: value}, nil)
			if err != (Problem{Code: "BUSINESS_RULE_ERROR", Message: field + " must be a string id", Field: field}) {
				t.Errorf("wrong %s refusal for %T: %v", field, value, err)
			}
		}
	}
	if db.calls != 0 {
		t.Error("a malformed id was queried")
	}
	next := Record{"project": nil, "projectTitle": "old"}
	if err := (Service{}).resolveReferences(db, m.Fields, Record{"project": "p1"}, next, nil); err != nil || next["projectTitle"] != nil {
		t.Error("clear must remove copied data")
	}
	if _, err := (Service{}).prefetch(db, m, []Record{{"project": "p1"}, {"project": 9}}); err != (Problem{Code: "BUSINESS_RULE_ERROR", Field: "project", Message: "project must be a string id (item 1)"}) {
		t.Errorf("missing item index: %v", err)
	}
}
