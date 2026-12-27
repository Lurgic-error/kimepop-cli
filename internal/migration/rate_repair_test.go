package migration

import (
	"encoding/json"
	"reflect"
	"testing"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func TestTieredRateRepairRetainsCapturedTerms(t *testing.T) {
	for _, reconcile := range []bool{false, true} {
		label := "legacy"
		if reconcile {
			label = "declared"
		}
		t.Run(label, func(t *testing.T) {
			points := 500
			terms := schema.Formula{Op: "tierCharge", Args: []string{"cost", "currency", "measure"}, Version: 1, Rounding: "halfEven",
				Rate: &schema.TierRate{Unit: "item", Currency: "USD", Effective: "2023-01-01", Bands: []schema.RateBand{{From: "0", BPS: &points}}}}
			if reconcile {
				diff := "0.01"
				terms.Args = append(terms.Args, "declared")
				terms.Rate.Tolerance = &diff
			}
			m := app.Module{Module: schema.Module{Key: "claim", ID: "claimId", Calculations: []string{"fee"}, Spec: schema.Spec{Fields: map[string]schema.Field{
				"cost": {Type: "decimal", Precision: 18, Scale: 2}, "currency": {Type: "string"}, "measure": {Type: "string"},
				"declared": {Type: "decimal", Precision: 18, Scale: 2}, "fee": {Type: "decimal", Precision: 18, Scale: 2, Computed: &terms},
			}}}}
			original := app.Record{"claimId": "one", "cost": "10.10", "currency": "USD", "measure": "item", "declared": "0.51", "createdAt": "2023-07-01T09:00:00Z", "metadata": app.Record{"other": "retained"}}
			if err := app.CalculateFormulas(m, original); err != nil {
				t.Fatal(err)
			}
			encoded, err := json.Marshal(original)
			if err != nil {
				t.Fatal(err)
			}
			fresh := func() app.Record {
				var row app.Record
				if err := json.Unmarshal(encoded, &row); err != nil {
					t.Fatal(err)
				}
				return row
			}
			verify := func() {
				t.Helper()
				row := fresh()
				patch, changes, err := recalculate(m, row)
				if err != nil || len(changes) != 0 || len(patch) != 0 || !reflect.DeepEqual(row, fresh()) {
					t.Fatal("a calculated row was not recognized as current")
				}
			}
			verify()
			// A new-record rate can never reprice an existing captured charge.
			points = 1000
			terms.Version = 2
			terms.Rate.Effective = "2024-01-01"
			verify()
			row := fresh()
			row["fee"] = "0.99"
			patch, changes, err := recalculate(m, row)
			if err != nil || len(changes) != 1 || patch["fee"] != "0.50" || changes[0].Reason != "Formula v1" {
				t.Fatal("expected recalculation from original terms")
			}
			meta, _ := formulaJSON(patch["metadata"])
			if !reflect.DeepEqual(meta, fresh()["metadata"]) || row["fee"] != "0.99" || patch["createdAt"] != nil {
				t.Fatal("a repair changed historical metadata or mutated the original row")
			}
			for _, change := range []func(app.Record, app.Record){
				func(r, d app.Record) { delete(r, "createdAt") },
				func(r, d app.Record) { r["createdAt"] = "2025-01-01T00:00:00Z" },
				func(r, d app.Record) { delete(d, "ratePolicy") },
				func(r, d app.Record) { delete(d, "inputs") },
				func(r, d app.Record) { d["inputs"].(app.Record)["cost"] = "10.09" },
				func(r, d app.Record) { d["ratePolicy"].(app.Record)["version"] = float64(3) },
				func(r, d app.Record) { d["ratePolicy"].(app.Record)["args"] = []any{"unexpected"} },
				func(r, d app.Record) { d["scale"] = float64(3) },
				func(r, d app.Record) { delete(r, "metadata") },
			} {
				bad := fresh()
				detail := bad["metadata"].(app.Record)["calculations"].(app.Record)["fee"].(app.Record)
				change(bad, detail)
				if _, _, err := recalculate(m, bad); err == nil {
					t.Fatal("accepted incomplete or inconsistent pricing history")
				}
			}
		})
	}
}
