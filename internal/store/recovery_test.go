package store_test

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

// Only ever provision our own cluster. No deployment connection string or
// external data directory is accepted for the destructive parts of this drill.
func TestColdRestorePostgres(t *testing.T) {
	bin := os.Getenv("KIMEPOP_POSTGRES_BIN")
	if bin == "" {
		t.Skip("set KIMEPOP_POSTGRES_BIN to a directory with initdb and pg_ctl")
	}
	if !filepath.IsAbs(bin) {
		t.Fatal("absolute binary directory required")
	}
	root, err := os.MkdirTemp("/tmp", "kp-restore-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := os.RemoveAll(root); err != nil {
			t.Error(err)
		}
	})
	data := filepath.Join(root, "data")
	backup := filepath.Join(root, "backup")
	run := func(tool string, args ...string) {
		t.Helper()
		ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
		defer cancel()
		cmd := exec.CommandContext(ctx, filepath.Join(bin, tool), args...)
		cmd.Env = []string{"PATH=" + bin + ":/usr/bin:/bin", "LC_ALL=C"}
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("%s: %v %s", tool, err, out)
		}
	}
	run("initdb", "-D", data, "-U", "recovery", "--no-locale", "-A", "trust")
	live := ""
	stop := func() {
		if live != "" {
			run("pg_ctl", "-D", live, "-m", "fast", "-w", "stop")
			live = ""
		}
	}
	t.Cleanup(stop)
	dsn := "host=" + root + " port=55493 user=recovery dbname=postgres sslmode=disable"
	start := func(path string) *store.DB {
		run("pg_ctl", "-D", path, "-l", filepath.Join(root, "server.log"), "-o", "-h '' -p 55493 -k "+root, "-w", "start")
		live = path
		db, err := store.Open(t.Context(), "postgres", dsn, nil, store.WithScope("tenant", "payments"), store.WithOutbox)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { db.Close() })
		return db
	}
	db := start(data)
	m := app.Module{Authorize: func(app.Record, string, app.Record) bool { return true }, Validate: func(app.Record) error { return nil }}
	m.ID = "paymentId"
	m.Key = "payment"
	m.Fields = map[string]schema.Field{"code": {Type: "string"}}
	api := app.New(db, []app.Module{m}, app.Auth{})
	for range 2 {
		if _, _, err := api.Execute(t.Context(), app.Request{Module: m, Actor: app.Record{"userId": "test"}, Route: schema.Route{Action: "create", Event: "PAYMENT_CREATED"}, Items: []app.Record{{"code": "duplicate"}}}); err != nil {
			t.Fatal(err)
		}
	}
	// A proposed unique index is invalid for these existing records.
	// DDL and previous writes must remain independently atomic.
	m.Fields["code"] = schema.Field{Type: "string", Unique: true}
	if bad, err := store.Open(t.Context(), "postgres", dsn, []app.Module{m}, store.WithScope("tenant", "payments"), store.WithOutbox); err == nil {
		bad.Close()
		t.Fatal("unexpected successful migration")
	}
	var broken int
	if err := db.QueryRow("SELECT count(*) FROM pg_indexes WHERE tablename='kp_records' AND indexname<>'kp_records_pkey'").Scan(&broken); err != nil || broken != 0 {
		t.Fatal("partial schema change", broken, err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	stop()
	// An offline physical backup. Restrict directories and files to this user.
	err = filepath.WalkDir(data, func(name string, entry os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(data, name)
		if err != nil {
			return err
		}
		dst := filepath.Join(backup, rel)
		if entry.IsDir() {
			return os.Mkdir(dst, 0700)
		}
		if !entry.Type().IsRegular() {
			return fmt.Errorf("unexpected non-regular file %s", rel)
		}
		src, err := os.Open(name)
		if err != nil {
			return err
		}
		defer src.Close()
		f, err := os.OpenFile(dst, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if err != nil {
			return err
		}
		_, err = io.Copy(f, src)
		return errors.Join(err, f.Close())
	})
	if err != nil {
		t.Fatal(err)
	}
	from := time.Now()
	db = start(backup)
	for _, table := range strings.Fields("kp_records kp_audit kp_outbox") {
		var n int
		if err := db.QueryRow("SELECT count(*) FROM " + table).Scan(&n); err != nil || n != 2 {
			t.Fatalf("recovery of %s: %v %d", table, err, n)
		}
	}
	if _, err := db.Exec("UPDATE kp_outbox SET lease='stale',due=1"); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		sent, err := db.Deliver(t.Context(), time.Now(), func(ctx context.Context, m app.Message) error {
			return db.Consume(ctx, "receipt", m.EventID, func(tx app.Tx) error {
				row, err := tx.Get("payment", m.ID)
				if err != nil {
					return err
				}
				if row["code"] != "duplicate" {
					return errors.New("incorrect data")
				}
				return nil
			})
		})
		if !sent || err != nil {
			t.Fatal("stale lease recovery", err)
		}
	}
	t.Logf("restored offline snapshot and consumed both pending notifications in %v", time.Since(from))
}
