package scaffold

import (
	"encoding/json"
	"io"
	"os"
	"strings"
	"testing"
)

func TestSpecSources(t *testing.T) {
	startProject(t)
	run(t, true, "m", "ticket")
	if err := os.Mkdir("specs", 0755); err != nil {
		t.Fatal(err)
	}
	const original = "internal/modules/ticket/ticket.spec.json"
	const file = "internal/modules/ticket/ticket.spec.yaml"
	if err := os.Rename(original, file); err != nil {
		t.Fatal(err)
	}
	write(t, "specs/fields.yaml", `fields:
  owner: string!
  amount: integer
validators:
  area:
    pattern: '^[0-9]+$'
    code: AREA_CODE
    messages:
      en: Invalid
`)
	write(t, "specs/lifecycle.json", `{"statuses":["draft","ready"],"initialStatus":"draft","transitions":{"draft":["ready"]},"accessRules":[{"name":"mine","match":{"owner":"userId"},"effect":"allow","actions":["find"]}]}`)
	write(t, "specs/base.yml", "imports: [fields.yaml, lifecycle.json]\ndescription: Base\n")
	const src = `specVersion: 1
imports: [base.yml]
overrides: [description, fields.amount]
description: Derived
name: ticket
fields:
  amount: decimal(12,2)
  note: string
`
	write(t, file, src)
	run(t, true, "g")
	raw := read(t, "internal/modules/ticket/module_gen.go")
	mustContain(t, raw, "Derived", "draft", "ready", "mine", "owner", "decimal", "AREA_CODE")
	if got := run(t, true, "g", "--dry-run"); got != "" {
		t.Fatalf("unstable %s", got)
	}
	run(t, true, "doctor")
	if read(t, file) != src {
		t.Fatal("source was replaced")
	}
	for _, broken := range []string{
		strings.Replace(src, "specVersion: 1", "specVersion: 9", 1),
		strings.Replace(src, "base.yml", "../kimepop.json", 1),
		strings.Replace(src, "fields.amount", "fields.absent", 1),
		strings.Replace(src, "description, ", "", 1),
		src + "name: another\n", src + "Name: another\n", src + "---\nname: another\n", src + "memo: !unsupported value\n",
		"name: ticket\nfields: {one: &v string, two: *v}\n",
	} {
		write(t, file, broken)
		if err := Run([]string{"g"}, io.Discard); err == nil || !strings.Contains(err.Error(), "ticket.spec.yaml") {
			t.Fatalf("unhelpful failure %v", err)
		}
		if read(t, "internal/modules/ticket/module_gen.go") != raw {
			t.Fatal("bad source changed output")
		}
	}
	write(t, file, src)
	write(t, "specs/base.yml", "imports: [base.yml]")
	run(t, false, "g")
	if err := os.Remove("specs/base.yml"); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("fields.yaml", "specs/base.yml"); err != nil {
		t.Fatal(err)
	}
	run(t, false, "g")
	if err := os.Remove(file); err != nil {
		t.Fatal(err)
	}
	write(t, original, `{"specVersion":1,"imports":["fields.yaml"],"name":"ticket","fields":{"note":"string"}}`)
	run(t, true, "g")
	mustContain(t, read(t, "internal/modules/ticket/module_gen.go"), "AREA_CODE", "note")
}

