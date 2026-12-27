package store_test

import (
	"fmt"
	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/core"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
	"net/http/httptest"

	"strings"
	"testing"
	"time"
)

func TestDatabaseSignals(t *testing.T) {
	t.Setenv("METRICS_ENABLED", "true")
	t.Setenv("KIMEPOP_DB_SLOW_THRESHOLD", "1ms")
	db, err := store.Open(t.Context(), "sqlite", ":memory:", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err = db.Transaction(t.Context(), func(tx app.Tx) error {
		if err := tx.Save("item", "secret-id", 1, app.Record{"name": "private"}); err != nil {
			return err
		}
		for range 6 {
			if _, err := tx.Get("item", "secret-id"); err != nil {
				return err
			}
		}
		return tx.Visit("item", app.Query{}, func(app.Record) bool { time.Sleep(3 * time.Millisecond); return true })
	}); err != nil {
		t.Fatal(err)
	}
	stats := db.QueryStats()
	if stats.Reads != 7 || stats.Repeated != 1 || stats.Slow < 1 || stats.Elapsed < 3*time.Millisecond {
		t.Fatal(stats)
	}
	w := httptest.NewRecorder()
	core.Handler(db, nil, core.Auth{Dev: true}, nil).ServeHTTP(w, httptest.NewRequest("GET", "/metrics", nil))
	body := w.Body.String()
	if !strings.Contains(body, "kimepop_db_reads_total 7") || !strings.Contains(body, "kimepop_db_slow_reads_total") || !strings.Contains(body, "kimepop_db_repeated_reads_total 1") || strings.Contains(body, "secret-id") {
		t.Fatal(w.Code, body)
	}
}
func TestReadRouting(t *testing.T) {
	db, err := store.Open(t.Context(), "sqlite", ":memory:", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	m := app.Module{Module: schema.Module{Key: "item", ID: "itemId", Spec: schema.Spec{ReplicaReads: true, Display: []string{"name"}}}, Authorize: func(app.Record, string, app.Record) bool { return true }}
	svc := app.New(db, []app.Module{m}, app.Auth{})
	for _, consistency := range []string{"", "strong", "eventual", "invalid"} {
		_, _, err := svc.Execute(t.Context(), app.Request{Module: m, Consistency: consistency, Route: schema.Route{Action: "list"}})
		if (consistency == "" || consistency == "strong") != (err == nil) {
			t.Fatal(consistency, err)
		}
	}
}
func BenchmarkIndexedLookup(b *testing.B) {
	db, err := store.Open(b.Context(), "sqlite", ":memory:", nil)
	if err != nil {
		b.Fatal(err)
	}
	defer db.Close()
	if err = db.Transaction(b.Context(), func(tx app.Tx) error {
		for i := range 1000 {
			if err := tx.Save("item", fmt.Sprint(i), 1, app.Record{"name": "example"}); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		b.Fatal(err)
	}
	b.ReportAllocs()
	for b.Loop() {
		if err = db.Transaction(b.Context(), func(tx app.Tx) error { _, err := tx.Get("item", "555"); return err }); err != nil {
			b.Fatal(err)
		}
	}
}

func TestLookupBenchmark(t *testing.T) {
	result := testing.Benchmark(BenchmarkIndexedLookup)
	if result.N < 1 || result.NsPerOp() < 1 {
		t.Fatal("missing benchmark result")
	}
	t.Log(result.String(), result.MemString())
}

func TestIncrementalCounts(t *testing.T) {
	suite := func(t *testing.T, driver, dsn string) {
		m := app.Module{Module: schema.Module{Key: "item", Spec: schema.Spec{QueryPolicy: &schema.QueryPolicy{Summary: true}}}}
		db, err := store.Open(t.Context(), driver, dsn, []app.Module{m})
		if err != nil {
			t.Fatal(err)
		}
		defer db.Close()
		for i := range 4 {
			err = db.Transaction(t.Context(), func(tx app.Tx) error {
				if i == 3 {
					return tx.Delete("item", "a", 2)
				}
				if i == 2 {
					if err := tx.Save("item", "b", 1, app.Record{}); err != nil {
						return err
					}
					return app.ErrConflict
				}
				return tx.Save("item", "a", i+1, app.Record{"name": "test"})
			})
			if i != 2 && err != nil || i == 2 && err != app.ErrConflict {
				t.Fatal(err)
			}
			var count int
			if err = db.QueryRow("SELECT records FROM kp_counts WHERE module='item'").Scan(&count); err != nil || count != []int{1, 1, 1, 0}[i] {
				t.Fatal(i, count, err)
			}
		}
	}
	t.Run("sqlite", func(t *testing.T) { suite(t, "sqlite", ":memory:") })
	t.Run("postgres", func(t *testing.T) { postgresContract(t, suite) })
}

func TestReadLatencyMetric(t *testing.T) {
	t.Setenv("METRICS_ENABLED", "true")
	db, err := store.Open(t.Context(), "sqlite", ":memory:", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err = db.Transaction(t.Context(), func(tx app.Tx) error {
		if err := tx.Save("item", "x", 1, app.Record{}); err != nil {
			return err
		}
		for range 2 {
			if err := tx.Visit("item", app.Query{}, func(app.Record) bool { time.Sleep(3 * time.Millisecond); return true }); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	w := httptest.NewRecorder()
	core.Handler(db, nil, core.Auth{Dev: true}, nil).ServeHTTP(w, httptest.NewRequest("GET", "/metrics", nil))
	want := fmt.Sprintln("kimepop_db_read_seconds_mean", db.QueryStats().Elapsed.Seconds()/2)
	if !strings.Contains(w.Body.String(), want) {
		t.Error("missing average latency")
	}
}
