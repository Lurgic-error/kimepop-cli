package migration

import (
	"database/sql"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestNativeConversion(t *testing.T) {
	dsn := filepath.Join(t.TempDir(), "app.db")
	t.Setenv("DATABASE_URL", dsn)
	p := FromModules(t.TempDir(), "billing", "sqlite", false, map[string]schema.Module{"sale": {Key: "sale", ID: "saleId", Spec: schema.Spec{Fields: map[string]schema.Field{"code": {Type: "string", Required: true, Unique: true}}}}})
	run := func(args ...string) {
		t.Helper()
		if err := p.Run(t.Context(), args, false, io.Discard); err != nil {
			t.Fatal(err)
		}
	}
	run("create", "initial")
	run("apply")
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err = db.Exec(`INSERT INTO kp_records(module,id,version,data) VALUES('sale','a',1,'{"code":"fruit","version":1}')`); err != nil {
		t.Fatal(err)
	}
	p.Modules[0].Storage = "relational"
	run("create", "to-native")
	run("apply")
	run("verify")
	var code string
	if err = db.QueryRow("SELECT code FROM kp_native_sale").Scan(&code); err != nil || code != "fruit" {
		t.Fatal(err, code)
	}
	if err = p.Run(t.Context(), []string{"rollback"}, false, io.Discard); err == nil {
		t.Fatal("unsafe down")
	}
}
func TestNativeAdoptionRequiresMigration(t *testing.T) {
	dsn := filepath.Join(t.TempDir(), "app.db")
	p := FromModules(t.TempDir(), "billing", "sqlite", false, map[string]schema.Module{"sale": {Key: "sale", ID: "saleId", Spec: schema.Spec{Fields: map[string]schema.Field{"code": {Type: "string"}}}}})
	db, err := store.Open(t.Context(), "sqlite", dsn, p.Modules)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`INSERT INTO kp_records(module,id,version,data) VALUES('sale','a',1,'{"code":"example"}')`)
	db.Close()
	if err != nil {
		t.Fatal(err)
	}
	p.Modules[0].Storage = "relational"
	if db, err = store.Open(t.Context(), "sqlite", dsn, p.Modules); err == nil {
		db.Close()
		t.Fatal("silently converted populated database")
	}
}
func TestBatchedDefaults(t *testing.T) {
	dsn := filepath.Join(t.TempDir(), "app.db")
	t.Setenv("DATABASE_URL", dsn)
	p := FromModules(t.TempDir(), "billing", "sqlite", false, map[string]schema.Module{"sale": {Key: "sale", ID: "saleId", Spec: schema.Spec{Fields: map[string]schema.Field{"code": {Type: "string"}}}}})
	run := func(args ...string) string {
		t.Helper()
		var out strings.Builder
		if err := p.Run(t.Context(), args, false, &out); err != nil {
			t.Fatal(err)
		}
		return out.String()
	}
	run("create", "initial")
	run("apply")
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err = db.Exec(`INSERT INTO kp_records(module,id,version,data) VALUES('sale','a',1,'{"saleId":"a","version":1}'),('sale','b',1,'{"saleId":"b","version":1}'),('sale','c',1,'{"saleId":"c","version":1,"kind":"Special"}')`); err != nil {
		t.Fatal(err)
	}
	p.Modules[0].Fields["kind"] = schema.Field{Type: "string", Default: "Normal", Required: true}
	run("create", "new-kind")
	t.Setenv("KIMEPOP_MIGRATION_BATCH", "1")
	t.Setenv("KIMEPOP_MIGRATION_ACTOR", "operator")
	if err = p.Run(t.Context(), []string{"backfill", "sale.kind"}, true, io.Discard); err != nil {
		t.Fatal(err)
	}
	for _, want := range []int{1, 2, 2} {
		run("backfill", "sale.kind")
		var n int
		if err = db.QueryRow("SELECT count(*) FROM kp_records WHERE version=2 AND data->>'kind'='Normal'").Scan(&n); err != nil || n != want {
			t.Fatal("resume", n, want, err)
		}
		if err = db.QueryRow("SELECT count(*) FROM kp_audit WHERE event->>'eventName'='MIGRATION_BACKFILL'").Scan(&n); err != nil || n != want {
			t.Fatal("audit", n, want, err)
		}
	}
	run("apply")
	run("verify")
	if err = p.Run(t.Context(), []string{"backfill", "sale.kind"}, false, io.Discard); err == nil {
		t.Fatal("post-migration backfill allowed")
	}
	t.Setenv("KIMEPOP_BACKUP_PATH", filepath.Join(t.TempDir(), "copy.db"))
	run("backup")
	t.Setenv("DATABASE_URL", os.Getenv("KIMEPOP_BACKUP_PATH"))
	run("verify")
	if err = p.Run(t.Context(), []string{"backup"}, false, io.Discard); err == nil {
		t.Fatal("overwrote snapshot")
	}
}

