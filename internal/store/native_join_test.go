package store_test

import (
	"encoding/json"
	"errors"
	"path/filepath"
	"testing"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func TestNativeJoin(t *testing.T) {
	t.Run("sqlite", func(t *testing.T) { nativeJoin(t, "sqlite", filepath.Join(t.TempDir(), "test.db")) })
	t.Run("postgres", func(t *testing.T) { postgresContract(t, nativeJoin) })
}

func nativeJoin(t *testing.T, driver, dsn string) {
	var mods []app.Module
	if err := json.Unmarshal([]byte(`[
      {"key":"member","id":"memberId","display":["name"],"storage":"relational","fields":{"team":{"type":"ref","to":"team"},"active":{"type":"boolean"},"name":{"type":"string"},"rank":{"type":"integer"}},"relations":{"club":{"module":"team","via":"team","fields":["name"],"forward":true}}},
      {"key":"team","id":"teamId","storage":"relational","fields":{"name":{"type":"string"},"zone":{"type":"string"}},"queryPolicy":{"fields":["name"],"scope":{"zone":"tenantId"}},"relations":{"members":{"module":"member","via":"team","fields":["name"]}}}
    ]`), &mods); err != nil {
		t.Fatal(err)
	}
	for i := range mods {
		mods[i].Authorize = func(app.Record, string, app.Record) bool { return true }
		mods[i].Routes = []schema.Route{{Action: "find", Permission: "read"}, {Action: "list", Permission: "browse"}}
	}
	ctx := t.Context()
	open := func() *store.DB {
		db, err := store.Open(ctx, driver, dsn, mods)
		if err != nil {
			t.Fatal(err)
		}
		return db
	}
	db := open()
	if err := db.Transaction(ctx, func(tx app.Tx) error {
		for _, zone := range []string{"A", "B"} {
			if err := tx.Save("team", zone, 1, app.Record{"teamId": zone, "name": "Zone " + zone, "zone": zone, "isArchived": false}); err != nil {
				return err
			}
		}
		for i, id := range []string{"p", "q", "r"} {
			if err := tx.Save("member", id, 1, app.Record{"memberId": id, "name": "member_" + id, "active": i < 2, "rank": 10 - i*5, "team": []string{"A", "A", "B"}[i], "isArchived": false}); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	db = open()
	defer db.Close()
	svc := app.New(db, mods, app.Auth{})
	query := func(zone string, grants []string) ([]app.Record, error) {
		rows, _, err := svc.Execute(ctx, app.Request{Module: mods[0], Route: mods[0].Routes[1], Actor: app.Record{"userId": "u", "tenantId": zone}, Grants: grants, Query: app.Parameters{"expand": {"club"}, "sort": {"rank"}, "q": {"member_"}}})
		if err != nil {
			return nil, err
		}
		return rows.([]app.Record), nil
	}
	for _, grants := range [][]string{{"read"}, {"browse"}} {
		_, err := query("A", grants)
		var problem app.Problem
		if !errors.As(err, &problem) || problem.Code != "AUTHORIZATION_ERROR" {
			t.Fatalf("incorrect target grant enforcement %v", err)
		}
	}
	for _, zone := range []string{"A", "B", ""} {
		before := db.QueryStats()
		rows, err := query(zone, []string{"read", "browse"})
		if err != nil || len(rows) != 3 || db.QueryStats().Reads-before.Reads != 2 {
			t.Fatalf("one read per relation required: %v %d", err, len(rows))
		}
		for i, row := range rows {
			group := row["relations"].(app.Record)["club"].(app.Record)
			if row["memberId"] != []string{"r", "q", "p"}[i] {
				t.Fatal("wrong numeric order")
			}
			count := 0
			if zone == row["team"] {
				count = 1
			}
			if group["count"] != count || len(group["items"].([]app.Record)) != count {
				t.Fatal("unscoped count")
			}
		}
	}
	result, _, err := svc.Execute(ctx, app.Request{Module: mods[1], Route: mods[1].Routes[0], ID: "A", Grants: []string{"read", "browse"}, Actor: app.Record{"userId": "u", "tenantId": "A"}, Query: app.Parameters{"expand": {"members"}}})
	if err != nil || result.(app.Record)["relations"].(app.Record)["members"].(app.Record)["count"] != 2 {
		t.Fatal("reverse join", err)
	}
	if err := db.Transaction(ctx, func(tx app.Tx) error {
		n := 0
		err := tx.Visit("member", app.Query{Equal: map[string]string{"active": "true", "team": "A"}, Boolean: map[string]bool{"active": true}}, func(row app.Record) bool { n++; return true })
		if n != 2 {
			t.Errorf("typed equality %d", n)
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
}

func TestNativeJoinRefusesUnknownSource(t *testing.T) {
	var m app.Module
	if err := json.Unmarshal([]byte(`{"key":"team","storage":"relational","fields":{"name":{"type":"string"}}}`), &m); err != nil {
		t.Fatal(err)
	}
	db, err := store.Open(t.Context(), "sqlite", ":memory:", []app.Module{m})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for _, field := range []string{"name", "missing", "bad identifier"} {
		err = db.Transaction(t.Context(), func(tx app.Tx) error {
			return tx.Visit("team", app.Query{IDs: []string{"a"}, From: &app.SourceLink{Module: "team", Field: field, IDs: []string{"b"}}}, func(app.Record) bool { return true })
		})
		if err == nil {
			t.Fatal("accepted invalid source link")
		}
	}
}

func TestNativeForeignKeyDrift(t *testing.T) {
	suite := func(t *testing.T, driver, dsn string) {
		var m app.Module
		if err := json.Unmarshal([]byte(`{"key":"member","storage":"relational","fields":{"team":{"type":"ref","to":"team"}}}`), &m); err != nil {
			t.Fatal(err)
		}
		open := func() (*store.DB, error) { return store.Open(t.Context(), driver, dsn, []app.Module{m}) }
		db, err := open()
		if err != nil {
			t.Fatal(err)
		}
		if driver == "sqlite" {
			_, err = db.Exec(`DROP VIEW kp_read_member;
                DROP TABLE kp_native_member;
                CREATE TABLE kp_native_member(module TEXT NOT NULL, id TEXT NOT NULL, kp_created TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,kp_target_0 TEXT GENERATED ALWAYS AS ('team') STORED, team TEXT, PRIMARY KEY(module,id),FOREIGN KEY(module,id) REFERENCES kp_records(module,id) ON DELETE CASCADE);
                CREATE VIEW kp_read_member AS SELECT module,id,1 AS version,'{}' AS data FROM kp_native_member`)
		} else {
			_, err = db.Exec("ALTER TABLE kp_native_member DROP CONSTRAINT kp_native_member_kp_target_0_team_fkey")
		}
		if err != nil {
			t.Fatal(err)
		}
		if err = db.Close(); err != nil {
			t.Fatal(err)
		}
		if reopened, err := open(); err == nil {
			reopened.Close()
			t.Fatal("accepted a native table without the target foreign key")
		}
	}
	t.Run("sqlite", func(t *testing.T) { suite(t, "sqlite", filepath.Join(t.TempDir(), "drift.db")) })
	t.Run("postgres", func(t *testing.T) { postgresContract(t, suite) })
}
