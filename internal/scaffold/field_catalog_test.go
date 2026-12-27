package scaffold

import (
	"regexp"
	"slices"
	"strings"
	"testing"
)

func TestFieldTypeCatalog(t *testing.T) {
	t.Chdir(t.TempDir())
	help := run(t, true, "field-types")
	catalog, examples, found := strings.Cut(help, "\n\n")
	if !found || !strings.HasPrefix(catalog, "42 field types\n") {
		t.Fatalf("missing field catalog: %s", help)
	}
	listed := strings.Fields(strings.TrimPrefix(catalog, "42 field types\n"))
	expected := strings.Fields("decimal money quantity percentage currency bigInteger uuid ulid dateOnly timeOnly timestamp duration dateRange phone url country address coordinates localizedText geometry file image document polymorphicRef richText secret encrypted sequence string text email number integer boolean date enum objectId object json attachment actor ref")
	slices.Sort(listed)
	slices.Sort(expected)
	if !slices.Equal(listed, expected) {
		t.Fatalf("unexpected type list: %v", listed)
	}
	mustContain(t, examples, "money(18,2)", "object(", ")[]")
	matches := regexp.MustCompile("--fields '([^']+)'").FindAllStringSubmatch(examples, -1)
	if len(matches) == 0 {
		t.Fatal("no --fields example")
	}
	for _, match := range matches {
		if _, _, err := parseFields(match[1]); err != nil {
			t.Fatalf("unusable example %s: %v", match[1], err)
		}
	}
	mustContain(t, run(t, true, "--help"), "field-types")
	mustContain(t, run(t, true, "completion", "bash"), "field-types")
	run(t, false, "field-types", "extra")
}

func catalogBodies(t *testing.T, doc object, entity string) []object {
	t.Helper()
	path := "/api/v1/" + entity + "s"
	return []object{
		property(t, doc, "paths", path, "post", "requestBody", "content", "application/json", "schema", "properties"),
		property(t, doc, "paths", path+"/{"+entity+"Id}", "patch", "requestBody", "content", "application/json", "schema", "properties"),
	}
}

func TestFieldOpenAPI(t *testing.T) {
	startProject(t)
	run(t, true, "m", "parcel", "-f", "total:money(12,2),ident:sequence,pin:secret,privateNote:encrypted,due:dateOnly")
	doc := document(t)
	props := property(t, doc, "components", "schemas", "parcel", "properties")
	if property(t, props, "ident")["readOnly"] != true || props["pin"] != nil || props["privateNote"] != nil {
		t.Fatal("incorrect protected field or sequence read projection")
	}
	if property(t, props, "due")["format"] != "date" {
		t.Fatal("dateOnly format")
	}
	bodies := catalogBodies(t, doc, "parcel")
	for _, body := range bodies {
		if body["ident"] != nil || property(t, body, "pin")["writeOnly"] != true || property(t, body, "privateNote")["writeOnly"] != true {
			t.Fatal("incorrect sequence or protected input projection")
		}
	}
	for _, fields := range append(bodies, props) {
		total := property(t, fields, "total")
		amount := property(t, total, "properties", "amount")
		if total["additionalProperties"] != false || amount["type"] != "string" || amount["pattern"] != `^-?(0|[1-9][0-9]{0,9})\.[0-9]{2}$` {
			t.Fatalf("money schema: %v", total)
		}
	}
	sortKeys := regexp.MustCompile(`Sort keys include ([^.]+)\.`).FindStringSubmatch(read(t, "docs/API.md"))
	if len(sortKeys) != 2 || !strings.Contains(sortKeys[1], "due") || strings.Contains(sortKeys[1], "privateNote") || strings.Contains(sortKeys[1], "pin") {
		t.Fatalf("invalid sortable fields: %v", sortKeys)
	}
}

func TestSequenceOpenAPI(t *testing.T) {
	startProject(t)
	run(t, true, "m", "ticket", "--statuses", "draft,approved,cancelled", "-f", "serial:sequence(gapless,reserveUntil:approved,voidOn:cancelled),receipt:sequence(gapless),plain:sequence")
	doc := document(t)
	for _, body := range catalogBodies(t, doc, "ticket") {
		for _, name := range []string{"serial", "plain", "receipt", "numberStates", "metadata"} {
			if body[name] != nil {
				t.Errorf("client can write %s", name)
			}
		}
	}
	states := property(t, doc, "components", "schemas", "ticket", "properties", "metadata", "properties", "numberStates")
	members := property(t, states, "properties")
	if states["readOnly"] != true || members["plain"] != nil {
		t.Fatalf("unexpected number states: %v", states)
	}
	for name, want := range map[string][]any{"serial": {"issued", "reserved", "void"}, "receipt": {"issued"}} {
		field := property(t, members, name)
		got, _ := field["enum"].([]any)
		if field["readOnly"] != true || len(got) != len(want) {
			t.Fatalf("%s states: %v", name, field)
		}
		for _, state := range want {
			if !slices.Contains(got, state) {
				t.Errorf("missing %s state for %s", state, name)
			}
		}
	}
}

func TestInvalidFieldOptions(t *testing.T) {
	startProject(t)
	run(t, true, "m", "x", "-f", "name:string!")
	before := read(t, openAPIPath)
	for _, decl := range []string{
		"decimal", "decimal(2,2)", "money(39,0)", "percentage(4,-1)",
		"polymorphicRef", "polymorphicRef(x,x)", "file!", "sequence[]",
		"encrypted[]", "object(key:secret)", "uuid(abc)",
	} {
		run(t, false, "m", "parcel", "--files", "-f", "sample:"+decl)
		if read(t, openAPIPath) != before {
			t.Fatalf("invalid declaration %s changed the generated API", decl)
		}
	}
	run(t, true, "m", "parcel", "--files", "-f", "sample:file,pin:secret,note:encrypted")
	before = read(t, openAPIPath)
	const spec = "internal/modules/parcel/parcel.spec.json"
	original := read(t, spec)
	for _, typ := range []string{"secret", "encrypted"} {
		for _, opt := range []string{"index", "unique", "searchable", "default", "example", "lowercase"} {
			write(t, spec, `{"name":"parcel","fields":{"sample":{"type":"`+typ+`","`+opt+`":true}}}`)
			run(t, false, "generate")
			if read(t, openAPIPath) != before {
				t.Fatalf("invalid %s option %s changed the generated API", typ, opt)
			}
		}
		write(t, spec, `{"name":"parcel","fields":{"sample":{"type":"`+typ+`"}}}`)
		run(t, true, "generate", "--dry-run")
	}
	write(t, spec, original)
	run(t, true, "doctor")
}
