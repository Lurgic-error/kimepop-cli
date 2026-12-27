package migration

import (
	"bytes"
	"crypto/rand"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func reviewedTenantFixture(t *testing.T) (Project, *store.DB, string) {
	t.Helper()
	dir := t.TempDir()
	from := filepath.Join(dir, "private-source.db")
	path := filepath.Join(dir, "approved.kpt")
	t.Setenv("TENANT_ID", "north")
	t.Setenv("JWT_AUDIENCE", "shop")
	t.Setenv("SERVICE_PURPOSE", "inventory")
	t.Setenv("DATABASE_URL", from)
	t.Setenv("KIMEPOP_TRANSFER_PATH", path)
	t.Setenv("KIMEPOP_TRANSFER_KEY", privateTransferKey())
	m := schema.Module{Key: "sale", ID: "saleId", Spec: schema.Spec{Fields: map[string]schema.Field{"name": {Type: "string", Required: true}}}}
	p := FromModules(dir, "shop", "sqlite", true, map[string]schema.Module{"sale": m})
	for _, args := range [][]string{{"create", "baseline"}, {"apply"}} {
		if err := p.Run(t.Context(), args, false, io.Discard); err != nil {
			t.Fatal(err)
		}
	}
	db, err := store.Open(t.Context(), "sqlite", from, p.Modules, store.WithScope("north", "shop"), store.WithOutbox)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	err = db.Transaction(t.Context(), func(tx app.Tx) error {
		if err := tx.Save("sale", "s", 1, app.Record{"saleId": "s", "version": 1, "name": "fixture-before"}); err != nil {
			return err
		}
		return tx.Audit(app.Event{EventID: "first", Module: "sale", ID: "s", EventName: "CREATED"})
	})
	if err != nil {
		t.Fatal(err)
	}
	return p, db, path
}

func privateTransferKey() string {
	b := make([]byte, 32)
	rand.Read(b)
	return base64.StdEncoding.EncodeToString(b)
}

func runReviewedTenant(t *testing.T, p Project, action, proof string, ok bool) string {
	t.Helper()
	var out bytes.Buffer
	err := p.ReviewTenant(t.Context(), action, proof, &out)
	if (err == nil) != ok {
		t.Fatalf("%s success=%v, error %v", action, ok, err)
	}
	for _, secret := range []string{"fixture-before", "private-source.db", os.Getenv("KIMEPOP_TRANSFER_KEY")} {
		if secret != "" && strings.Contains(out.String(), secret) {
			t.Fatal("review included private data")
		}
	}
	if !ok {
		if out.Len() != 0 {
			t.Fatal("a rejected action returned a receipt")
		}
		return ""
	}
	var result struct {
		Action                           string
		Approval                         string
		Records, Audits, Tables, Version int
		Status                           string
	}
	if json.Unmarshal(out.Bytes(), &result) != nil || result.Action != action || result.Records != 1 || result.Audits != 1 || result.Tables < 2 || result.Version != 1 {
		t.Fatal("unexpected transfer counts")
	}
	if proof != "" {
		if result.Status != "complete" || result.Approval != "" {
			t.Fatal("incorrect completion")
		}
	} else if result.Status != "preview" || len(result.Approval) != 64 {
		t.Fatal("missing review code")
	}
	return result.Approval
}

func TestReviewedTenantExport(t *testing.T) {
	p, db, path := reviewedTenantFixture(t)
	check := func(want int) {
		var n int
		if db.QueryRow("SELECT count(*) FROM kp_migration_events WHERE operation='tenant-export'").Scan(&n) != nil || n != want {
			t.Fatal("incorrect number of transfers")
		}
		if _, err := os.Stat(path); (want == 0) != os.IsNotExist(err) {
			t.Fatal("unexpected archive")
		}
	}
	const action = "tenant-export"
	old := runReviewedTenant(t, p, action, "", true)
	check(0)
	// Same record count, different content. The exact reviewed rows matter.
	if err := db.Transaction(t.Context(), func(tx app.Tx) error {
		return tx.Save("sale", "s", 2, app.Record{"saleId": "s", "version": 2, "name": "fixture-after"})
	}); err != nil {
		t.Fatal(err)
	}
	runReviewedTenant(t, p, action, old, false)
	fresh := runReviewedTenant(t, p, action, "", true)
	if old == fresh {
		t.Fatal("the approval must change with the content")
	}
	for _, pair := range [][2]string{{"KIMEPOP_TRANSFER_KEY", privateTransferKey()}, {"TENANT_ID", "south"}, {"KIMEPOP_TRANSFER_PATH", path + ".another"}} {
		saved := os.Getenv(pair[0])
		t.Setenv(pair[0], pair[1])
		runReviewedTenant(t, p, action, fresh, false)
		t.Setenv(pair[0], saved)
	}
	check(0)
	runReviewedTenant(t, p, action, fresh, true)
	runReviewedTenant(t, p, action, fresh, false)
	runReviewedTenant(t, p, action, "", false)
	check(1)
	if raw, err := os.ReadFile(path); err != nil || len(raw) < 64 || bytes.Contains(raw, []byte("fixture-after")) {
		t.Fatal("expected a protected archive")
	}
}

func TestReviewedTenantPurpose(t *testing.T) {
	p, _, path := reviewedTenantFixture(t)
	const action = "tenant-export"
	proof := runReviewedTenant(t, p, action, "", true)
	t.Setenv("SERVICE_PURPOSE", "other")
	runReviewedTenant(t, p, action, proof, false)
	for _, invalid := range []string{"", "   ", "inventory,other", "inventory\n"} {
		t.Setenv("SERVICE_PURPOSE", invalid)
		runReviewedTenant(t, p, action, "", false)
	}
	if _, err := os.Lstat(path); !os.IsNotExist(err) {
		t.Fatal("an unapproved purpose created an archive")
	}
	// Existing, direct migration commands do not use the optional review contract.
	t.Setenv("SERVICE_PURPOSE", "")
	if err := p.Run(t.Context(), []string{action}, false, io.Discard); err != nil {
		t.Fatal(err)
	}
}

func TestReviewedTenantImport(t *testing.T) {
	p, _, path := reviewedTenantFixture(t)
	if err := p.Run(t.Context(), []string{"tenant-export"}, false, io.Discard); err != nil {
		t.Fatal(err)
	}
	const action = "tenant-import"
	// A non-empty target must be rejected even at the preview stage.
	runReviewedTenant(t, p, action, "", false)
	target := filepath.Join(filepath.Dir(path), "destination.db")
	t.Setenv("DATABASE_URL", target)
	if err := p.Run(t.Context(), []string{"apply"}, false, io.Discard); err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("sqlite", target)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	check := func(want int) {
		for _, q := range []string{"SELECT count(*) FROM kp_records", "SELECT count(*) FROM kp_audit", "SELECT count(*) FROM kp_migration_events WHERE operation='tenant-import'"} {
			var count int
			if db.QueryRow(q).Scan(&count) != nil || count != want {
				t.Fatalf("unexpected count for %s", q)
			}
		}
	}
	check(0)
	proof := runReviewedTenant(t, p, action, "", true)
	check(0)
	for _, pair := range [][2]string{{"KIMEPOP_TRANSFER_KEY", privateTransferKey()}, {"TENANT_ID", "south"}, {"JWT_AUDIENCE", "other"}} {
		old := os.Getenv(pair[0])
		t.Setenv(pair[0], pair[1])
		runReviewedTenant(t, p, action, "", false)
		runReviewedTenant(t, p, action, proof, false)
		t.Setenv(pair[0], old)
	}
	other := filepath.Join(filepath.Dir(path), "second.db")
	t.Setenv("DATABASE_URL", other)
	if err := p.Run(t.Context(), []string{"apply"}, false, io.Discard); err != nil {
		t.Fatal(err)
	}
	runReviewedTenant(t, p, action, proof, false)
	t.Setenv("DATABASE_URL", target)
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	for _, changed := range [][]byte{raw[:len(raw)-1], append(raw, 0)} {
		if err := os.WriteFile(path, changed, 0600); err != nil {
			t.Fatal(err)
		}
		runReviewedTenant(t, p, action, "", false)
		runReviewedTenant(t, p, action, proof, false)
		check(0)
	}
	if err := os.WriteFile(path, raw, 0600); err != nil {
		t.Fatal(err)
	}
	runReviewedTenant(t, p, action, proof, true)
	check(1)
	runReviewedTenant(t, p, action, proof, false)
	runReviewedTenant(t, p, action, "", false)
	check(1)
	var name string
	if db.QueryRow("SELECT json_extract(data,'$.name') FROM kp_records WHERE id='s'").Scan(&name) != nil || name != "fixture-before" {
		t.Fatal("reviewed rows did not arrive")
	}
}
