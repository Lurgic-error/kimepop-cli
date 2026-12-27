package migration

import (
	"context"
	"database/sql"
	"io"
	"path/filepath"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func TestNumberBackfill(t *testing.T) {
	ctx := context.Background()
	driver, dsn := "sqlite", filepath.Join(t.TempDir(), "app.db")
	t.Setenv("DATABASE_URL", dsn)
	n := &schema.Numbering{Format: "T-{number}", Width: 3, Start: 1}
	p := FromModules(t.TempDir(), "ledger", driver, false, map[string]schema.Module{"ticket": {Key: "ticket", ID: "ticketId", Numbers: []string{"serial"}, Spec: schema.Spec{InitialStatus: "draft", Statuses: []string{"draft", "approved", "cancelled"}, Fields: map[string]schema.Field{"serial": {Type: "sequence", Numbering: n}}}}})
	run := func(args ...string) error { return p.Run(ctx, args, false, io.Discard) }
	if err := run("create", "baseline"); err != nil {
		t.Fatal(err)
	}
	if err := run("apply"); err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open(driver, dsn)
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
	exec(`INSERT INTO kp_records VALUES ('ticket','one',1,'{"ticketId":"one","status":"draft","serial":"T-001","metadata":{"keep":true},"version":1}'),('ticket','two',1,'{"ticketId":"two","status":"approved","serial":"T-002","version":1}')`)
	exec(`INSERT INTO kp_number_register VALUES ('ticket','serial','T-001','one','2026-01-01')`)
	exec(`INSERT INTO kp_sequences VALUES ('ticket','serial','T-{number}',1)`)
	n.Gapless, n.ReserveUntil, n.VoidOn = true, "approved", "cancelled"
	if err := run("create", "tracking"); err != nil {
		t.Fatal(err)
	}
	if err := run("apply"); err == nil {
		t.Fatal("untracked records accepted")
	}
	review := func(token string) (NumberPlan, error) { return p.BackfillNumbers(ctx, "ticket.serial", token) }
	n.Width = 2
	if _, err := review(""); err == nil {
		t.Fatal("changed series accepted for tracking")
	}
	n.Width = 3
	plan, err := review("")
	if err != nil || plan.Changes != 2 || plan.Rows[0].State != "reserved" || plan.Rows[1].State != "issued" {
		t.Fatal(plan, err)
	}
	t.Setenv("KIMEPOP_MIGRATION_ACTOR", "")
	if _, err = review(plan.Approval); err == nil {
		t.Fatal("anonymous write")
	}
	t.Setenv("KIMEPOP_MIGRATION_ACTOR", "operator")
	exec(`UPDATE kp_sequences SET value=2`)
	if _, err = review(plan.Approval); err == nil {
		t.Fatal("stale approval")
	}
	exec(`UPDATE kp_sequences SET value=1`)
	exec(`CREATE TRIGGER fail_audit BEFORE INSERT ON kp_audit WHEN new.id='two' BEGIN SELECT RAISE(ABORT,'fail'); END`)
	if _, err = review(plan.Approval); err == nil {
		t.Fatal("expected rollback")
	}
	exec("DROP TRIGGER fail_audit")
	if done, err := review(plan.Approval); err != nil || done.Applied != 2 {
		t.Fatal(done, err)
	}
	if _, err = review(plan.Approval); err == nil {
		t.Fatal("duplicate apply")
	}
	if next, err := review(""); err != nil || next.Skipped != 2 || next.Changes != 0 {
		t.Fatal(next, err)
	}
	if err = run("apply"); err != nil {
		t.Fatal(err)
	}
	if err = run("verify"); err != nil {
		t.Fatal(err)
	}
	var count int
	if err = db.QueryRow("SELECT count(*) FROM kp_audit").Scan(&count); err != nil || count != 2 {
		t.Fatal(count, err)
	}
	exec(`UPDATE kp_records SET data=json_set(data,'$.serial','T-001') WHERE id='two'`)
	if blocked, err := review(""); err != nil || len(blocked.Issues) == 0 || blocked.Approval != "" {
		t.Fatal(blocked, err)
	}
}

func TestNumberBackfillScope(t *testing.T) {
	ctx := t.Context()
	dsn := filepath.Join(t.TempDir(), "tenant.db")
	t.Setenv("DATABASE_URL", dsn)
	t.Setenv("TENANT_ID", "north")
	t.Setenv("JWT_AUDIENCE", "service")
	t.Setenv("KIMEPOP_MIGRATION_ACTOR", "fixture")
	n := &schema.Numbering{Format: "{scope}-{year}-{number}", Scope: "region", Width: 3, Start: 5, Gapless: true}
	m := schema.Module{Key: "ticket", ID: "ticketId", Numbers: []string{"serial"}, Spec: schema.Spec{
		Storage: "hybrid", Columns: []string{"region"},
		Fields: map[string]schema.Field{"region": {Type: "string", Required: true, Immutable: true}, "serial": {Type: "sequence", Numbering: n, Internal: true}}}}
	p := FromModules(t.TempDir(), "ledger", "sqlite", true, map[string]schema.Module{"ticket": m})
	for _, args := range [][]string{{"create", "baseline"}, {"apply"}} {
		if err := p.Run(ctx, args, false, io.Discard); err != nil {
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
	exec(`INSERT INTO kp_records VALUES ('ticket','one',1,'{"ticketId":"one","region":"N","createdAt":"2025-04-01T00:00:00Z","serial":"N-2025-005","version":1}')`)
	exec(`INSERT INTO kp_entity_ticket SELECT * FROM kp_view_ticket`)
	review := func(approve string) (NumberPlan, error) { return p.BackfillNumbers(ctx, "ticket.serial", approve) }
	t.Setenv("TENANT_ID", "south")
	if _, err = review(""); err == nil {
		t.Fatal("wrong tenant allowed")
	}
	t.Setenv("TENANT_ID", "north")
	plan, err := review("")
	if err != nil || len(plan.Counters) != 1 || plan.Counters[0].Next != "6" {
		t.Fatal(plan, err)
	}
	exec(`INSERT INTO kp_records VALUES ('_kp_tenant','profile',1,'{"tenant":"north","service":"service","state":"active","version":1,"holds":[{"module":"ticket","id":"one"}]}')`)
	if _, err = review(plan.Approval); err == nil {
		t.Fatal("held record changed")
	}
	if blocked, err := review(""); err != nil || len(blocked.Issues) == 0 {
		t.Fatal(blocked, err)
	}
	exec(`UPDATE kp_records SET data=json_remove(data,'$.holds') WHERE module='_kp_tenant'`)
	plan, err = review("")
	if err != nil {
		t.Fatal(err)
	}
	if done, err := review(plan.Approval); err != nil || done.Applied != 1 {
		t.Fatal(done, err)
	}
	var count int
	if err = db.QueryRow("SELECT count(*) FROM kp_outbox").Scan(&count); err != nil || count != 1 {
		t.Fatal(count, err)
	}
	if err = p.Run(ctx, []string{"verify"}, false, io.Discard); err != nil {
		t.Fatal(err)
	}
}
