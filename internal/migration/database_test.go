package migration

import (
	"bytes"
	"crypto/rand"
	"database/sql"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/stdlib"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func TestMigrationRepositories(t *testing.T) {
	t.Run("sqlite", func(t *testing.T) { repository(t, "sqlite", filepath.Join(t.TempDir(), "db.sqlite")) })
	t.Run("postgres", func(t *testing.T) {
		raw := os.Getenv("KIMEPOP_TEST_POSTGRES")
		if raw == "" {
			t.Skip("requires disposable PostgreSQL")
		}
		config, err := pgx.ParseConfig(raw)
		if err != nil {
			t.Fatal("invalid test configuration")
		}
		db := stdlib.OpenDB(*config)
		defer db.Close()
		scope := "migrate_" + strings.ToLower(rand.Text())
		if _, err = db.Exec("CREATE SCHEMA " + scope); err != nil {
			t.Fatal(err)
		}
		defer db.Exec("DROP SCHEMA " + scope + " CASCADE")
		config.RuntimeParams["search_path"] = scope
		dsn := stdlib.RegisterConnConfig(config)
		defer stdlib.UnregisterConnConfig(dsn)
		repository(t, "postgres", dsn)
	})
}

func repository(t *testing.T, driver, dsn string) {
	t.Setenv("DATABASE_URL", dsn)
	t.Setenv("TENANT_ID", "north")
	t.Setenv("JWT_AUDIENCE", "payments")
	p := FromModules(t.TempDir(), "payments", driver, true, map[string]schema.Module{"ticket": {Key: "ticket", ID: "ticketId", Spec: schema.Spec{Fields: map[string]schema.Field{"name": {Type: "string", Required: true}}}}})
	run := func(ok bool, args ...string) string {
		t.Helper()
		var buf bytes.Buffer
		err := p.Run(t.Context(), args, false, &buf)
		if ok != (err == nil) {
			t.Fatalf("%v returned %v", args, err)
		}
		return buf.String()
	}
	run(true, "create", "baseline")
	done := make(chan error, 2)
	for range 2 {
		go func() { done <- p.Run(t.Context(), []string{"apply"}, false, io.Discard) }()
	}
	for range 2 {
		if err := <-done; err != nil {
			t.Fatal(err)
		}
	}
	run(true, "verify")
	t.Setenv("TENANT_ID", "south")
	run(false, "apply")
	run(false, "status")
	t.Setenv("TENANT_ID", "north")
	if driver == "postgres" {
		driver = "pgx"
	}
	db, err := sql.Open(driver, dsn)
	if err != nil {
		t.Fatal("open")
	}
	defer db.Close()
	exec := func(q string) {
		t.Helper()
		if _, err := db.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO kp_records(module,id,version,data) VALUES('ticket','a',1,'{"name":"sample"}'),('ticket','b',1,'{"name":"sample"}')`)
	fields := p.Modules[0].Fields
	fields["code"] = schema.Field{Type: "string", Index: true}
	startup := func(want bool) {
		t.Helper()
		db, err := store.Open(t.Context(), driver, dsn, p.Modules, store.WithScope("north", "payments"), store.WithOutbox)
		if db != nil {
			db.Close()
		}
		if (err == nil) != want {
			t.Fatalf("managed database startup expected %t, got %v", want, err)
		}
	}
	run(true, "create", "index-code")
	startup(false)
	run(true, "apply")
	run(true, "verify")
	startup(true)
	run(true, "rollback")
	startup(false)
	run(true, "apply")
	fields["name"] = schema.Field{Type: "string", Required: true, Unique: true}
	run(true, "create", "unique-name")
	run(false, "apply")
	if got := run(true, "status"); !strings.Contains(got, "pending 000003") {
		t.Fatal(got)
	}
	exec("DELETE FROM kp_records WHERE id='b'")
	run(true, "apply")
	run(false, "rollback")
	fields["due"] = schema.Field{Type: "dateOnly", Required: true, Default: "2027-01-15"}
	run(true, "create", "due-date")
	run(false, "apply")
	t.Setenv("KIMEPOP_MIGRATION_ACTOR", "operator")
	if err := p.Run(t.Context(), []string{"backfill", "ticket.due"}, true, io.Discard); err != nil {
		t.Fatal(err)
	}
	var n int
	if err := db.QueryRow("SELECT COUNT(*) FROM kp_records WHERE data->>'due' IS NOT NULL").Scan(&n); err != nil || n != 0 {
		t.Fatal("dry run wrote records", err)
	}
	run(true, "backfill", "ticket.due")
	if err := db.QueryRow("SELECT COUNT(*) FROM kp_records WHERE data->>'due'='2027-01-15' AND version=2").Scan(&n); err != nil || n != 1 {
		t.Fatal("backfill", err)
	}
	for _, table := range []string{"kp_outbox", "kp_audit"} {
		if err := db.QueryRow("SELECT COUNT(*) FROM " + table).Scan(&n); err != nil || n != 1 {
			t.Fatal("batch side effects", table, n, err)
		}
	}
	run(true, "apply")
	run(true, "verify")
	exec("UPDATE kp_migrations SET checksum='changed' WHERE version=1")
	run(false, "verify")
	run(false, "apply")
}

func TestProjectionBackfill(t *testing.T) {
	t.Setenv("DATABASE_URL", filepath.Join(t.TempDir(), "adopt.db"))
	p := FromModules(t.TempDir(), "billing", "sqlite", false, map[string]schema.Module{"sale": {Key: "sale", ID: "saleId", Spec: schema.Spec{Fields: map[string]schema.Field{"price": {Type: "decimal", Precision: 20, Scale: 2}}}}})
	run := func(args ...string) {
		t.Helper()
		if err := p.Run(t.Context(), args, false, io.Discard); err != nil {
			t.Fatal(err)
		}
	}
	run("create", "initial")
	run("apply")
	db, err := sql.Open("sqlite", os.Getenv("DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err = db.Exec(`INSERT INTO kp_records(module,id,version,data) VALUES('sale','a',1,'{"price":"4.13"}')`); err != nil {
		t.Fatal(err)
	}
	p.Modules[0].Storage = "hybrid"
	p.Modules[0].Columns = []string{"price"}
	run("create", "add-typed-price")
	run("apply")
	run("verify")
	var amount string
	if err = db.QueryRow("SELECT price FROM kp_entity_sale WHERE id='a'").Scan(&amount); err != nil || amount != "4.13" {
		t.Fatal(amount, err)
	}
	if _, err = db.Exec("UPDATE kp_entity_sale SET price='8.00' WHERE id='a'"); err != nil {
		t.Fatal(err)
	}
	if err = p.Run(t.Context(), []string{"verify"}, false, io.Discard); err == nil {
		t.Fatal("projection mismatch undetected")
	}
}

func TestSchemaChecksAndRollbackProtectPersistedData(t *testing.T) {
	dsn := filepath.Join(t.TempDir(), "inventory.sqlite")
	t.Setenv("DATABASE_URL", dsn)
	p := FromModules(t.TempDir(), "inventory", "sqlite", false, map[string]schema.Module{"ticket": {Key: "ticket", ID: "ticketId", Spec: schema.Spec{Fields: map[string]schema.Field{"name": {Type: "string", Required: true}}}}})
	run := func(ok bool, args ...string) string {
		t.Helper()
		var buf bytes.Buffer
		err := p.Run(t.Context(), args, false, &buf)
		if ok != (err == nil) {
			t.Fatalf("%v returned %v", args, err)
		}
		return buf.String()
	}
	run(false, "check")
	if _, err := os.Stat(dsn); !os.IsNotExist(err) {
		t.Fatal("check created a database")
	}
	run(true, "create", "initial")
	run(true, "apply")
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	write := func(cmd string) {
		t.Helper()
		if _, err := db.Exec(cmd); err != nil {
			t.Fatal(err)
		}
	}
	write(`INSERT INTO kp_records(module,id,version,data) VALUES('ticket','one',1,'{"name":"private"}')`)
	run(false, "rollback-check")
	p.Modules[0].Fields["note"] = schema.Field{Type: "string", Required: true}
	run(false, "check")
	p.Modules[0].Fields["note"] = schema.Field{Type: "string"}
	if got := run(true, "check"); !strings.Contains(got, "checked 1") || strings.Contains(got, "private") {
		t.Fatal(got)
	}
	run(true, "create", "add-note")
	run(true, "check")
	run(false, "rollback-check")
	run(true, "apply")
	if got := run(true, "rollback-plan"); !strings.Contains(got, "Retire unused ticket.note") {
		t.Fatal(got)
	}
	run(true, "rollback-check")
	run(true, "verify")
	run(true, "rollback")
	run(false, "verify")
	run(true, "apply")
	run(true, "rollback-check")
	write(`UPDATE kp_records SET data='{"name":"private","note":"authored"}'`)
	run(false, "rollback-check")
	run(false, "rollback")
	run(true, "verify")
	var value string
	if err := db.QueryRow(`SELECT json_extract(data,'$.note') FROM kp_records WHERE id='one'`).Scan(&value); err != nil || value != "authored" {
		t.Fatal("data changed")
	}
}

func TestSchemaCreationRequiresExclusiveWriter(t *testing.T) {
	root := t.TempDir()
	p := FromModules(root, "payments", "sqlite", false, map[string]schema.Module{"ticket": {Key: "ticket", ID: "ticketId", Spec: schema.Spec{Fields: map[string]schema.Field{"name": {Type: "string"}}}}})
	if err := os.Mkdir(filepath.Join(root, "migrations"), 0700); err != nil {
		t.Fatal(err)
	}
	lock := filepath.Join(root, "migrations", ".creating")
	if err := os.WriteFile(lock, []byte("existing"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := p.Run(t.Context(), []string{"create", "initial"}, false, io.Discard); err == nil {
		t.Error("published while another writer was preparing a revision")
	}
	if b, err := os.ReadFile(lock); err != nil || string(b) != "existing" {
		t.Fatal("changed another writer's lock")
	}
	if err := os.Remove(lock); err != nil {
		t.Fatal(err)
	}
	signal := make(chan struct{})
	results := make(chan error, 8)
	for _, name := range []string{"first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth"} {
		go func() { <-signal; results <- p.Run(t.Context(), []string{"create", name}, false, io.Discard) }()
	}
	close(signal)
	var created int
	for range 8 {
		if <-results == nil {
			created++
		}
	}
	if created != 1 {
		t.Errorf("got %d writers, want 1", created)
	}
	if err := p.Run(t.Context(), []string{"plan"}, false, io.Discard); err != nil {
		t.Fatal(err)
	}
}

func TestNoRollbackForNonEmptyAddedModule(t *testing.T) {
	previous := revision{Schema: layout{Fields: map[string]string{"ticket.name": "text"}}}
	current := revision{Schema: layout{Fields: map[string]string{"ticket.name": "text", "ticket.code": "text", "batch.zone": "text"}}}
	h := []revision{previous, current}
	added := addedNames(h)
	if !unsafeUndo("batch", map[string]any{"batchId": "one"}, added) || unsafeUndo("ticket", map[string]any{"name": "a"}, added) {
		t.Fatal("a newly added module with records must block rollback even when its new fields have no values")
	}
}