func TestSpecTools(t *testing.T) {
	startProject(t)
	run(t, true, "m", "entry")
	const file = "internal/modules/entry/entry.spec.json"
	const raw = `{"name":"entry","fields":{"z":"string!","a":"string!"}}`
	write(t, file, raw)
	run(t, true, "validate")
	mustContain(t, run(t, true, "fmt", "--dry-run"), "entry.spec.json")
	if read(t, file) != raw {
		t.Fatal("dry run modified source")
	}
	run(t, true, "fmt")
	if read(t, file) == raw || strings.Index(read(t, file), `"z"`) > strings.Index(read(t, file), `"a"`) {
		t.Fatal("formatting changed field order")
	}
	if run(t, true, "fmt") != "" {
		t.Fatal("non-idempotent formatting")
	}
	run(t, true, "g")
	run(t, true, "lint")
	for _, cmd := range []string{"inspect", "graph", "routes", "plan", "diff"} {
		var out any
		if err := json.Unmarshal([]byte(run(t, true, cmd)), &out); err != nil {
			t.Fatal(cmd, err)
		}
	}
	mustContain(t, run(t, true, "routes"), "entry:read", "/api/v1/entries")
	write(t, file, strings.Replace(raw, "string!", "boolean", 1))
	mustContain(t, run(t, true, "diff"), "module_gen.go")
	mustContain(t, run(t, true, "plan"), "module_gen.go")
	run(t, false, "lint")
}

func TestSpecOrderAndDiagnostics(t *testing.T) {
	startProject(t)
	run(t, true, "m", "receipt")
	const legacy = "internal/modules/receipt/receipt.spec.json"
	const file = "internal/modules/receipt/receipt.spec.yaml"
	if err := os.Rename(legacy, file); err != nil {
		t.Fatal(err)
	}
	const src = `# description
name: receipt
fields:
  zone: string!
  amount: integer!
indexes:
 - fields:
     zone: 1
     amount: -1
`
	write(t, file, src)
	check := func() {
		t.Helper()
		s, err := readSpec(".", file)
		if err != nil || len(s.Display) == 0 || s.Display[0] != "zone" || s.Indexes[0].Columns()[0] != "zone" {
			t.Fatal("lost declaration order", err)
		}
	}
	check()
	run(t, true, "fmt")
	check()
	if !strings.Contains(read(t, file), "# description") {
		t.Fatal("lost comment")
	}
	if run(t, true, "fmt") != "" {
		t.Fatal("unstable YAML")
	}
	broken := src + "name: duplicate\n"
	write(t, file, broken)
	out := run(t, false, "validate", "--json")
	var diag struct {
		Valid bool
		Error string
	}
	if json.Unmarshal([]byte(out), &diag) != nil || diag.Valid || !strings.Contains(diag.Error, "line 10") || !strings.Contains(diag.Error, "receipt.spec.yaml") {
		t.Fatal("missing structured location", out)
	}
	write(t, file, src)
	run(t, true, "validate", "--json")
}

func TestSpecMigration(t *testing.T) {
	startProject(t)
	run(t, true, "m", "receipt")
	const file = "internal/modules/receipt/receipt.spec.json"
	raw := read(t, file)
	mustContain(t, run(t, true, "spec-migrate", "--dry-run"), "receipt.spec.json")
	if read(t, file) != raw {
		t.Fatal("dry run wrote")
	}
	run(t, true, "spec-migrate")
	if !strings.Contains(read(t, file), `"specVersion": 1`) || run(t, true, "spec-migrate") != "" {
		t.Fatal("migration failed")
	}
	run(t, true, "g")
	run(t, true, "doctor")
}

func TestSpecificationDiff(t *testing.T) {
	startProject(t)
	run(t, true, "m", "item", "-f", "name:string!")
	const file = "internal/modules/item/item.spec.json"
	write(t, "before.json", read(t, file))
	if out := run(t, true, "spec-diff", "item", "before.json"); !strings.Contains(out, `"changes":[]`) {
		t.Fatal(out)
	}
	write(t, file, `{"name":"item","fields":{"name":"string!","note":"string"}}`)
	mustContain(t, run(t, true, "spec-diff", "item", "before.json"), "fields.note", `"compatible":true`)
	write(t, file, `{"name":"item","fields":{"replacement":"integer!"}}`)
	mustContain(t, run(t, false, "spec-diff", "item", "before.json"), "fields.name", "fields.replacement", `"compatible":false`)
	run(t, false, "spec-diff", "other", "before.json")
}
