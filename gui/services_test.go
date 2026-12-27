package gui

import (
	"encoding/json"
	"testing"
)

func TestIAMPlacement(t *testing.T) {
	for _, runtime := range []string{"go", "node"} {
		database := "postgres"
		if runtime == "node" {
			database = "mongodb"
		}
		var draft design
		if err := json.Unmarshal([]byte(`{"Name":"inventory","Modules":[{"Name":"product"}]}`), &draft); err != nil {
			t.Fatal(err)
		}
		draft.Database = database
		draft.Runtime = runtime
		for _, mode := range []string{"standalone", "embedded"} {
			draft.IAM = mode
			draft.Modules[0].Name = "product"
			if !draft.valid() {
				t.Fatalf("%s rejected %s", runtime, mode)
			}
			for _, name := range []string{"Roles", "users", "sessions", "auth"} {
				draft.Modules[0].Name = name
				if draft.valid() {
					t.Errorf("%s %s accepted %s", runtime, mode, name)
				}
			}
		}
	}
}

func TestStandaloneGoIssuerChoice(t *testing.T) {
	for _, candidate := range []struct {
		iam, runtime, override string
		allowed                bool
	}{
		{"standalone", "node", `"go"`, true},
		{"standalone", "node", `"node"`, false},
		{"standalone", "node", `""`, false},
		{"standalone", "node", `null`, false},
		{"standalone", "go", `"go"`, false},
		{"embedded", "node", `"go"`, false},
		{"none", "node", `"go"`, false},
	} {
		var d design
		raw := `{"name":"inventory","database":"mongodb","modules":[],"iam":"` + candidate.iam + `","runtime":"` + candidate.runtime + `","iamRuntime":` + candidate.override + `}`
		if valid := json.Unmarshal([]byte(raw), &d) == nil && d.valid(); valid != candidate.allowed {
			t.Errorf("accepted=%t for %s", valid, raw)
			continue
		}
		if !candidate.allowed {
			continue
		}
		for _, db := range []string{"mongodb", "postgres", "mysql", "sqlite"} {
			d.Database = db
			parts, err := d.services()
			issuerDB := "postgres"
			if db == "sqlite" {
				issuerDB = db
			}
			if err != nil || len(parts) != 2 || parts[0].Runtime != "node" || parts[0].Database != db || parts[1].Runtime != "go" || parts[1].Database != issuerDB || parts[1].IAM != "embedded" {
				t.Errorf("invalid placement for %s: %v", db, parts)
			}
		}
	}
}
