package migration

import (
	"context"
	"database/sql"
	"io"
	"path/filepath"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func TestGuidedFields(t *testing.T) {
	ctx := context.Background()
	dsn := filepath.Join(t.TempDir(), "app.db")
	t.Setenv("DATABASE_URL", dsn)
	fields := map[string]schema.Field{"sku": {Type: "string", Required: true, Unique: true}}
	p := FromModules(t.TempDir(), "catalog", "sqlite", false, map[string]schema.Module{"item": {Key: "item", ID: "itemId", Spec: schema.Spec{Fields: fields}}})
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
		if _, err := db.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO kp_records VALUES ('item','one',1,'{"itemId":"one","sku":"old","version":1}'),('item','two',1,'{"itemId":"two","sku":"valid","version":1}')`)
	min := 5
	fields["sku"] = schema.Field{Type: "string", Required: true, Unique: true, MinLength: &min}
	fields["active"] = schema.Field{Type: "boolean", Default: false}
	if err := run("create", "limits"); err != nil {
		t.Fatal(err)
	}
	if run("apply") == nil {
		t.Fatal("invalid records allowed")
	}
	review := func(input, token string) (FieldPlan, error) {
		return p.MigrateFields(ctx, "item", []byte(input), token)
	}
	for _, input := range []string{`[]`, `[{"id":"one","field":"sku","value":"valid"}]`, `[{"id":"two","field":"sku","value":"other"}]`} {
		plan, err := review(input, "")
		if err == nil && (plan.Approval != "" || len(plan.Issues) == 0) {
			t.Fatal("unsafe preview", plan)
		}
	}
	input := `[{"id":"one","field":"sku","value":"fixed"}]`
	plan, err := review(input, "")
	if err != nil || len(plan.Approval) != 64 || plan.Changes != 2 {
		t.Fatal(plan, err)
	}
	if _, err := review(input, plan.Approval); err == nil {
		t.Fatal("missing actor")
	}
	t.Setenv("KIMEPOP_MIGRATION_ACTOR", "operator")
	exec(`UPDATE kp_records SET data=json_set(data,'$.sku','other') WHERE id='two'`)
	if _, err := review(input, plan.Approval); err == nil {
		t.Fatal("stale approval")
	}
	plan, err = review(input, "")
	if err != nil {
		t.Fatal(err)
	}
	exec(`CREATE TRIGGER fail_audit BEFORE INSERT ON kp_audit WHEN new.id='two' BEGIN SELECT RAISE(ABORT,'stop'); END`)
	if _, err := review(input, plan.Approval); err == nil {
		t.Fatal("audit failure ignored")
	}
	exec("DROP TRIGGER fail_audit")
	result, err := review(input, plan.Approval)
	if err != nil || result.Applied != 2 {
		t.Fatal(result, err)
	}
	if _, err := review(input, plan.Approval); err == nil {
		t.Fatal("replay")
	}
	var count int
	if err = db.QueryRow(`SELECT count(*) FROM kp_records WHERE version=2 AND json_extract(data,'$.active')=0`).Scan(&count); err != nil || count != 2 {
		t.Fatal(count, err)
	}
	for _, cmd := range []string{"apply", "verify"} {
		if err := run(cmd); err != nil {
			t.Fatal(err)
		}
	}
	fields["sku"] = schema.Field{Type: "integer"}
	if run("create", "unsafe") == nil {
		t.Fatal("destructive migration")
	}
}
func TestFillMissing(t *testing.T) {
	p := FromModules(t.TempDir(), "store", "sqlite", false, map[string]schema.Module{"item": {Key: "item", ID: "itemId", Spec: schema.Spec{Fields: map[string]schema.Field{"source": {Type: "string"}, "label": {Type: "string"}, "enabled": {Type: "boolean"}, "private": {Type: "string", Internal: true}}}}})
	t.Setenv("DATABASE_URL", filepath.Join(p.Root, "app.db"))
	t.Setenv("KIMEPOP_MIGRATION_ACTOR", "operator")
	for _, args := range [][]string{{"create", "baseline"}, {"apply"}} {
		if err := p.Run(t.Context(), args, false, io.Discard); err != nil {
			t.Fatal(err)
		}
	}
	db, err := sql.Open("sqlite", filepath.Join(p.Root, "app.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	_, err = db.Exec(`insert into kp_records values('item','a',1,'{"itemId":"a","version":1,"source":"original"}'),('item','b',1,'{"itemId":"b","version":1,"label":"keep","enabled":true}')`)
	if err != nil {
		t.Fatal(err)
	}
	for _, malformed := range []string{`[{"id":"","field":"label","value":"all"}]`, `[{"id":null,"field":"label","value":"all"}]`, `[{"field":"label","value":"all","from":""}]`, `[{"field":"label","field":"enabled","value":false}]`} {
		if _, err := p.MigrateFields(t.Context(), "item", []byte(malformed), ""); err == nil {
			t.Errorf("invalid row correction interpreted as a bulk fill")
		}
	}
	values := []byte(`[{"field":"label","from":"source"},{"field":"enabled","value":false}]`)
	plan, err := p.MigrateFields(t.Context(), "item", values, "")
	if err != nil || plan.Changes != 1 || plan.Skipped != 1 || plan.Approval == "" {
		t.Fatal(plan, err)
	}
	if _, err = p.MigrateFields(t.Context(), "item", []byte(`[{"field":"label","from":"private"}]`), ""); err == nil {
		t.Fatal("private input")
	}
	if _, err = p.MigrateFields(t.Context(), "item", values, plan.Approval); err != nil {
		t.Fatal(err)
	}
	var count int
	if err := db.QueryRow(`select count(*) from kp_records where version=2 and json_extract(data,'$.label')='original' and json_extract(data,'$.enabled')=0`).Scan(&count); err != nil || count != 1 {
		t.Fatal(count, err)
	}
}

func TestReviewCompositeConstraint(t *testing.T) {
	idx := schema.Index{Fields: map[string]schema.IndexDirection{"tenantCode": 1, "stock": -1}}
	idx.Options.Unique = true
	m := schema.Module{Key: "product", ID: "productId", Spec: schema.Spec{Fields: map[string]schema.Field{"tenantCode": {Type: "string"}, "stock": {Type: "integer", Default: float64(0)}}, Indexes: []schema.Index{idx}}}
	p := FromModules(t.TempDir(), "catalog", "mongodb", false, map[string]schema.Module{"product": m})
	rows := []legacyNumber{{"one", 1, map[string]any{"version": 1, "productId": "one", "tenantCode": "north", "stock": float64(0)}}, {"two", 1, map[string]any{"version": 1, "productId": "two", "tenantCode": "north"}}}
	var plan FieldPlan
	if err := plan.review(p.Modules[0], rows, nil, nil, "", "", nil); err != nil {
		t.Fatal(err)
	}
	if plan.Approval != "" || len(plan.Issues) != 1 {
		t.Fatal("duplicate after fill did not block approval")
	}
	rows[1].Data["tenantCode"] = "south"
	plan = FieldPlan{}
	if err := plan.review(p.Modules[0], rows, nil, nil, "", "", nil); err != nil {
		t.Fatal(err)
	}
	if plan.Approval == "" || len(plan.Issues) != 0 {
		t.Fatal("distinct key incorrectly blocked")
	}
}

func TestTypedTransform(t *testing.T) {
	no := false
	p := FromModules(t.TempDir(), "shop", "sqlite", false, map[string]schema.Module{"item": {Key: "item", ID: "itemId", Spec: schema.Spec{Fields: map[string]schema.Field{"region": {Type: "string", Unique: true}, "enabled": {Type: "boolean"}, "count": {Type: "integer"}, "old": {Type: "string", Updatable: &no}, "hidden": {Type: "text", Internal: true}}}}})
	t.Setenv("DATABASE_URL", filepath.Join(p.Root, "app.db"))
	t.Setenv("KIMEPOP_MIGRATION_ACTOR", "fixture")
	for _, args := range [][]string{{"create", "baseline"}, {"apply"}} {
		if err := p.Run(t.Context(), args, false, io.Discard); err != nil {
			t.Fatal(err)
		}
	}
	db, err := sql.Open("sqlite", filepath.Join(p.Root, "app.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err = db.Exec(`INSERT INTO kp_records VALUES('item','a',1,'{"itemId":"a","version":1,"region":" local ","enabled":false,"count":0}'),('item','b',1,'{"itemId":"b","version":1,"region":"remote"}'),('item','c',1,'{"itemId":"c","version":1}')`); err != nil {
		t.Fatal(err)
	}
	run := func(input, token string) (FieldPlan, error) {
		return p.MigrateFields(t.Context(), "item", []byte(input), token)
	}
	for _, bad := range []string{`{"field":"region","match":null,"value":"all"}`, `{"field":"count","transform":"trim"}`, `{"field":"old","match":"x","value":"y"}`, `{"field":"region","transform":"script"}`, `{"field":"enabled","match":"false","value":true}`, `{"field":"hidden","transform":"trim"}`, `{"field":"region","transform":"trim","value":"x"}`} {
		if _, err = run("["+bad+"]", ""); err == nil {
			t.Errorf("accepted %s", bad)
		}
	}
	collision, err := run(`[{"field":"region","match":" local ","value":"remote"}]`, "")
	if err != nil || collision.Approval != "" || len(collision.Issues) != 1 {
		t.Fatal(err, collision)
	}
	input := `[{"field":"region","transform":"trim"},{"field":"enabled","match":false,"value":true},{"field":"count","match":0,"value":1}]`
	plan, err := run(input, "")
	if err != nil || plan.Changes != 1 || plan.Skipped != 2 || len(plan.Rows) != 3 || plan.Approval == "" {
		t.Fatal(err, plan)
	}
	for _, r := range plan.Rows {
		if r.Field == "region" && r.Value != nil {
			t.Fatal("leaked old or trimmed text")
		}
	}
	if after, err := run(input, plan.Approval); err != nil || after.Applied != 1 {
		t.Fatal(err)
	}
	if _, err := run(input, plan.Approval); err == nil {
		t.Fatal("replay")
	}
	var count int
	if err = db.QueryRow(`SELECT count(*) FROM kp_records WHERE version=2 AND json_extract(data,'$.region')='local' AND json_extract(data,'$.enabled')=1 AND json_extract(data,'$.count')=1`).Scan(&count); err != nil || count != 1 {
		t.Fatal(err, count)
	}
}
