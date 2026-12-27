package scaffold

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func TestNodeDocumentationSchemas(t *testing.T) {
	m := schema.Module{Entity: "invoice", ID: "invoiceId", Key: "invoice", Spec: schema.Spec{Name: "invoice", Fields: map[string]schema.Field{
		"client":    {Type: "ref", To: "client", Required: true, Copy: map[string]string{"names": "aliases"}},
		"names":     {Type: "string", Array: true, Internal: true},
		"code":      {Type: "string", InputOnly: true, Required: true},
		"processed": {Type: "boolean", Internal: true},
		"created":   {Type: "date"},
	}}}
	p := project{modules: map[string]schema.Module{"invoice": m}, iam: true}
	props := p.schemas()["invoice"].(object)["properties"].(object)
	if props["code"] != nil || props["processed"] == nil || props["client"].(object)["x-kimepop-ref"] != "client" {
		t.Error("missing projection or reference extension")
	}
	if props["names"].(object)["readOnly"] != true || props["names"].(object)["items"].(object)["readOnly"] != nil {
		t.Error("copy readOnly must apply to the array")
	}
	for _, action := range []string{"create", "update"} {
		b := bodySchema(m, schema.Route{Action: action})
		fields := b["properties"].(object)
		if fields["names"] != nil || fields["processed"] != nil || (fields["code"] != nil) != (action == "create") {
			t.Error("invalid writable fields")
		}
		if action == "create" && (fields["code"].(object)["writeOnly"] != true || !reflect.DeepEqual(b["required"], []string{"client", "code"})) {
			t.Error("input-only required field")
		}
	}
	raw, md := p.docs()
	if !strings.Contains(string(md), "request-only") {
		t.Error("API guide omits input-only semantics")
	}
	if !strings.Contains(string(raw), `"bearerAuth"`) {
		t.Error("missing bearerAuth security scheme")
	}
}
func TestNodeFreeTextContracts(t *testing.T) {
	for _, s := range []string{"One billable item on an invoice: a time entry, a milestone or a manual line.",
		"Tracks assets # including the ones nobody remembers buying",
		"[Draft] not agreed yet",
		"{placeholder}",
		"*starred* and &anchored, !tagged, |piped, >folded, %directive, @at, `tick`",
		"\"Quoted\" by the client",
		"'Single' quoted",
		"- starts like a list item",
		"? starts like a complex key",
		"yes",
		"Paths such as src/**/*.js are globs",
		"A back\\slash and a\nline break",
		"x */"} {
		t.Run(s, func(t *testing.T) {
			raw, _ := json.Marshal(object{"name": "item", "description": s, "fields": object{"label": object{"type": "string", "description": s, "example": s}}})
			spec, err := parseSpec(raw, false)
			if err != nil {
				t.Fatal(err)
			}
			m, err := compile("item", spec, nil)
			if err != nil {
				t.Fatal(err)
			}
			doc, _ := (project{modules: map[string]schema.Module{"item": m}}).docs()
			var api struct {
				Tags       []struct{ Name, Description string }
				Components struct {
					Schemas map[string]struct {
						Properties map[string]struct{ Description, Example string }
					}
				}
			}
			if err = json.Unmarshal(doc, &api); err != nil {
				t.Fatal(err)
			}
			v := api.Components.Schemas["item"].Properties["label"]
			if len(api.Tags) != 1 || api.Tags[0].Description != s || v.Description != s || v.Example != s {
				t.Error("free text lost")
			}
		})
	}
}
func TestNodeDerivedExamples(t *testing.T) {
	startProject(t)
	run(t, true, "m", "sample")
	write(t, "internal/modules/sample/sample.spec.json", `{"name":"sample","fields":{"code":{"minLength":12,"required":true},"roles":{"array":true,"pattern":"^[a-z]+:[a-z]+$","example":["client:read","client:write"]},"dates":{"type":"date","array":true,"example":["bad","2026-05-05"]},"units":{"type":"integer","array":true,"example":[5,"bad"]},"access":{"type":"enum","values":["a","b"],"array":true,"example":"b"},"empty":{"array":true,"example":[]},"once":{"inputOnly":true,"required":true},"reviewed":{"type":"boolean","internal":true,"example":true}}}`)
	run(t, true, "g")
	data := read(t, "internal/modules/sample/fixtures_gen_test.go")
	for _, v := range []string{"client:read", "client:write", "2026-05-05", "2026-04-27", "once", "reviewed", "value"} {
		if !strings.Contains(data, v) {
			t.Errorf("missing %s", v)
		}
	}
	if strings.Contains(data, "bad") {
		t.Error("invalid examples reached fixture")
	}
}

func TestNodeExampleLists(t *testing.T) {
	for _, tc := range []struct {
		field schema.Field
		want  []any
	}{
		{schema.Field{Type: "integer", Array: true, Example: []any{5.0, "bad"}}, []any{5.0, 1.0}},
		{schema.Field{Type: "enum", Values: []string{"a", "b"}, Array: true, Example: "b"}, []any{"b"}},
		{schema.Field{Type: "string", Array: true, Example: []any{}}, []any{"value"}},
		{schema.Field{Type: "string", Array: true, Pattern: "^[a-z]+:[a-z]+$", Example: []any{"client:read", "client:create"}}, []any{"client:read", "client:create"}},
	} {
		got := sample(tc.field)
		if !reflect.DeepEqual(got, tc.want) || tc.field.Validate(got) != nil {
			t.Error("invalid derived example", got)
		}
		doc := fieldSchema(tc.field)
		item := doc["items"].(object)
		if _, list := tc.field.Example.([]any); list {
			if !reflect.DeepEqual(doc["example"], tc.field.Example) || item["example"] != nil {
				t.Error("list example belongs on array")
			}
		} else if !reflect.DeepEqual(item["example"], tc.field.Example) || doc["example"] != nil {
			t.Error("scalar example belongs on item")
		}
	}
}

func TestReferenceOpenAPI(t *testing.T) {
	for _, tc := range []struct {
		to, description string
		many            bool
	}{
		{"project", "projectId of a project", false}, {"project/milestone", "milestoneId of a milestone", false}, {"user", "userId of an user", true},
	} {
		f := schema.Field{Type: "ref", To: tc.to, Array: tc.many, Example: "misleading"}
		want := object{"type": "string", "x-kimepop-ref": tc.to, "description": tc.description}
		if tc.many {
			want = object{"type": "array", "items": want}
		}
		if got := fieldSchema(f); !reflect.DeepEqual(got, want) {
			t.Errorf("ref %s got %v", tc.to, got)
		}
	}
}

func TestDefaultFieldExamples(t *testing.T) {
	m := compileJSON(t, `{"name":"fixture","fields":{"pin":{"type":"string","minLength":12},"description":"string","email":"email","priority":"number"}}`)
	expected := object{"pin": "Example pinx", "description": "Example description", "email": "person@example.org", "priority": 1.0}
	props := bodySchema(m, schema.Route{Action: "create"})["properties"].(object)
	for name, want := range expected {
		if got := props[name].(object)["example"]; got != want {
			t.Errorf("%s example %v want %v", name, got, want)
		}
	}
	mustContain(t, string(examples(m)), "Example pinx", "Example description")
}
