package scaffold

import (
	"encoding/json"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/core"
)

func TestRegisterForms(t *testing.T) {
	// Opaque operation names, reordered properties and an explicit workflow.
	spec := serviceSpec{Name: "test", RegisterWorkflow: true, Owns: []string{"A"}}
	var design serviceDesign
	if err := json.Unmarshal([]byte(`{"workflows":{"A":{"Title":"Permit"}},"policies":{"A":{"rights":{"Officer":["record"]},"outcomes":["issue","deny"],"requiresSeparateSigner":true}},"routes":{"decide":{"Method":"POST","Path":"/permits/{permit}/decision","Permission":"record","Workflow":"A"}}}`), &design); err != nil {
		t.Fatal(err)
	}
	var method object
	if err := json.Unmarshal([]byte(`{"operationId":"decide","parameters":[{"name":"permit","in":"path","required":true,"schema":{"type":"string"}},{"name":"Idempotency-Key","in":"header","required":true,"schema":{"type":"string"}},{"name":"If-Match","in":"header","required":true,"schema":{"type":"string"}}],"requestBody":{"content":{"application/json":{"schema":{"type":"object","required":["outcome"],"properties":{"outcome":{"type":"string","example":"sensitive","enum":["issue","deny"]}}}}}},"responses":{"201":{}}}`), &method); err != nil {
		t.Fatal(err)
	}
	op := core.Operation{ID: "decide", Method: "POST", Path: "/permits/{permit}/decision", Permission: "record", IfMatch: true, Idempotent: true}
	for _, enabled := range []bool{true, false} {
		spec.RegisterWorkflow = enabled
		p := clientPackage{Operations: map[string]object{}, indexes: map[string]int{}, screens: map[string]object{}}
		if err := p.add(spec, design, op, nil, method); err != nil {
			t.Fatal(err)
		}
		action := asMap(asMap(p.screens["A"]["commands"])["record"])
		if !enabled {
			if action != nil {
				t.Fatal("unexpected write binding")
			}
			continue
		}
		if p.Operations[op.ID]["command"] != true || action["operation"] != "decide" || action["param"] != "permit" || p.screens["A"]["separate"] != true {
			t.Fatal("missing protected decision form")
		}
		body := asMap(action["body"])
		field := asMap(asMap(body["properties"])["outcome"])
		if len(asList(field["enum"])) != 2 || field["example"] != nil {
			t.Fatal("incorrect form options or leaked example")
		}
		if err := p.add(spec, design, op, nil, method); err == nil {
			t.Fatal("duplicate binding")
		}
	}
}
