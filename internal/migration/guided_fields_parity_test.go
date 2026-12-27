package migration

import (
	"database/sql"
	"io"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

// Missing id means a bulk fill. An explicit empty id must never widen a
// correction to every row, even if an otherwise valid bulk token is supplied.
func TestGuidedFieldsRejectIAMAndBlankIDs(t *testing.T) {
	modules := map[string]schema.Module{}
	protected := strings.Fields("users user roles role sessions session auth permissions permission accounts account credentials credential Users custom legacy")
	for _, key := range append([]string{"order"}, protected...) {
		m := schema.Module{Key: key, ID: "rowId", Spec: schema.Spec{Name: key, Fields: map[string]schema.Field{"active": {Type: "boolean"}}}}
		if key == "custom" {
			m.Domain = "iam"
		}
		if key == "legacy" {
			m.IAM = true
		}
		modules[key] = m
	}
	root := t.TempDir()
	project := FromModules(root, "catalog", "sqlite", false, modules)
	dsn := filepath.Join(root, "catalog.db")
	t.Setenv("DATABASE_URL", dsn)
	t.Setenv("KIMEPOP_MIGRATION_ACTOR", "operator")
	for _, args := range [][]string{{"create", "baseline"}, {"apply"}} {
		if err := project.Run(t.Context(), args, false, io.Discard); err != nil {
			t.Fatal(err)
		}
	}
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for key := range modules {
		if _, err := db.Exec(`INSERT INTO kp_records VALUES (?, 'one',1,'{"rowId":"one","version":1}')`, key); err != nil {
			t.Fatal(err)
		}
	}
	const fill = `[{"field":"active","value":true}]`
	good, err := project.MigrateFields(t.Context(), "order", []byte(fill), "")
	if err != nil || good.Approval == "" || good.Changes != 1 {
		t.Fatal("normal module not eligible", err)
	}
	reject := func(key, input, reason string) {
		t.Helper()
		for _, token := range []string{"", good.Approval} {
			plan, err := project.MigrateFields(t.Context(), key, []byte(input), token)
			if err == nil || !strings.Contains(err.Error(), reason) || plan.Approval != "" || plan.Applied != 0 || len(plan.Rows) != 0 {
				t.Errorf("%s exposed rows or accepted an unsafe correction (apply=%t)", key, token != "")
			}
		}
	}
	for _, key := range protected {
		reject(key, fill, "protected identity")
	}
	for _, id := range []string{`""`, `"  "`, `"\t"`, `null`} {
		reject("order", `[{"id":`+id+`,"field":"active","value":true}]`, "corrections")
	}
	var changed int
	if err := db.QueryRow(`SELECT (SELECT count(*) FROM kp_records WHERE version<>1 OR json_type(data,'$.active') IS NOT NULL)+(SELECT count(*) FROM kp_audit)`).Scan(&changed); err != nil || changed != 0 {
		t.Fatal("rejected review changed records or audit", changed, err)
	}
}
