package adapters

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	_ "modernc.org/sqlite"
	"strings"
	"sync"
	"testing"
)

func Contract(t *testing.T, open func(string) app.Repository) {
	t.Helper()
	repo := open("primary")
	t.Run("authorized lookup", func(t *testing.T) {
		m := app.Module{}
		m.Key = "item"
		m.ID = "itemId"
		m.Display = []string{"name"}
		m.Fields = map[string]schema.Field{"name": {Type: "string", Unique: true}}
		m.Authorize = func(_ app.Record, _ string, r app.Record) bool { return !strings.HasPrefix(r["name"].(string), "P00") }
		store := open("visibility")
		if err := store.Transaction(t.Context(), func(tx app.Tx) error {
			for i := 35; i >= 0; i-- {
				id := fmt.Sprintf("id%02d", 35-i)
				if err := tx.Save("item", id, 1, app.Record{"itemId": id, "name": fmt.Sprintf("P%03d", i), "version": 1, "isArchived": false}); err != nil {
					return err
				}
			}
			return nil
		}); err != nil {
			t.Fatal(err)
		}
		svc := app.New(store, []app.Module{m}, app.Auth{})
		lookup := func(q app.Parameters) []app.Record {
			data, _, err := svc.Execute(t.Context(), app.Request{Module: m, Route: schema.Route{Action: "lookup"}, Actor: app.Record{"userId": "reader"}, Query: q})
			if err != nil {
				t.Fatal(err)
			}
			return data.([]app.Record)
		}
		hits := lookup(app.Parameters{"q": {"p0"}})
		if len(hits) != 20 || hits[0]["label"] != "P010" || hits[19]["label"] != "P029" {
			t.Error("authorization must precede limits")
		}
		hits = lookup(app.Parameters{"ids": {"id22,id35,id01,id22,missing"}})
		if len(hits) != 2 || hits[0]["id"] != "id22" || hits[1]["id"] != "id01" {
			t.Error("order, visibility or duplicate")
		}
	})
	ctx := t.Context()
	run := func(r app.Repository, fn func(app.Tx) error, want error) {
		t.Helper()
		if err := r.Transaction(ctx, fn); !errors.Is(err, want) {
			t.Fatalf("unexpected repository result %v expected %v", err, want)
		}
	}
	abort := errors.New("abort")
	put := func(tx app.Tx) error {
		return tx.Save("item", "one", 1, app.Record{"name": "P%_", "version": 1, "isArchived": false})
	}
	run(repo, func(tx app.Tx) error {
		if err := put(tx); err != nil {
			return err
		}
		if err := tx.Audit(app.Event{ID: "one", Module: "item", EventName: "insert"}); err != nil {
			return err
		}
		return abort
	}, abort)
	absent := func(tx app.Tx) error { _, err := tx.Get("item", "one"); return err }
	run(open("primary"), absent, app.ErrNotFound)
	run(repo, func(tx app.Tx) error {
		if err := put(tx); err != nil {
			return err
		}
		return tx.Audit(app.Event{Module: "item", ID: "one", EventName: "created"})
	}, nil)
	run(open("isolated"), absent, app.ErrNotFound)
	run(open("primary"), put, app.ErrConflict)
	run(repo, func(tx app.Tx) error { return tx.Save("item", "two", 1, app.Record{"name": "P%_"}) }, app.ErrConflict)
	run(repo, func(tx app.Tx) error { return tx.Delete("item", "one", 3) }, app.ErrConflict)
	run(repo, func(tx app.Tx) error {
		n := 0
		err := tx.Visit("item", app.Query{Prefix: "p%_", PrefixField: "name"}, func(r app.Record) bool { n++; return true })
		if n != 1 {
			t.Error("missing records")
		}
		return err
	}, nil)
	var wg sync.WaitGroup
	results := make(chan error, 2)
	for range 2 {
		wg.Go(func() {
			results <- repo.Transaction(ctx, func(tx app.Tx) error { return tx.Save("item", "one", 2, app.Record{"name": "updated", "version": 2}) })
		})
	}
	wg.Wait()
	close(results)
	ok := 0
	for err := range results {
		if err == nil {
			ok++
		}
	}
	if ok != 1 {
		t.Fatal("lost update", ok)
	}
	run(open("primary"), func(tx app.Tx) error {
		r, err := tx.Get("item", "one")
		if r["name"] != "updated" {
			t.Error("not durable")
		}
		return err
	}, nil)
}
func TestSQLProfiles(t *testing.T) {
	for _, name := range []string{"mysql", "mariadb", "sqlserver", "oracle", "cockroach", "postgis", "sqlite"} {
		d, err := Dialect(name)
		if err != nil || d.Create == "" || d.Scan == "" || d.Update == "" {
			t.Fatal(name, err)
		}
	}
	if _, err := Dialect("unknown"); err == nil {
		t.Fatal("unexpected adapter")
	}
	db, err := sql.Open("sqlite", t.TempDir()+"/data.db")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	ExerciseSQL(t, db, "sqlite")
}
func ExerciseSQL(t *testing.T, db *sql.DB, name string) {
	ctx := context.Background()
	if err := Install(ctx, db, name); err != nil {
		t.Fatal(err)
	}
	exerciseInstalledSQL(t, db, name)
}

func exerciseInstalledSQL(t *testing.T, db *sql.DB, name string) {
	t.Helper()
	Contract(t, func(scope string) app.Repository {
		return SQL{DB: db, Engine: name, Scope: scope, Unique: map[string][]string{"item": {"name"}}}
	})
}

func TestPortablePlaceholders(t *testing.T) {
	for _, name := range []string{"mysql", "mariadb", "sqlserver", "oracle", "cockroach", "postgis"} {
		t.Run(name, func(t *testing.T) {
			if name == "oracle" {
				db := sql.OpenDB(oracleFixture{})
				defer db.Close()
				db.SetMaxOpenConns(1)
				ExerciseSQL(t, db, name)
				return
			}
			db, err := sql.Open("sqlite", t.TempDir()+"/trial.db")
			if err != nil {
				t.Fatal(err)
			}
			defer db.Close()
			db.SetMaxOpenConns(1)
			if name == "sqlserver" {
				// SQLite lacks NVARCHAR(MAX). Only substitute that storage type. Execute
				// all SQL Server DML, including named binds, against the same fixture.
				statements, err := Dialect(name)
				if err != nil {
					t.Fatal(err)
				}
				if _, err = db.Exec(strings.Replace(statements.Create, "NVARCHAR(MAX)", "TEXT", 1)); err != nil {
					t.Fatal(err)
				}
				Contract(t, func(scope string) app.Repository {
					return SQL{DB: db, Engine: name, Scope: scope, Unique: map[string][]string{"item": {"name"}}}
				})
			} else {
				ExerciseSQL(t, db, name)
			}
		})
	}
}
