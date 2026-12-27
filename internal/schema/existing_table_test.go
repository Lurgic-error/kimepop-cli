package schema

import "testing"

func TestExistingTableContract(t *testing.T) {
	disabled := false
	m := Module{Key: "depot", ID: "depotId", Spec: Spec{Name: "depot", Actions: []string{"list", "find"}, Bulk: &disabled, Fields: map[string]Field{"name": {Type: "string", Required: true}}, ExistingTable: &ExistingTable{Schema: "archive", Table: "stores", ID: "key", Version: "revision", Columns: map[string]string{"name": "caption"}}}}
	if err := m.ValidateStorage(); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{"pg_class", "kp_records", "missing.field", "key", "", "information_schema"} {
		m.ExistingTable.Columns["name"] = bad
		if m.ValidateStorage() == nil {
			t.Fatal(bad)
		}
	}
	m.ExistingTable.Columns["name"] = "caption"
	m.Actions = append(m.Actions, "update")
	if m.ValidateStorage() == nil {
		t.Fatal("writable mapping")
	}
}
