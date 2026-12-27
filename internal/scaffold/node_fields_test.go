package scaffold

import (
	"encoding/json"
	"os"
	"testing"
)

func TestNodeFieldContracts(t *testing.T) {
	data, err := os.ReadFile("../../tests/field-values.json")
	if err != nil {
		t.Fatal(err)
	}
	var vectors [][]any
	if err = json.Unmarshal(data, &vectors); err != nil {
		t.Fatal(err)
	}
	for _, v := range vectors {
		t.Run(v[0].(string), func(t *testing.T) {
			fields, _, err := parseFields("sample:" + v[0].(string))
			if err != nil {
				t.Fatal(err)
			}
			f := fields["sample"]
			if err = f.Validate(v[1]); err != nil {
				t.Fatal(err)
			}
			for i, bad := range v[2].([]any) {
				if f.Validate(bad) == nil {
					t.Errorf("accepted invalid sample %d", i)
				}
			}
		})
	}
}

func TestNumberingShorthand(t *testing.T) {
	fields, _, err := parseFields("serial:sequence(gapless,reserveUntil:approved,voidOn:cancelled)")
	if err != nil {
		t.Fatal(err)
	}
	n := fields["serial"].Numbering
	if !n.Gapless || n.ReserveUntil != "approved" || n.VoidOn != "cancelled" || n.Format != "{number}" || n.Start != 1 {
		t.Fatal(n)
	}
	for _, args := range []string{"gapless,gapless", "voidOn:approved,voidOn:cancelled", "gapless:no", "unknown", "reserveUntil:"} {
		if _, _, err := parseFields("serial:sequence(" + args + ")"); err == nil {
			t.Fatal(args)
		}
	}
}
