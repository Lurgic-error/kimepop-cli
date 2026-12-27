package migration

import (
	"crypto/rand"
	"database/sql"
	"io"
	"os"
	"strings"
	"testing"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/stdlib"
)

func TestProvisionTenant(t *testing.T) {
	raw := os.Getenv("KIMEPOP_TEST_POSTGRES")
	if raw == "" {
		t.Skip("requires disposable PostgreSQL")
	}
	cfg, err := pgx.ParseConfig(raw)
	if err != nil {
		t.Fatal("invalid test configuration")
	}
	admin := stdlib.OpenDB(*cfg)
	t.Cleanup(func() { admin.Close() })
	ctx := t.Context()
	t.Setenv("DATABASE_URL", raw)
	t.Setenv("JWT_AUDIENCE", "orders")
	m := schema.Module{Key: "ticket", ID: "ticketId", Spec: schema.Spec{Files: true, Storage: "relational", Fields: map[string]schema.Field{"name": {Type: "string", Required: true}}}}
	p := FromModules(t.TempDir(), "orders", "postgres", true, map[string]schema.Module{"ticket": m})
	if err = p.Run(ctx, []string{"create", "baseline"}, false, io.Discard); err != nil {
		t.Fatal(err)
	}
	run := func(want bool) {
		t.Helper()
		if err := p.Run(ctx, []string{"tenant-provision"}, false, io.Discard); (err == nil) != want {
			t.Fatal("provision", want, err)
		}
	}
	tenant := func(id string) (string, string, *store.DB) {
		t.Helper()
		name := "t_" + strings.ToLower(rand.Text())
		role := "r_" + strings.ToLower(rand.Text())
		if _, err := admin.Exec("CREATE ROLE " + role + " NOLOGIN"); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if _, err := admin.Exec("DROP SCHEMA IF EXISTS " + name + " CASCADE"); err != nil {
				t.Error(err)
			}
			if _, err := admin.Exec("DROP ROLE " + role); err != nil {
				t.Error(err)
			}
		})
		t.Setenv("TENANT_ID", id)
		t.Setenv("KIMEPOP_TENANT_SCHEMA", name)
		t.Setenv("KIMEPOP_TENANT_ROLE", cfg.User)
		run(false)
		t.Setenv("KIMEPOP_TENANT_ROLE", role)
		run(true)
		run(false)
		c := cfg.Copy()
		c.RuntimeParams["role"] = role
		c.RuntimeParams["search_path"] = name
		dsn := stdlib.RegisterConnConfig(c)
		t.Cleanup(func() { stdlib.UnregisterConnConfig(dsn) })
		scoped, err := store.Open(ctx, "postgres", dsn, p.Modules, store.WithScope(id, "orders"), store.WithOutbox)
		if err != nil {
			t.Fatal("runtime initialization", err)
		}
		t.Cleanup(func() { scoped.Close() })
		if err = scoped.Transaction(ctx, func(tx app.Tx) error {
			if err := tx.Save("ticket", "same", 1, app.Record{"version": 1, "name": id, "ticketId": "same"}); err != nil {
				return err
			}
			if err := tx.Audit(app.Event{ID: "same", Module: "ticket", EventName: "CREATED"}); err != nil {
				return err
			}
			return tx.(app.Outbox).Enqueue(app.Message{EventID: "same", Name: "CREATED", SchemaVersion: 1})
		}); err != nil {
			t.Fatal("runtime write", err)
		}
		for _, s := range []string{"DELETE FROM kp_audit", "UPDATE kp_scope SET tenant='wrong'", "DELETE FROM kp_migrations", "CREATE TABLE unmanaged(id int)", "INSERT INTO kp_records VALUES('_kp_tenant','profile',1,'{}')"} {
			if _, err = scoped.Exec(s); err == nil {
				t.Fatal("unexpected administrative rights", s)
			}
		}
		return name, role, scoped
	}
	north, _, db := tenant("north")
	south, second, other := tenant("south")
	t.Cleanup(func() {
		if _, err := admin.Exec("REVOKE SELECT ON ALL TABLES IN SCHEMA " + north + " FROM " + second); err != nil {
			t.Error(err)
		}
		if _, err := admin.Exec("REVOKE USAGE ON SCHEMA " + north + " FROM " + second); err != nil {
			t.Error(err)
		}
	})
	if _, err := admin.Exec("GRANT USAGE ON SCHEMA " + north + " TO " + second); err != nil {
		t.Fatal(err)
	}
	if _, err := admin.Exec("GRANT SELECT ON ALL TABLES IN SCHEMA " + north + " TO " + second); err != nil {
		t.Fatal(err)
	}
	for _, table := range []string{"kp_records", "kp_native_ticket", "kp_read_ticket", "kp_scope", "kp_audit", "kp_outbox"} {
		var n int
		if err := other.QueryRow("SELECT count(*) FROM " + north + "." + table).Scan(&n); err != nil || n != 0 {
			t.Fatal("row isolation", table, n, err)
		}
	}
	for connection, id := range map[*sql.DB]string{db.DB: "north", other.DB: "south"} {
		var got string
		if err := connection.QueryRow("SELECT data->>'name' FROM kp_read_ticket").Scan(&got); err != nil || got != id {
			t.Fatal("wrong record", err)
		}
	}
	// Applying an additive revision must bring every new table under the same policy.
	c := cfg.Copy()
	c.RuntimeParams["search_path"] = south
	dsn := stdlib.RegisterConnConfig(c)
	t.Cleanup(func() { stdlib.UnregisterConnConfig(dsn) })
	t.Setenv("DATABASE_URL", dsn)
	p.Modules[0].IdempotencySeconds = 600
	if err := p.Run(ctx, []string{"create", "receipts"}, false, io.Discard); err != nil {
		t.Fatal(err)
	}
	if err := p.Run(ctx, []string{"apply"}, false, io.Discard); err != nil {
		t.Fatal(err)
	}
	if _, err := other.Exec("INSERT INTO kp_receipts VALUES('fixture','sample',1,'id','tag')"); err != nil {
		t.Fatal("new table unavailable", err)
	}
	var secured bool
	if err := other.QueryRow("SELECT relrowsecurity FROM pg_class WHERE oid='kp_receipts'::regclass").Scan(&secured); err != nil || !secured {
		t.Fatal("missing RLS", err)
	}
	t.Setenv("KIMEPOP_TENANT_SCHEMA", south+"_extra")
	run(false)
}
