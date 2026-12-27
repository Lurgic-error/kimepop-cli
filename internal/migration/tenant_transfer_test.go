package migration

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/stdlib"
)

func TestTenantTransfer(t *testing.T) {
	t.Run("sqlite", func(t *testing.T) {
		dir := t.TempDir()
		transferFixture(t, "sqlite", filepath.Join(dir, "from"), filepath.Join(dir, "to"))
	})
	t.Run("postgres", func(t *testing.T) {
		raw := os.Getenv("KIMEPOP_TEST_POSTGRES")
		if raw == "" {
			t.Skip("requires disposable PostgreSQL")
		}
		cfg, err := pgx.ParseConfig(raw)
		if err != nil {
			t.Fatal("invalid test connection")
		}
		db := stdlib.OpenDB(*cfg)
		t.Cleanup(func() { db.Close() })
		scope := func() string {
			name := "transfer_" + strings.ToLower(rand.Text())
			if _, err := db.Exec("CREATE SCHEMA " + name); err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() {
				if _, err := db.Exec("DROP SCHEMA " + name + " CASCADE"); err != nil {
					t.Error(err)
				}
			})
			c := cfg.Copy()
			c.RuntimeParams["search_path"] = name
			dsn := stdlib.RegisterConnConfig(c)
			t.Cleanup(func() { stdlib.UnregisterConnConfig(dsn) })
			return dsn
		}
		transferFixture(t, "postgres", scope(), scope())
	})
}

func transferFixture(t *testing.T, driver, from, to string) {
	ctx := t.Context()
	t.Setenv("TENANT_ID", "north")
	t.Setenv("JWT_AUDIENCE", "sales")
	t.Setenv("DATABASE_URL", from)
	path := filepath.Join(t.TempDir(), "sales.kpt")
	t.Setenv("KIMEPOP_TRANSFER_PATH", path)
	key := make([]byte, 32)
	rand.Read(key)
	secret := base64.StdEncoding.EncodeToString(key)
	t.Setenv("KIMEPOP_TRANSFER_KEY", secret)
	m := schema.Module{Key: "sale", ID: "saleId", Spec: schema.Spec{Storage: "relational", Files: true, Fields: map[string]schema.Field{"name": {Type: "string", Required: true}, "region": {Type: "string"}, "active": {Type: "boolean"}}}}
	p := FromModules(t.TempDir(), "sales", driver, true, map[string]schema.Module{"sale": m})
	run := func(ok bool, args ...string) {
		t.Helper()
		err := p.Run(ctx, args, false, io.Discard)
		if ok != (err == nil) {
			t.Fatalf("%v got %v", args, err)
		}
	}
	run(true, "create", "baseline")
	run(true, "apply")
	open := func(dsn string) *store.DB {
		t.Helper()
		db, err := store.Open(ctx, driver, dsn, p.Modules, store.WithScope("north", "sales"), store.WithOutbox)
		if err != nil {
			t.Fatal(err)
		}
		return db
	}
	db := open(from)
	binary := []byte{0, 255, 4, 0}
	if err := db.Transaction(ctx, func(tx app.Tx) error {
		if err := tx.Save("sale", "s", 1, app.Record{"saleId": "s", "version": 1, "name": "synthetic-private", "active": true}); err != nil {
			return err
		}
		if err := tx.(app.FileRepository).PutFile("sale", "s", app.FileInfo{ID: "f"}, binary); err != nil {
			return err
		}
		if err := tx.Audit(app.Event{EventID: "first", Module: "sale", ID: "s", EventName: "CREATED"}); err != nil {
			return err
		}
		return tx.(app.Outbox).Enqueue(app.Message{SchemaVersion: 1, EventID: "first", Name: "CREATED"})
	}); err != nil {
		t.Fatal(err)
	}
	if err := db.ConfigureTenant(ctx, []byte(`{"tenant":"north","service":"sales","state":"active","operator":"ops","version":1,"reason":"SYNC-1","holds":[{"module":"sale","id":"s","reference":"CASE-1"}]}`)); err != nil {
		t.Fatal(err)
	}
	var proof bytes.Buffer
	if err := db.AuditCheckpoint(ctx, &proof); err != nil {
		t.Fatal(err)
	}
	db.Close()
	run(true, "tenant-export")
	checkJournal := func(dsn, op string) {
		t.Helper()
		conn := open(dsn)
		defer conn.Close()
		var n int
		if err := conn.QueryRow("SELECT count(*) FROM kp_migration_events WHERE operation=$1", op).Scan(&n); err != nil || n != 1 {
			t.Fatal("missing transfer journal entry", op, err)
		}
	}
	checkJournal(from, "tenant-export")
	run(false, "tenant-export")
	raw, err := os.ReadFile(path)
	if err != nil || len(raw) < 64 || bytes.Contains(raw, []byte("synthetic-private")) {
		t.Fatal("unprotected export", err)
	}
	run(false, "tenant-import")
	t.Setenv("DATABASE_URL", to)
	run(true, "apply")
	t.Setenv("TENANT_ID", "other")
	run(false, "tenant-import")
	t.Setenv("TENANT_ID", "north")
	t.Setenv("KIMEPOP_TRANSFER_KEY", base64.StdEncoding.EncodeToString(make([]byte, 32)))
	run(false, "tenant-import")
	t.Setenv("KIMEPOP_TRANSFER_KEY", secret)
	tamper := bytes.Clone(raw)
	tamper[len(tamper)/2] ^= 1
	for _, bad := range [][]byte{tamper, raw[:len(raw)-1], append(bytes.Clone(raw), 0)} {
		if err := os.WriteFile(path, bad, 0600); err != nil {
			t.Fatal(err)
		}
		run(false, "tenant-import")
		check := open(to)
		var n int
		if err := check.QueryRow("SELECT count(*) FROM kp_records").Scan(&n); err != nil || n != 0 {
			t.Fatal("partial import", n, err)
		}
		check.Close()
	}
	if err := os.WriteFile(path, raw, 0600); err != nil {
		t.Fatal(err)
	}
	alias := path + ".link"
	if err := os.Symlink(path, alias); err != nil {
		t.Fatal(err)
	}
	t.Setenv("KIMEPOP_TRANSFER_PATH", alias)
	run(false, "tenant-import")
	t.Setenv("KIMEPOP_TRANSFER_PATH", path)
	run(true, "tenant-import")
	checkJournal(to, "tenant-import")
	run(true, "verify")
	run(false, "tenant-import")
	dst := open(to)
	defer dst.Close()
	if err := dst.VerifyCheckpoint(ctx, &proof); err != nil {
		t.Fatal(err)
	}
	if err := dst.Transaction(ctx, func(tx app.Tx) error {
		r, err := tx.Get("sale", "s")
		if err != nil || r["name"] != "synthetic-private" || r["active"] != true || r["region"] != nil {
			t.Fatal("record mismatch", err)
		}
		_, data, err := tx.(app.FileRepository).GetFile("sale", "s", "f")
		if err != nil || !bytes.Equal(data, binary) {
			t.Fatal("file mismatch", err)
		}
		if tx.Delete("sale", "s", 1) == nil {
			t.Fatal("lost hold")
		}
		return tx.(app.Outbox).Enqueue(app.Message{SchemaVersion: 1, EventID: "second", Name: "UPDATE"})
	}); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"first", "second"} {
		ok, err := dst.Deliver(ctx, time.Now(), func(_ context.Context, m app.Message) error {
			if m.EventID != id || m.TenantID != "north" {
				t.Fatal("delivery mismatch")
			}
			return nil
		})
		if err != nil || !ok {
			t.Fatal("outbox", err)
		}
	}
}
