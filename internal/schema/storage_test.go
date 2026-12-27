package schema

import (
	"fmt"
	"testing"
)

func TestNativeStoragePolicy(t *testing.T) {
	base := func() Module {
		return Module{Key: "item", Spec: Spec{Storage: "relational", Fields: map[string]Field{"name": {Type: "string"}, "notes": {Type: "encrypted"}}}}
	}
	valid := base()
	valid.Partitions = 4
	valid.MaterializedSummary = true
	if err := valid.ValidateStorage(); err != nil {
		t.Fatal(err)
	}
	for i, change := range []func(*Module){
		func(m *Module) { m.Storage = "hybrid"; m.MaterializedSummary = true },
		func(m *Module) { m.Partitions = 65 },
		func(m *Module) { m.Partitions = 4; m.Fields["code"] = Field{Type: "string", Unique: true} },
		func(m *Module) { m.Partitions = 4; m.Indexes = []Index{{}}; m.Indexes[0].Options.Unique = true },
		func(m *Module) { m.Columns = []string{"name"} },
		func(m *Module) {
			for n := range 41 {
				m.Fields[fmt.Sprint("col", n)] = Field{Type: "string"}
			}
		},
		func(m *Module) { m.Fields["KP_private"] = Field{Type: "string"} },
		func(m *Module) { m.Indexes = []Index{{}}; m.Indexes[0].Options.Sparse = true },
		func(m *Module) { m.Indexes = []Index{{Fields: map[string]IndexDirection{"notes": 1}}} },
		func(m *Module) { m.Fields["name"] = Field{Type: "json"} },
		func(m *Module) { m.Fields["name"] = Field{Type: "decimal", Scale: 4, Precision: 2} },
	} {
		m := base()
		change(&m)
		if m.ValidateStorage() == nil {
			t.Errorf("accepted invalid storage configuration %d", i)
		}
	}
}
