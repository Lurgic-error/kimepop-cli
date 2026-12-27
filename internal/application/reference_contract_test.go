package application

import (
	"errors"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"testing"
)

func TestNodeReferenceRefusals(t *testing.T) {
	var project Module
	project.Key = "project"
	project.Routes = []schema.Route{{Action: "find", Permission: "directory:view"}}
	project.Fields = map[string]schema.Field{"region": {Type: "ref", To: "region"}}
	project.Authorize = func(actor Record, action string, record Record) bool {
		return actor["userId"] == "reviewer" && action == "find"
	}
	service := New(nil, []Module{project}, Auth{})
	service.grants = []string{"directory:view"}
	resolveReferences := func(tx Reader, fields map[string]schema.Field, previous, next Record) error {
		return service.resolveReferences(tx, fields, previous, next, Record{"userId": "reviewer"})
	}
	f := schema.Field{Type: "ref", To: "project", Within: "region", Status: []string{"active", "new"}, Copy: map[string]string{"label": "name"}}
	fields := map[string]schema.Field{"project": f}
	for _, tc := range []struct{ status, region, want string }{
		{"closed", "A", "project p1 must be active or new (is closed)"},
		{"active", "B", "project p1 belongs to region B, not A"},
		{"active", "A", ""},
	} {
		target := &memoryUnit{record: Record{"status": tc.status, "region": tc.region, "name": "first"}}
		row := Record{"project": "p1", "region": "A"}
		err := resolveReferences(target, fields, nil, row)
		var p Problem
		if tc.want == "" {
			if err != nil || row["label"] != "first" {
				t.Fatal("copy lost", err)
			}
		} else if !errors.As(err, &p) || p.Field != "project" || p.Message != tc.want {
			t.Errorf("expected %q got %v", tc.want, err)
		}
		for _, actor := range []Record{nil, {"userId": "limited"}} {
			err = service.resolveReferences(target, fields, nil, row, actor)
			if tc.want == "" {
				if err != nil {
					t.Error("valid reference unexpectedly required lookup", err)
				}
			} else if !errors.As(err, &p) || p.Message != "project reference is unavailable" {
				t.Error("hidden detail was disclosed")
			}
		}
	}
	absent := Record{}
	if err := resolveReferences(nil, fields, nil, absent); err != nil || len(absent) != 0 {
		t.Errorf("unset ref must contribute no copies: %v %v", absent, err)
	}
	cleared := Record{"project": nil, "label": "old"}
	if err := resolveReferences(nil, fields, Record{"project": "p1"}, cleared); err != nil || cleared["label"] != nil {
		t.Error("cleared copy retained")
	}
	f.Array = true
	f.Copy = nil
	fields["project"] = f
	prev := Record{"region": "A", "project": []any{"old", "other"}}
	next := Record{"region": "A", "project": []any{"old"}}
	if err := resolveReferences(nil, fields, prev, next); err != nil {
		t.Fatal(err)
	}
	next["region"] = "B"
	if err := resolveReferences(&memoryUnit{record: Record{"region": "A", "status": "active"}}, fields, prev, next); err == nil {
		t.Error("moving partner skipped revalidation")
	}
}

func TestNodeGuardCounts(t *testing.T) {
	var task, project Module
	project.Key, project.Entity = "project", "project"
	task.Key, task.Entity, task.Plural = "task", "task", "tasks"
	task.Fields = map[string]schema.Field{"project": {Type: "ref", To: "project", OnArchive: "restrict"}, "reviewedProject": {Type: "ref", To: "project"}}
	svc := New(nil, []Module{task, project}, Auth{})
	tx := &memoryUnit{record: Record{"project": "p1", "reviewedProject": "p1"}}
	for action, want := range map[string]string{"delete": "project p1 is referenced by 1 tasks (project), 1 tasks (reviewedProject)", "archive": "project p1 is referenced by 1 tasks (project)"} {
		if err := svc.guard(tx, "project", "p1", action); err == nil || err.Error() != want {
			t.Errorf("%s got %v", action, err)
		}
	}
	if err := svc.guard(nil, "task", "1", "delete"); err != nil {
		t.Fatal(err)
	}
}
