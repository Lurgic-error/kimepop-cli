package store

import (
	"slices"
	"strings"
	"testing"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func TestNativeSQLPlan(t *testing.T) {
	for _, postgres := range []bool{false, true} {
		tx := transaction{postgres: postgres, projections: map[string]projection{}}
		for key, fields := range map[string]map[string]schema.Field{
			"team":   {"title": {Type: "string"}},
			"member": {"data": {Type: "string"}, "team": {Type: "ref", To: "team"}, "rank": {Type: "integer"}},
		} {
			plan, _, err := projectionFor(schema.Module{Key: key, Spec: schema.Spec{Storage: "relational", Fields: fields}}, postgres)
			if err != nil {
				t.Fatal(err)
			}
			tx.projections[key] = plan
		}
		query := app.Query{Equal: map[string]string{"data": "marker"}, ReferenceField: "team", IDs: []string{"idOne", "idTwo"}, Sort: []app.Order{{Field: "rank", Numeric: true, Descending: true}}}
		stmt, args, err := tx.visitStatement("member", query)
		if err != nil || !strings.Contains(stmt, `JOIN kp_native_team parent ON parent.id=n."team"`) || !strings.Contains(stmt, "kp_c0 = ") || !strings.Contains(stmt, "kp_c2 IN (") || !strings.Contains(stmt, "ORDER BY kp_c1 DESC") || strings.Contains(stmt, "marker") || !slices.Contains(args, any("marker")) {
			t.Fatal("expected a parameterized native reverse join with typed filter and sort", err)
		}
		stmt, args, err = tx.visitStatement("team", app.Query{IDs: []string{"targetID"}, From: &app.SourceLink{Module: "member", Field: "team", IDs: []string{"sourceID"}}})
		if err != nil || !strings.Contains(stmt, `JOIN (SELECT DISTINCT "team" AS kp_link FROM kp_native_member`) || strings.Contains(stmt, "sourceID") || !slices.Contains(args, any("sourceID")) || !slices.Contains(args, any("targetID")) {
			t.Fatal("expected a bounded native forward join", err)
		}
	}
}
