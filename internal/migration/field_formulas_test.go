package migration

import (
	"context"
	"database/sql"
	"encoding/json"
	"io"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func formulaModule() schema.Module {
	f := func(op string, names ...string) schema.Field {
		return schema.Field{Type: "decimal", Precision: 14, Scale: 2, Computed: &schema.Formula{Op: op, Args: names, Version: 2}}
	}
	return schema.Module{Key: "sale", ID: "saleId", Spec: schema.Spec{Fields: map[string]schema.Field{
		"units": {Type: "integer", Required: true}, "cost": {Type: "decimal", Precision: 10, Scale: 2, Required: true},
		"total": f("multiply", "units", "cost"), "adjusted": f("add", "total", "cost"),
		"optional": {Type: "boolean", Default: false},
	}}}
}

func TestReviewedFormulaRepair(t *testing.T) {
	ctx := context.Background()
	dsn := filepath.Join(t.TempDir(), "app.db")
	t.Setenv("DATABASE_URL", dsn)
	m := formulaModule()
	original := m.Fields["total"].Computed
	original.Op = "add"
	original.Version = 1
	p := FromModules(t.TempDir(), "catalog", "sqlite", false, map[string]schema.Module{"sale": m})
	run := func(args ...string) error { return p.Run(ctx, args, false, io.Discard) }
	for _, args := range [][]string{{"create", "baseline"}, {"apply"}} {
		if err := run(args...); err != nil {
			t.Fatal(err)
		}
	}
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	exec := func(q string) {
		t.Helper()
		if _, e := db.Exec(q); e != nil {
			t.Fatal(e)
		}
	}
	exec(`INSERT INTO kp_records VALUES ('sale','one',1,'{"saleId":"one","units":3,"cost":"19.25","total":"22.25","adjusted":"41.50","version":1,"metadata":{"other":"keep"}}'),('sale','two',1,'{"saleId":"two","units":0,"cost":"21.00","version":1}')`)
	original.Op = "multiply"
	original.Version = 2
	if err := run("create", "calculate"); err != nil {
		t.Fatal(err)
	}
	if run("apply") == nil {
		t.Fatal("stale outputs applied")
	}
	preview := func(token string) (FieldPlan, error) { return p.RecalculateFields(ctx, "sale", token) }
	if _, err := p.MigrateFields(ctx, "sale", []byte("[]"), ""); err == nil {
		t.Fatal("implicit repair")
	}
	initial, err := preview("")
	if err != nil || len(initial.Approval) != 64 || initial.Changes != 2 || len(initial.Rows) != 4 || initial.Format != "formulas" {
		t.Fatal(initial, err)
	}
	raw, _ := json.Marshal(initial)
	if strings.Contains(string(raw), "19.25") || strings.Contains(string(raw), "keep") {
		t.Fatal("operand leaked")
	}
	if _, err := preview(initial.Approval); err == nil {
		t.Fatal("missing actor")
	}
	t.Setenv("KIMEPOP_MIGRATION_ACTOR", "operator")
	exec(`UPDATE kp_records SET data=json_set(data,'$.units',4) WHERE id='one'`)
	if _, err := preview(initial.Approval); err == nil {
		t.Fatal("changed since preview")
	}
	fresh, err := preview("")
	if err != nil || fresh.Approval == "" {
		t.Fatal(fresh, err)
	}
	exec(`CREATE TRIGGER fail_audit BEFORE INSERT ON kp_audit WHEN new.id='two' BEGIN SELECT RAISE(ABORT,'stop'); END`)
	if _, err := preview(fresh.Approval); err == nil {
		t.Fatal("audit failure ignored")
	}
	exec("DROP TRIGGER fail_audit")
	if done, err := preview(fresh.Approval); err != nil || done.Applied != 2 {
		t.Fatal(done, err)
	}
	if _, err := preview(fresh.Approval); err == nil {
		t.Fatal("replay")
	}
	if after, err := preview(""); err != nil || after.Changes != 0 || after.Approval != "" {
		t.Fatal(after, err)
	}
	var count int
	if err := db.QueryRow(`SELECT count(*) FROM kp_records WHERE version=2 AND json_extract(data,'$.metadata.formulaVersions.total')=2 AND json_type(data,'$.optional') IS NULL AND (id='two' OR (json_extract(data,'$.total')='77.00' AND json_extract(data,'$.adjusted')='96.25' AND json_extract(data,'$.metadata.other')='keep'))`).Scan(&count); err != nil || count != 2 {
		t.Fatal(count, err)
	}
	for _, cmd := range []string{"apply", "verify"} {
		if err := run(cmd); err != nil {
			t.Fatal(err)
		}
	}
	original.Version++
	if err := run("create", "refresh"); err != nil || run("apply") == nil {
		t.Fatal("formula version mismatch", err)
	}
	if after, err := preview(""); err != nil || after.Changes != 2 || len(after.Rows) != 2 {
		t.Fatal(after, err)
	}
}

func TestFormulaRepairGuards(t *testing.T) {
	for _, mutate := range []func(*schema.Module){
		func(m *schema.Module) { m.Fields["units"] = schema.Field{Type: "integer", ReadPermission: "team:read"} },
		func(m *schema.Module) { m.Fields["units"] = schema.Field{Type: "integer", Internal: true} },
		func(m *schema.Module) { m.Fields["total"].Computed.Virtual = true },
		func(m *schema.Module) { m.Fields["total"].Computed.Args = []string{"units", "adjusted"} },
		func(m *schema.Module) { m.Fields["total"].Computed.Op = "script" },
		func(m *schema.Module) { m.QueryPolicy = &schema.QueryPolicy{Scope: map[string]string{"org": "org"}} },
		func(m *schema.Module) { m.AccessRules = []schema.AccessRule{{Name: "owner"}} },
		func(m *schema.Module) { m.IAM = true },
	} {
		m := formulaModule()
		mutate(&m)
		p := FromModules(t.TempDir(), "catalog", "sqlite", false, map[string]schema.Module{"sale": m})
		if _, err := p.RecalculateFields(context.Background(), "sale", ""); err == nil || strings.Contains(err.Error(), "database") {
			t.Fatal("allowed forbidden formula", err)
		}
	}
}
