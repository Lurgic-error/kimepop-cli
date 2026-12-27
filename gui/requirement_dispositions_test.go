package gui

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"
)

func TestRequirementDispositions(t *testing.T) {
	services := []map[string]any{{"name": "store", "runtime": "go", "database": "sqlite", "owns": []string{"item"}, "identity": false, "port": 3100}}
	const input = `{
		"version":1,
		"project":{"id":"11111111-1111-4111-8111-111111111111","name":"Trade","description":"Review","version":"1.0.0","profile":"business"},
		"services":[{"id":"11111111-1111-4111-8111-111111111112","name":"store","label":"Store","owner":"Operations","unit":"store","domains":["Retail"],"x":40,"y":60,"archived":false}],
		"resources":[{"id":"11111111-1111-4111-8111-111111111113","service":"store","name":"item","fields":{"title":"f1"},"archived":false}],
		"integrations":[],
		"requirements":[
			{"id":"OPEN","service":"store","module":"","operation":"","workflow":"","rule":"","test":"","owner":"","criteria":"Available"},
			{"id":"HOLD","service":"store","module":"item","operation":"list","workflow":"","rule":"","test":"","owner":"Ops","criteria":"Partner approval","disposition":"externalBlock","reason":"Awaiting approval"},
			{"id":"EXEMPT","service":"store","module":"","operation":"","workflow":"","rule":"","test":"","owner":"Team","criteria":"Retail partner","disposition":"notApplicable","reason":"No partners here"}
		]
	}`
	files, err := architectureFiles(services, json.RawMessage(input))
	if err != nil {
		t.Fatal("Supported owner declarations must survive generation", err)
	}
	var expected, got any
	if json.Unmarshal([]byte(input), &expected) != nil || json.Unmarshal(files["project.kimepop.json"], &got) != nil || !reflect.DeepEqual(expected, got) {
		t.Fatal("The saved project, legacy requirement or declared reasons changed")
	}
	for _, invalid := range [][2]string{
		{`"externalBlock"`, `"Met"`},
		{`"externalBlock"`, `"Not met"`},
		{`"externalBlock"`, `null`},
		{`"disposition":"externalBlock",`, ""},
		{`,"reason":"Awaiting approval"`, ""},
		{`"Awaiting approval"`, `null`},
		{`"Awaiting approval"`, `" "`},
		{`"Awaiting approval"`, `"api_key=example"`},
		{`"Awaiting approval"`, `"` + strings.Repeat("x", 601) + `"`},
		{`"Ops"`, `""`},
		{`"test":"","owner":"Ops"`, `"test":"11111111-1111-4111-8111-111111111114","owner":"Ops"`},
		{`"criteria":"Partner approval"`, `"criteria":"Partner approval","assertion":"Met"`},
	} {
		raw := strings.Replace(input, invalid[0], invalid[1], 1)
		if raw == input || !json.Valid([]byte(raw)) {
			t.Fatal("Invalid regression fixture")
		}
		if _, err := architectureFiles(services, json.RawMessage(raw)); err == nil {
			t.Fatal("Accepted an unverified claim or incomplete declaration")
		}
	}
}