func TestExpandContract(t *testing.T) {
	dsn := filepath.Join(t.TempDir(), "app.db")
	t.Setenv("DATABASE_URL", dsn)
	p := FromModules(t.TempDir(), "sales", "sqlite", false, map[string]schema.Module{"sale": {Key: "sale", ID: "saleId", Spec: schema.Spec{Fields: map[string]schema.Field{"note": {Type: "string"}}}}})
	run := func(args ...string) string {
		t.Helper()
		var out strings.Builder
		if err := p.Run(t.Context(), args, false, &out); err != nil {
			t.Fatal(err)
		}
		return out.String()
	}
	run("create", "baseline")
	run("apply")
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err = db.Exec(`INSERT INTO kp_records(module,id,version,data) VALUES('sale','a',1,'{"saleId":"a","version":1}')`); err != nil {
		t.Fatal(err)
	}
	f := schema.Field{Type: "string", Default: "Standard"}
	p.Modules[0].Fields["class"] = f
	run("create", "expand")
	run("apply")
	f.Required = true
	p.Modules[0].Fields["class"] = f
	run("create", "contract")
	if err = p.Run(t.Context(), []string{"apply"}, false, io.Discard); err == nil || !strings.Contains(err.Error(), "backfill required") {
		t.Fatal("contracted too soon", err)
	}
	t.Setenv("KIMEPOP_MIGRATION_ACTOR", "operator")
	run("backfill", "sale.class")
	run("apply")
	run("verify")
	plan := run("rollback-plan")
	if !strings.Contains(plan, "restore") || !strings.Contains(plan, "000002-expand.json") || !strings.Contains(plan, "migrate verify") {
		t.Fatal(plan)
	}
	f.Required = false
	p.Modules[0].Fields["class"] = f
	if err = p.Run(t.Context(), []string{"create", "unsafe"}, false, io.Discard); err == nil {
		t.Fatal("unreviewed relaxation")
	}
}
func TestRepairOrphan(t *testing.T) {
	dsn := filepath.Join(t.TempDir(), "app.db")
	t.Setenv("DATABASE_URL", dsn)
	p := FromModules(t.TempDir(), "sales", "sqlite", false, map[string]schema.Module{"sale": {Key: "sale", ID: "saleId", Spec: schema.Spec{Fields: map[string]schema.Field{"source": {Type: "ref", To: "sale", OnDelete: "unlink"}}}}})
	run := func(args ...string) error { return p.Run(t.Context(), args, false, io.Discard) }
	if err := run("create", "baseline"); err != nil {
		t.Fatal(err)
	}
	if err := run("apply"); err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err = db.Exec(`INSERT INTO kp_records(module,id,version,data) VALUES('sale','a',1,'{"saleId":"a","version":1,"source":"absent"}'),('sale','b',1,'{"saleId":"b","version":1,"source":"a"}')`); err != nil {
		t.Fatal(err)
	}
	t.Setenv("KIMEPOP_MIGRATION_ACTOR", "")
	if run("verify") == nil || run("repair", "sale.source") == nil {
		t.Fatal("unsafe repair")
	}
	t.Setenv("KIMEPOP_MIGRATION_ACTOR", "operator")
	for range 2 {
		if err = run("repair", "sale.source"); err != nil {
			t.Fatal(err)
		}
	}
	if err = run("verify"); err != nil {
		t.Fatal(err)
	}
	var count int
	if err = db.QueryRow(`SELECT count(*) FROM kp_audit WHERE id='a' AND event->>'eventName'='REFERENCE_UNLINKED'`).Scan(&count); err != nil || count != 1 {
		t.Fatal(count, err)
	}
	if err = db.QueryRow(`SELECT count(*) FROM kp_records WHERE id='b' AND version=1 AND data->>'source'='a'`).Scan(&count); err != nil || count != 1 {
		t.Fatal(count, err)
	}
}

func TestNativeRejectsCoercion(t *testing.T) {
	dsn := filepath.Join(t.TempDir(), "app.db")
	t.Setenv("DATABASE_URL", dsn)
	p := FromModules(t.TempDir(), "sales", "sqlite", false, map[string]schema.Module{"sale": {Key: "sale", ID: "saleId", Spec: schema.Spec{Fields: map[string]schema.Field{"qty": {Type: "integer"}}}}})
	run := func(args ...string) error { return p.Run(t.Context(), args, false, io.Discard) }
	if err := run("create", "baseline"); err != nil {
		t.Fatal(err)
	}
	if err := run("apply"); err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err = db.Exec(`INSERT INTO kp_records(module,id,version,data) VALUES('sale','a',1,'{"qty":"invalid"}')`); err != nil {
		t.Fatal(err)
	}
	p.Modules[0].Storage = "relational"
	if err = run("create", "native"); err != nil {
		t.Fatal(err)
	}
	if err = run("apply"); err == nil {
		t.Fatal("silently coerced malformed integer")
	}
	if _, err = db.Exec(`UPDATE kp_records SET data='{"qty":12}'`); err != nil {
		t.Fatal(err)
	}
	if err = run("apply"); err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec(`UPDATE kp_records SET data='{"qty":45}'`); err != nil {
		t.Fatal(err)
	}
	if run("verify") == nil {
		t.Fatal("duplicate authoritative source allowed")
	}
}
