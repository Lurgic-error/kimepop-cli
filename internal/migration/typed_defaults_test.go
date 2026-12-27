package migration

import (
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"testing"
)

func TestExactRevisionScope(t *testing.T) {
	m := schema.Module{Key: "sale", ID: "saleId", Spec: schema.Spec{Fields: map[string]schema.Field{}}}
	p := FromModules(t.TempDir(), "billing", "sqlite", false, map[string]schema.Module{"sale": m})
	original := schema.Field{Type: "quantity", Scale: 2, Precision: 10, Units: []string{"kg"}, Default: map[string]any{"value": "1.00", "unit": "kg"}}
	fingerprint := func(f schema.Field) string {
		t.Helper()
		p.Modules[0].Fields["weight"] = f
		bases, err := baseSignatures(p.Modules)
		if err != nil {
			t.Fatal(err)
		}
		return bases["sale.weight"]
	}
	base := fingerprint(original)
	if guided(original) || base == "" {
		t.Fatal("exact defaults need a separate review from bulk edits")
	}
	next := original
	next.Default = map[string]any{"value": "2.00", "unit": "kg"}
	next.MinExact = "1.50"
	if fingerprint(next) != base {
		t.Fatal("changed default or bounds should be reviewed")
	}
	for _, edit := range []func(*schema.Field){
		func(f *schema.Field) { f.Units = []string{"grams"} },
		func(f *schema.Field) { f.Scale = 3 },
		func(f *schema.Field) { f.Precision = 12 },
		func(f *schema.Field) { f.Required = true },
		func(f *schema.Field) { f.Classification = "internal" },
		func(f *schema.Field) { f.Immutable = true },
		func(f *schema.Field) { f.Array = true },
	} {
		changed := original
		edit(&changed)
		if fingerprint(changed) == base {
			t.Fatalf("unsafe revision: %#v", changed)
		}
	}
}
