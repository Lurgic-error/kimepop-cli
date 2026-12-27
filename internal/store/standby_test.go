//go:build standby

package store_test

import (
	"crypto/rand"
	"database/sql"
	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
	"os"
	"strings"
	"testing"
	"time"
)

func TestPhysicalStandby(t *testing.T) {
	primary, replica := os.Getenv("KIMEPOP_TEST_POSTGRES"), os.Getenv("KIMEPOP_TEST_STANDBY")
	if primary == "" || replica == "" {
		t.Skip("requires PostgreSQL streaming replica")
	}
	admin, err := sql.Open("pgx", primary)
	if err != nil {
		t.Fatal(err)
	}
	defer admin.Close()
	name := "standby_" + strings.ToLower(rand.Text())
	if _, err = admin.Exec("CREATE SCHEMA " + name); err != nil {
		t.Fatal(err)
	}
	defer admin.Exec("DROP SCHEMA " + name + " CASCADE")
	suffix := " search_path=" + name
	m := app.Module{Module: schema.Module{Key: "item", ID: "itemId", Spec: schema.Spec{ReplicaReads: true, Display: []string{"name"}}}, Authorize: func(_ app.Record, _ string, row app.Record) bool { return row["name"] != "private" }}
	mods := []app.Module{m}
	t.Setenv("KIMEPOP_DB_READ_REPLICA", primary+suffix)
	if db, err := store.Open(t.Context(), "postgres", primary+suffix, mods); err == nil {
		db.Close()
		t.Fatal("accepted primary as standby")
	}
	t.Setenv("KIMEPOP_DB_READ_REPLICA", replica+suffix)
	var db *store.DB
	for range 50 {
		db, err = store.Open(t.Context(), "postgres", primary+suffix, mods)
		if err == nil {
			break
		}
		time.Sleep(50 * time.Millisecond)
	}
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err = db.Transaction(t.Context(), func(tx app.Tx) error {
		for _, n := range []string{"example", "private"} {
			if err := tx.Save("item", n, 1, app.Record{"itemId": n, "name": n, "isArchived": false}); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	svc := app.New(db, mods, app.Auth{})
	req := app.Request{Module: m, Consistency: "eventual", Route: schema.Route{Action: "list"}}
	for range 50 {
		rows, _, err := svc.Execute(t.Context(), req)
		if err != nil {
			t.Fatal(err)
		}
		if records := rows.([]app.Record); len(records) > 0 {
			if len(records) != 1 || records[0]["name"] != "example" || db.QueryStats().Replica == 0 {
				t.Fatal("replica policy")
			}
			req.Module.ReplicaReads = false
			if _, _, err = svc.Execute(t.Context(), req); err == nil {
				t.Fatal("unapproved replica read")
			}
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatal("missing replica data")
}
