package gui

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestNestedOwners(t *testing.T) {
	var d design
	if err := json.Unmarshal([]byte(`{"name":"shop","runtime":"go","database":"sqlite","modules":[{"name":"order"},{"name":"order/line"},{"name":"order/line/piece"},{"name":"order/line/piece/label"}]}`), &d); err != nil {
		t.Fatal(err)
	}
	if !d.valid() {
		t.Fatal("four levels rejected")
	}
	if got := d.commands()[4]; got[0] != "add-sub-module" || got[1] != "order/line/piece" || got[2] != "label" {
		t.Fatal(got)
	}
	for _, bad := range []string{"order/line/piece/label/extra", "order/line/routes", "order//line", "order/../piece", "order/unknown/label"} {
		d.Modules[3].Name = bad
		if d.valid() {
			t.Error("accepted", bad)
		}
	}
	d.Modules[3].Name = "order/line/piece/label"
	d.Modules[3].Service = "shipping"
	if d.valid() {
		t.Error("accepted parent on another service")
	}
}

func TestNestedModuleBudget(t *testing.T) {
	var d design
	if err := json.Unmarshal([]byte(`{"name":"shop","runtime":"node","database":"sqlite","modules":[{"name":"a"},{"name":"a/b"},{"name":"a/b/c"},{"name":"a/b/c/d"},{"name":"a/b/c/d/e"},{},{}]}`), &d); err != nil {
		t.Fatal(err)
	}
	d.Modules[5].Name = "a/b/c/d/e/" + strings.Repeat("f", 60)
	d.Modules[6].Name = d.Modules[5].Name + "/" + strings.Repeat("g", 56)
	if len(d.Modules[6].Name) != 127 || !d.valid() {
		t.Fatal("portable path rejected")
	}
	d.Modules[6].Name += "g"
	if d.valid() {
		t.Fatal("accepted path the draft reader cannot reopen")
	}
}
