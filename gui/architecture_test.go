package gui

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestProjectArchitecture(t *testing.T) {
	const raw = `{"version":1,"project":{"id":"11111111-1111-4111-8111-111111111111","name":"Trade","description":"","version":"1.0.0","profile":"business"},"services":[{"id":"11111111-1111-4111-8111-111111111112","name":"store","label":"Store","owner":"","unit":"store","domains":[],"x":40,"y":60,"archived":false}],"resources":[{"id":"11111111-1111-4111-8111-111111111113","service":"store","name":"item","fields":{"title":"f1"},"archived":false}],"integrations":[],"requirements":[]}`
	var plan design
	if err := json.Unmarshal([]byte(`{"architecture":`+raw+"}"), &plan); err != nil {
		t.Fatal(err)
	}
	services := []map[string]any{{"name": "store", "runtime": "go", "database": "sqlite", "owns": []string{"item"}, "identity": false, "port": 3100}}
	files, err := architectureFiles(services, plan.Architecture)
	if err != nil || len(files) != 1 || !strings.Contains(string(files["project.kimepop.json"]), "Trade") {
		t.Fatalf("Missing project archive. %v", err)
	}
	t.Run("logical domain membership", func(t *testing.T) {
		declared := strings.Replace(raw, `"domains":[]`, `"domains":["Sales","Inventory"]`, 1)
		for _, value := range []string{`"Sales"`, `"sales"`, `"Billing"`, `null`, `""`, `[]`} {
			input := strings.Replace(declared, `"fields":`, `"logicalDomain":`+value+`,"fields":`, 1)
			generated, err := architectureFiles(services, json.RawMessage(input))
			if value == `"Sales"` {
				if err != nil || !strings.Contains(string(generated["project.kimepop.json"]), "logicalDomain") {
					t.Fatal("A declared module domain was lost")
				}
			} else if err == nil {
				t.Fatal("Accepted a missing or unknown logical domain")
			}
		}
	})
	t.Run("dependency safeguards", func(t *testing.T) {
		link := `{"id":"11111111-1111-4111-8111-111111111114","from":"11111111-1111-4111-8111-111111111112","to":"external:dispatch","kind":"http","contract":"receipt","version":"1","method":"POST","path":"/receipts","proposal":false,"resource":"","field":"","permission":"","description":"","evidence":""`
		for _, policy := range []string{"", `,"safeguards":{"authentication":"mtls","failure":"reject","access":"permitted"}`, `,"safeguards":null`, `,"safeguards":{"authentication":"none","failure":"none","access":"database","other":"x"}`, `,"safeguards":{"authentication":"other","failure":"none","access":"unknown"}`, `,"safeguards":{"authentication":"none","failure":"other","access":"unknown"}`, `,"safeguards":{"authentication":"none","failure":"none","access":"other"}`} {
			input := strings.Replace(raw, `"integrations":[]`, `"relations":[`+link+policy+`}],"integrations":[]`, 1)
			generated, err := architectureFiles(services, json.RawMessage(input))
			valid := policy == "" || strings.Contains(policy, "mtls")
			if (err == nil) != valid || valid && policy != "" && !strings.Contains(string(generated["project.kimepop.json"]), "mtls") {
				t.Errorf("policy %s validation failed: %v", policy, err)
			}
		}
	})
	for _, invalid := range []string{
		strings.Replace(raw, `"description":""`, `"token":"secret"`, 1),
		strings.Replace(raw, `"name":"store"`, `"name":"abc"`, 1),
		strings.Replace(raw, `"x":40`, `"x":-1`, 1),
		strings.Replace(raw, `"name":"item"`, `"name":"ghost"`, 1),
		strings.Replace(raw, "111111111112", "111111111111", 1),
		strings.Replace(raw, `"version":1`, `"version":99`, 1),
		strings.Replace(raw, `"integrations":[]`, `"integrations":[{"target":"missing"}]`, 1),
	} {
		if _, err := architectureFiles(services, json.RawMessage(invalid)); err == nil {
			t.Fatal("Accepted invalid architecture")
		}
	}
}
